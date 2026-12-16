// Bot Telegram: i ragazzi scrivono i consumi nel gruppo ("12 san pell") e il
// magazzino si scarica da solo. Le liste si leggono qui; tutto il resto
// (correzioni, spiegazioni, domande, carichi) va all'agente in telegram-agente.ts.
//
// Regole di sicurezza (si scarica solo ciò che è CERTO):
//  - il gruppo deve essere stato attivato con /attiva <codice>;
//  - scarico automatico solo se il prodotto è un alias già imparato o un nome
//    inequivocabile (l'AI si limita a suggerire il pulsante giusto);
//  - tutto il resto resta "in attesa" e il gruppo sceglie il prodotto con un
//    tocco su un pulsante (la scelta viene memorizzata per la volta dopo);
//  - ogni scarico si annulla con un pulsante (entro 24 ore);
//  - lo stesso messaggio non scarica mai due volte (chiave unica chat+messaggio).

import { createHash, timingSafeEqual } from "node:crypto";
import { after } from "next/server";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { bloccaGiacenze } from "@/lib/giacenza";
import { cercaProdotti, normalizzaTermine, parseMessaggio, pulisciTermine } from "@/lib/consumi";
import { comprendiMessaggio } from "@/lib/abbina-consumi";
import { eBolla, gestisciBolla, gestisciCallbackBolla, type TgMessaggioMedia } from "@/lib/telegram-bolle";
import { aiProvider } from "@/lib/ai";
import { eseguiAgente } from "@/lib/telegram-agente";
import { annota, annotaBot, pulisciConversazione } from "@/lib/telegram-memoria";
import { disfa, imparaSoprannome, muovi, STATI_FATTI } from "@/lib/telegram-operazioni";
import { bloccoRimanente, registraFallimento } from "@/lib/rate-limit";
import { codiceAttivazioneTelegram, usaInvitoTelegram } from "@/lib/impostazioni";
import {
  cancellaMessaggio,
  escapeHtml,
  inviaMessaggio,
  modificaMessaggio,
  rispondiCallback,
  type Tastiera,
} from "@/lib/telegram";

// --- tipi minimi dell'aggiornamento Telegram --------------------------------
type TgUser = { id: number; is_bot?: boolean; first_name?: string; last_name?: string };
type TgChat = { id: number; type: string; title?: string; first_name?: string };
type TgMessage = {
  message_id: number;
  chat: TgChat;
  from?: TgUser;
  text?: string;
  caption?: string;
  photo?: TgMessaggioMedia["photo"];
  document?: TgMessaggioMedia["document"];
  media_group_id?: string;
  reply_to_message?: TgMessage;
  migrate_to_chat_id?: number; // il gruppo è diventato supergruppo: cambia ID
};
type TgChatMember = {
  chat: TgChat;
  from: TgUser;
  new_chat_member: { status: string; user: TgUser };
};
type TgCallback = { id: string; from: TgUser; message?: TgMessage; data?: string };
export type TgUpdate = {
  update_id: number;
  message?: TgMessage;
  callback_query?: TgCallback;
  my_chat_member?: TgChatMember;
};

const QTA_MAX_AUTO = 500; // solo quantità assurde chiedono conferma
const MAX_RIGHE = 60;
const MAX_IN_ATTESA = 25;
const FINESTRA_ANNULLO_MS = 24 * 3600 * 1000;

const nomeUtente = (u?: TgUser) =>
  [u?.first_name, u?.last_name].filter(Boolean).join(" ").slice(0, 40) || "un collega";

function codiceUguale(a: string, b: string): boolean {
  const ha = createHash("sha256").update(a).digest();
  const hb = createHash("sha256").update(b).digest();
  return timingSafeEqual(ha, hb);
}

const fmt = (n: number) =>
  Number.isInteger(n) ? String(n) : new Intl.NumberFormat("it-IT", { maximumFractionDigits: 2 }).format(n);

// --- ingresso ----------------------------------------------------------------

export async function gestisciUpdate(u: TgUpdate): Promise<void> {
  if (u.callback_query) return gestisciCallback(u.callback_query);
  if (u.message) return gestisciMessaggio(u.message);
  if (u.my_chat_member) return gestisciMembro(u.my_chat_member);
  // altri tipi (messaggi modificati, ingressi nel gruppo, ecc.): ignorati
}

/** Il bot è stato tolto dal gruppo (o bloccato in privato): il gruppo si disattiva da solo. */
async function gestisciMembro(cm: TgChatMember): Promise<void> {
  if (["left", "kicked"].includes(cm.new_chat_member.status))
    await prisma.telegramChat.deleteMany({ where: { chatId: String(cm.chat.id) } });
}

/** Attiva una chat. Con `sostituisci` disattiva tutte le altre (avvisandole). */
async function attivaChat(m: TgMessage, chatId: string, sostituisci: boolean): Promise<void> {
  const titolo = m.chat.title ?? m.chat.first_name ?? null;
  await prisma.telegramChat.upsert({ where: { chatId }, create: { chatId, titolo }, update: { titolo } });
  if (sostituisci) {
    const altre = await prisma.telegramChat.findMany({ where: { chatId: { not: chatId } } });
    await prisma.telegramChat.deleteMany({ where: { chatId: { not: chatId } } });
    for (const g of altre)
      await inviaMessaggio(
        g.chatId,
        `ℹ️ Lo scarico consumi è stato spostato nel gruppo «${escapeHtml(titolo ?? "nuovo gruppo")}». Da qui non scarico più il magazzino.`,
      );
  }
}

async function gestisciMessaggio(m: TgMessage): Promise<void> {
  // gruppo diventato supergruppo: Telegram gli dà un nuovo ID, il collegamento lo segue
  if (m.migrate_to_chat_id) {
    const nuovo = String(m.migrate_to_chat_id);
    const giaNuovo = await prisma.telegramChat.findUnique({ where: { chatId: nuovo } });
    if (!giaNuovo)
      await prisma.telegramChat.updateMany({ where: { chatId: String(m.chat.id) }, data: { chatId: nuovo } });
    return;
  }
  const chatId = String(m.chat.id);

  // foto o PDF: è una bolla da leggere (solo nei gruppi attivati)
  if (eBolla(m) && !m.from?.is_bot) {
    const attiva = await prisma.telegramChat.findUnique({ where: { chatId } });
    if (!attiva) return;
    try {
      await gestisciBolla(m, chatId, nomeUtente(m.from));
    } catch (e) {
      console.error("[telegram] bolla non gestita", e);
      await inviaMessaggio(chatId, "⚠️ Non sono riuscito a prendere la bolla. Riprova o usa la pagina Scansiona del gestionale.", {
        rispondiA: m.message_id,
      });
    }
    return;
  }

  const testo = (m.text ?? m.caption ?? "").trim();
  if (!testo || m.from?.is_bot) return;

  const cmd = testo.match(/^\/(\w+)(?:@\w+)?(?:\s+([\s\S]*))?$/);
  if (cmd) return comando(m, chatId, cmd[1].toLowerCase(), (cmd[2] ?? "").trim());

  // Solo i gruppi attivati con /attiva <codice> possono scaricare il magazzino:
  // registrarli in automatico permetterebbe a chiunque scriva al bot (anche in
  // privato) di scaricare, e annullerebbe la disattivazione fatta dal titolare.
  const titolo = m.chat.title ?? m.chat.first_name ?? null;
  const attivata = await prisma.telegramChat.updateMany({ where: { chatId }, data: { titolo } });
  if (attivata.count === 0) return;

  const memo = {
    chatId,
    messageId: m.message_id,
    testo,
    mittente: nomeUtente(m.from),
    rispondeA: m.reply_to_message?.message_id ?? null,
  };

  // L'agente serve per tutto ciò che non è una lista pulita. Senza le API di
  // Claude resta il comportamento di base (solo liste).
  if (aiProvider() === "anthropic" && !(await eListaPulita(m, chatId, testo))) {
    if (!(await annota(memo))) return; // Telegram ha rimandato un messaggio già preso in carico
    after(() => inCoda(chatId, true, () => conversa(m, chatId, testo)));
    return;
  }

  await annota(memo);
  await inCoda(chatId, false, () => scaricaLista(m, chatId, testo));
}

async function scaricaLista(m: TgMessage, chatId: string, testo: string): Promise<void> {
  try {
    await elaboraConsumi(m, chatId, testo);
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") return; // già elaborato
    console.error("[telegram] elaborazione fallita", e);
    await inviaMessaggio(
      chatId,
      "⚠️ Non sono riuscito a registrare questo messaggio. Riprova tra poco o scarica a mano dal gestionale.",
      { rispondiA: m.message_id },
    );
  }
}

// Le liste si elaborano in parallelo; l'agente aspetta che siano finite (e gli
// agenti vanno uno alla volta), altrimenti "erano 3 non 2" scritto subito dopo
// una lista arriverebbe prima dello scarico che vuole correggere.
const lavori = new Map<string, Set<Promise<void>>>();

async function inCoda(chatId: string, aspetta: boolean, lavoro: () => Promise<void>): Promise<void> {
  const attivi = lavori.get(chatId) ?? new Set<Promise<void>>();
  lavori.set(chatId, attivi);
  const prima = aspetta ? [...attivi] : [];
  const mio = (async () => {
    await Promise.allSettled(prima);
    await lavoro();
  })();
  attivi.add(mio);
  try {
    await mio;
  } finally {
    attivi.delete(mio);
  }
}

// Parole che fanno di un messaggio un discorso, anche se contiene quantità:
// "erano 3 coca non 2", "sono arrivate 6 campari", "quante pils abbiamo?"
const DISCORSO =
  /\?|(?<!\p{L})(non|no|era|erano|invece|anzi|scusa|scusate|sbagliat\p{L}*|errore|corregg\p{L}*|intend\p{L}*|sarebbe|significa|vuol|annull\p{L}*|togli\p{L}*|rimett\p{L}*|aggiung\p{L}*|arrivat\p{L}*|caric\p{L}*|consegn\p{L}*|rest\p{L}*|riman\p{L}*|rimast\p{L}*|abbiamo|ce ne|ne ho|quant\p{L}*|ricord\p{L}*|sempre|bot|nessun\p{L}*|finit[oaie]|rinomin\p{L}*|chiama\p{L}*|crea|creare|creami|elimin\p{L}*|cancell\p{L}*|modific\p{L}*|cambi(?:a|are|ami|ato)|prezz[oi]|costa(?:no)?|scorta|fornitore|fattur[ae]|boll[ae])(?!\p{L})/iu;

/** true = solo una lista di consumi nuovi: la legge comprendiMessaggio, che è più rapido e ha tutto il catalogo. */
async function eListaPulita(m: TgMessage, chatId: string, testo: string): Promise<boolean> {
  if (m.reply_to_message || DISCORSO.test(testo)) return false;
  const { righe, ignorate } = parseMessaggio(testo.slice(0, 4000));
  if (righe.length === 0) return false;
  if (righe.length >= 4) return ignorate.length <= righe.length;
  if (ignorate.length > 0) return false;
  // Poche voci mentre c'è qualcosa in sospeso: potrebbero spiegare quella voce
  // ("3 Enrico Serafino Alta Langa" dopo un «monsignore» non trovato).
  const sospese = await prisma.telegramRiga.count({
    where: {
      stato: { in: ["SALTATA", "IN_ATTESA", "NON_CAPITA"] },
      messaggio: { chatId, annullato: false, createdAt: { gte: new Date(Date.now() - 72 * 3600 * 1000) } },
    },
  });
  return sospese === 0;
}

/** Messaggio da capire nel suo contesto: lo gestisce l'agente. */
async function conversa(m: TgMessage, chatId: string, testo: string): Promise<void> {
  const r = m.reply_to_message;
  try {
    const esito = await eseguiAgente(
      {
        chatId,
        messageId: m.message_id,
        mittente: nomeUtente(m.from),
        testo,
        rispondeA: r ? { messageId: r.message_id, testo: r.text ?? r.caption ?? "", daBot: !!r.from?.is_bot } : null,
      },
      { registraLista: (lista) => elaboraConsumi(m, chatId, lista) },
    );

    if (esito.errore && !esito.risposta && !esito.listaInviata) {
      // l'AI non risponde: una lista si registra comunque, il resto si segnala
      // solo se la persona stava parlando proprio col bot
      if (parseMessaggio(testo).righe.length > 0 && !DISCORSO.test(testo)) return await scaricaLista(m, chatId, testo);
      if (r?.from?.is_bot || DISCORSO.test(testo))
        await inviaMessaggio(chatId, `⚠️ Non riesco a rispondere. ${escapeHtml(esito.errore)}`, {
          rispondiA: m.message_id,
        });
      return;
    }

    if (esito.risposta) {
      const tastiera: Tastiera =
        esito.registrato && !esito.listaInviata
          ? [[{ text: "↩️ Annulla", callback_data: `u:${esito.registrato}` }]]
          : [];
      const inviato = await inviaMessaggio(chatId, esito.risposta, { rispondiA: m.message_id, tastiera });
      await annotaBot(chatId, inviato, esito.risposta, { rispondeA: m.message_id, scaricoId: esito.registrato });
    }
    for (const id of esito.daAggiornare) await aggiornaRiepilogo(chatId, id);
    await pulisciConversazione();
  } catch (e) {
    console.error("[telegram] agente fallito", e);
  }
}

/** Riscrive il riepilogo già mandato, dopo che l'agente ne ha cambiato le righe. */
async function aggiornaRiepilogo(chatId: string, scaricoId: string): Promise<void> {
  const log = await prisma.telegramChatLog.findFirst({
    where: { chatId, scaricoId, daBot: true, testo: { startsWith: "📦" } },
    orderBy: { createdAt: "asc" },
  });
  if (!log) return;
  const { testo, tastiera } = await costruisciRiepilogo(scaricoId);
  await modificaMessaggio(chatId, log.messageId, testo, tastiera);
}

const AIUTO = `<b>Scarico consumi PIANO B</b>
Scrivete nel gruppo cosa avete consumato, una voce per riga:
<code>12 san pell
3 aperol
coca zero x6</code>
Scarico io il magazzino e rispondo con il riepilogo. Se non sono sicuro di un prodotto vi chiedo di sceglierlo con un tocco; se non è nessuno di quelli, scrivetemi il nome. Con «↩️ Annulla» si disfa tutto.

<b>Parlatemi normalmente</b>: «il monsignore è l'alta langa», «erano 3 non 2», «sono arrivate 6 di Campari», «quante pils abbiamo?», «il Campari ora costa 14,50», «crea l'articolo…», «cosa c'era nell'ultima fattura?». Correggo, cerco e rispondo.
<b>Imparo</b>: ogni correzione me la ricordo. Potete anche dirmi «ricordati che un cartone di prosecco sono 6 bottiglie».

<b>Bolle e fatture</b>: mandate una foto (dritta e leggibile) o il PDF. Potete mandare anche più fatture insieme: capisco da solo quali pagine vanno insieme. Le leggo, le abbino al magazzino e vi chiedo qui, con i pulsanti, solo le righe di cui non sono sicuro. Ogni risposta la ricordo.`;

async function comando(m: TgMessage, chatId: string, cmd: string, arg: string): Promise<void> {
  const rispondi = (t: string) => inviaMessaggio(chatId, t, { rispondiA: m.message_id });

  if (cmd === "id") {
    await rispondi(`ID di questa chat: <code>${chatId}</code>`);
    return;
  }

  if (cmd === "attiva") {
    const codice = await codiceAttivazioneTelegram();
    if (!codice) {
      await rispondi("Attivazione non configurata: il titolare deve impostare la parola d'ordine in Impostazioni.");
      return;
    }
    const chiave = `tg:${chatId}`;
    if (bloccoRimanente(chiave, 5) > 0) {
      await rispondi("Troppi tentativi sbagliati. Riprova tra qualche minuto.");
      return;
    }
    if (!arg || !codiceUguale(arg, codice)) {
      registraFallimento(chiave);
      await rispondi("Codice non corretto.");
      return;
    }
    await attivaChat(m, chatId, false);
    // il codice è stato scritto in chiaro nel gruppo: se il bot è admin lo cancella
    await cancellaMessaggio(chatId, m.message_id);
    await inviaMessaggio(chatId, `✅ Gruppo attivato.\n\n${AIUTO}`);
    return;
  }

  // "/start <token>": arriva quando il titolare aggiunge il bot col link del gestionale
  if (cmd === "start" && arg) {
    const invito = await usaInvitoTelegram(arg);
    if (!invito) {
      await rispondi("Link di collegamento scaduto o già usato: generane uno nuovo dal gestionale (Impostazioni).");
      return;
    }
    await attivaChat(m, chatId, invito.sostituisci);
    await inviaMessaggio(chatId, `✅ Gruppo collegato al gestionale PIANO B.\n\n${AIUTO}`);
    return;
  }

  const attiva = await prisma.telegramChat.findUnique({ where: { chatId } });
  if (cmd === "start" || cmd === "aiuto" || cmd === "help") {
    await rispondi(
      attiva
        ? AIUTO
        : "Questo gruppo non è ancora attivo. Il titolare deve scrivere <code>/attiva CODICE</code>.",
    );
    return;
  }
  if (cmd === "disattiva" && attiva) {
    await prisma.telegramChat.delete({ where: { chatId } });
    await rispondi("Gruppo disattivato: non scarico più il magazzino da qui.");
  }
}

// --- elaborazione di un messaggio di consumi ---------------------------------

type Decisione =
  | { tipo: "auto"; productId: string }
  | { tipo: "attesa"; candidati: string[] }
  | { tipo: "saltata" };

/** Legge una lista, la scarica e manda il riepilogo. Ritorna l'id del messaggio registrato (null = niente da registrare). */
async function elaboraConsumi(m: TgMessage, chatId: string, testo: string): Promise<string | null> {
  // filtro rapido: senza nemmeno una cifra o una quantità a parole è chiacchiera
  const forseConsumi =
    parseMessaggio(testo.slice(0, 4000)).righe.length > 0 ||
    /(un[oa]?|due|tre|quattro|cinque|sei|sette|otto|nove|dieci|mezz[oa]|paio)/i.test(testo);
  if (!forseConsumi) return null;

  const gia = await prisma.telegramMessaggio.findUnique({
    where: { chatId_messageId: { chatId, messageId: m.message_id } },
    select: { id: true },
  });
  if (gia) return null;

  const capito = await comprendiMessaggio(testo.slice(0, 4000), parseMessaggio);
  if (capito.righe.length === 0 && capito.ignorate.length === 0) return null; // nessun prodotto nel messaggio
  const abbinate = capito.righe.slice(0, MAX_RIGHE);
  const oltre = capito.righe.length - abbinate.length;
  const catalogo = await prisma.product.findMany({ select: { id: true, prodotto: true } });

  let inAttesa = 0;
  const decisioni: Decisione[] = abbinate.map((r) => {
    // certo = memoria dei ragazzi, nome inequivocabile, oppure AI sicura con
    // un secondo segnale che concorda (vedi comprendiMessaggio). Quantità
    // strane o cartoni si confermano sempre.
    const sicuro = !!r.productId && r.certo && r.qta <= QTA_MAX_AUTO;
    if (sicuro) return { tipo: "auto", productId: r.productId! };

    const candidati = [
      ...new Set([
        ...(r.productId ? [r.productId] : []),
        ...r.alternative,
        // con l'AI attiva le proposte sono già ragionate: la ricerca per
        // somiglianza aggiungerebbe solo rumore ("sprite" → "Spring")
        ...(capito.aiAttiva ? [] : cercaProdotti(catalogo, pulisciTermine(r.termine).pulito, 4).map((p) => p.id)),
      ]),
    ].slice(0, 4);
    if (candidati.length === 0 || inAttesa >= MAX_IN_ATTESA) return { tipo: "saltata" };
    inAttesa++;
    return { tipo: "attesa", candidati };
  });

  const mittente = nomeUtente(m.from);
  const idMsg = await prisma.$transaction(
    async (tx) => {
      // la chiave unica (chat, messaggio) blocca un secondo scarico dello stesso messaggio
      const msg = await tx.telegramMessaggio.create({
        data: { chatId, messageId: m.message_id, mittente, testo: testo.slice(0, 2000) },
      });
      const giac = await bloccaGiacenze(
        tx,
        decisioni.flatMap((d) => (d.tipo === "auto" ? [d.productId] : [])),
      );

      for (const [i, r] of abbinate.entries()) {
        const d = decisioni[i];
        if (d.tipo === "auto" && giac.has(d.productId)) {
          const mov = await muovi(tx, giac, d.productId, "SCARICO", r.qta, `Telegram · ${mittente}`);
          await tx.telegramRiga.create({
            data: {
              messaggioId: msg.id,
              termine: r.termine,
              qta: r.qta,
              stato: "APPLICATA",
              productId: d.productId,
              movimentoId: mov.id,
            },
          });
        } else {
          const cand = d.tipo === "attesa" ? d.candidati : [];
          await tx.telegramRiga.create({
            data: {
              messaggioId: msg.id,
              termine: r.termine,
              qta: r.qta,
              stato: cand.length ? "IN_ATTESA" : "SALTATA",
              candidati: cand.length ? JSON.stringify(cand) : null,
            },
          });
        }
      }
      // voci non capite e voci oltre il limite: si mostrano, non si perdono in silenzio
      for (const t of capito.ignorate)
        await tx.telegramRiga.create({
          data: { messaggioId: msg.id, termine: t.slice(0, 200), qta: 0, stato: "NON_CAPITA" },
        });
      if (oltre > 0)
        await tx.telegramRiga.create({
          data: { messaggioId: msg.id, termine: `altre ${oltre} voci`, qta: 0, stato: "TROPPE" },
        });
      return msg.id;
    },
    { timeout: 30_000, maxWait: 10_000 },
  );

  const riepilogo = await costruisciRiepilogo(idMsg);
  const { tastiera } = riepilogo;
  // se l'AI è ferma (es. credito finito) il gruppo deve saperlo: le liste si
  // leggono ancora, ma si riconosce molto meno
  const t = capito.messaggioAI ? `${riepilogo.testo}\n\n⚠️ <i>${escapeHtml(capito.messaggioAI)}</i>` : riepilogo.testo;
  const inviato = await inviaMessaggio(chatId, t, { rispondiA: m.message_id, tastiera });
  await annotaBot(chatId, inviato, t, { rispondeA: m.message_id, scaricoId: idMsg });
  return idMsg;
}

// --- riepilogo con pulsanti --------------------------------------------------

function elencoCandidati(json: string | null): string[] {
  try {
    const v = JSON.parse(json ?? "[]");
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

async function costruisciRiepilogo(messaggioId: string): Promise<{ testo: string; tastiera: Tastiera }> {
  const msg = await prisma.telegramMessaggio.findUniqueOrThrow({
    where: { id: messaggioId },
    include: { righe: { orderBy: [{ createdAt: "asc" }, { id: "asc" }] } },
  });
  const ids = new Set<string>();
  for (const r of msg.righe) {
    if (r.productId) ids.add(r.productId);
    elencoCandidati(r.candidati).forEach((c) => ids.add(c));
  }
  const [prodotti, movimenti] = await Promise.all([
    prisma.product.findMany({
      where: { id: { in: [...ids] } },
      select: { id: true, prodotto: true, sogliaMin: true, quantita: true },
    }),
    prisma.movimento.findMany({
      where: { id: { in: msg.righe.flatMap((r) => (r.movimentoId ? [r.movimentoId] : [])) } },
      select: { id: true, qtaPrima: true, qtaDopo: true },
    }),
  ]);
  const prod = new Map(prodotti.map((p) => [p.id, p]));
  const mov = new Map(movimenti.map((x) => [x.id, x]));

  // Il riepilogo è diviso in blocchi chiari e fa UNA domanda alla volta:
  // con più domande insieme e pulsanti mescolati non si capiva a cosa
  // rispondeva ogni tasto.
  const fatte: string[] = [];
  const nonFatte: string[] = [];
  const nonCapite: string[] = [];
  const attesa = msg.righe.filter((r) => r.stato === "IN_ATTESA");
  const tastiera: Tastiera = [];
  let applicate = 0;
  for (const r of msg.righe) {
    const p = r.productId ? prod.get(r.productId) : undefined;
    const q = fmt(r.qta);
    const termine = escapeHtml(r.termine);
    if ((r.stato === "CARICATA" || r.stato === "CONTATA") && p) {
      applicate++;
      const x = r.movimentoId ? mov.get(r.movimentoId) : undefined;
      fatte.push(
        `• ${r.stato === "CARICATA" ? `Caricati ${q}` : `Contati ${q}`} × ${escapeHtml(p.prodotto)}` +
          (x ? ` <i>(${fmt(x.qtaPrima)} → ${fmt(x.qtaDopo)})</i>` : ""),
      );
    } else if (r.stato === "APPLICATA" && p) {
      applicate++;
      const x = r.movimentoId ? mov.get(r.movimentoId) : undefined;
      const giacenza = x ? ` <i>(${fmt(x.qtaPrima)} → ${fmt(x.qtaDopo)})</i>` : "";
      const allarme = x && x.qtaDopo <= 0 ? " 🔴 finito" : x && x.qtaDopo <= p.sogliaMin ? " ⚠️ sotto scorta" : "";
      const scarto = x && x.qtaPrima < r.qta ? " ❗in magazzino ce n'erano meno" : "";
      // se il nome scritto era diverso, si mostra cosa ha capito il bot
      const capito =
        normalizzaTermine(pulisciTermine(r.termine).pulito) !== normalizzaTermine(p.prodotto)
          ? ` <i>← «${termine}»</i>`
          : "";
      fatte.push(`• ${q} × ${escapeHtml(p.prodotto)}${capito}${giacenza}${allarme}${scarto}`);
    } else if (r.stato === "ANNULLATA") {
      fatte.push(`• <s>${q} × ${p ? escapeHtml(p.prodotto) : termine}</s> annullato`);
    } else if (r.stato === "NON_CAPITA") {
      nonCapite.push(`• «${termine}»`);
    } else if (r.stato === "TROPPE") {
      nonCapite.push(`• ${termine}: messaggio troppo lungo, mandatele a parte`);
    } else if (r.stato !== "IN_ATTESA") {
      nonFatte.push(
        `• ${q} × «${termine}» — ${r.candidati ? "saltato" : "non lo trovo in magazzino"}`,
      );
    }
  }

  const blocchi: string[] = [];
  if (fatte.length) blocchi.push(`${msg.annullato ? "↩️ <b>Annullato</b>" : "✅ <b>Scaricato</b>"}\n${fatte.join("\n")}`);

  const r = attesa[0];
  if (r && !msg.annullato) {
    const cand = elencoCandidati(r.candidati).flatMap((c) => (prod.get(c) ? [prod.get(c)!] : []));
    const q = fmt(r.qta);
    const conf = pulisciTermine(r.termine).multiplo
      ? `\n⚠️ Hai scritto una confezione: scarico ${q} pezzo/i. Se sono di più, correggi dal gestionale.`
      : "";
    const quale = cand.length === 1 ? "È questo articolo?" : "Quale di questi articoli è?";
    blocchi.push(
      `❓ <b>Domanda${attesa.length > 1 ? ` 1 di ${attesa.length}` : ""}</b>\n` +
        `Hai scritto <b>«${escapeHtml(r.termine)}»</b> (${q}). ${quale}\n` +
        cand.map((cp) => `• ${escapeHtml(cp.prodotto)} <i>— in magazzino ${fmt(cp.quantita)}</i>`).join("\n") +
        conf +
        `\n<i>Tocca il prodotto giusto: ne scarico ${q} e la prossima volta lo riconosco da solo. Se non è nessuno di questi, scrivetemi qui il nome giusto.</i>`,
    );
    for (const cp of cand)
      tastiera.push([{ text: `✅ ${cp.prodotto}`.slice(0, 64), callback_data: `r:${r.id}:${cp.id}` }]);
    tastiera.push([{ text: `✖ Nessuno di questi: non scaricare «${r.termine}»`.slice(0, 64), callback_data: `x:${r.id}` }]);
    if (attesa.length > 1)
      blocchi.push(`<i>Dopo ti chiedo: ${attesa.slice(1).map((x) => `«${escapeHtml(x.termine)}»`).join(", ")}</i>`);
  }
  if (nonFatte.length)
    blocchi.push(
      `⏭ <b>Non scaricato</b>\n${nonFatte.join("\n")}` +
        (msg.annullato ? "" : "\n<i>Se ha un altro nome scrivetemelo qui: lo scarico io e me lo ricordo.</i>"),
    );
  if (nonCapite.length)
    blocchi.push(
      `🤔 <b>Non ho capito</b>\n${nonCapite.join("\n")}\nSpiegatemelo pure a parole vostre.`,
    );

  const titolo = msg.annullato
    ? `↩️ <b>Scarico di ${escapeHtml(msg.mittente ?? "")} ANNULLATO</b>`
    : `📦 <b>Scarico di ${escapeHtml(msg.mittente ?? "")}</b>`;
  if (!msg.annullato && applicate > 0)
    tastiera.push([{ text: "↩️ Annulla tutto lo scarico", callback_data: `u:${msg.id}` }]);
  let testo = `${titolo}\n\n${blocchi.join("\n\n")}`;
  if (testo.length > 3900) testo = testo.slice(0, 3890) + "…";
  return { testo, tastiera };
}

// --- pulsanti ----------------------------------------------------------------

async function gestisciCallback(cq: TgCallback): Promise<void> {
  const m = cq.message;
  if (!m || !cq.data) return void (await rispondiCallback(cq.id));
  const chatId = String(m.chat.id);
  const attiva = await prisma.telegramChat.findUnique({ where: { chatId } });
  if (!attiva) return void (await rispondiCallback(cq.id, "Gruppo non attivo."));
  const [azione, a, b] = cq.data.split(":");
  if ((azione === "bc" || azione === "bs" || azione === "br") && a) {
    try {
      await gestisciCallbackBolla(cq.id, chatId, m.message_id, cq.data, nomeUtente(cq.from));
    } catch (e) {
      console.error("[telegram] pulsante bolla", e);
      await rispondiCallback(cq.id, "Errore: riprova.");
    }
    return;
  }
  let esito = "";
  let messaggioId: string | null = null;

  try {
    if (azione === "r" && a && b) {
      const r = await prisma.telegramRiga.findUnique({
        where: { id: a },
        include: { messaggio: { select: { id: true, chatId: true, mittente: true } } },
      });
      if (!r || r.messaggio.chatId !== chatId) return void (await rispondiCallback(cq.id, "Non trovato."));
      messaggioId = r.messaggio.id;
      esito = await prisma.$transaction(
        async (tx) => {
          // "prenota" la riga: un secondo tocco (o un collega) la trova già gestita
          const claim = await tx.telegramRiga.updateMany({
            where: { id: r.id, stato: "IN_ATTESA" },
            data: { stato: "APPLICATA", productId: b },
          });
          if (claim.count === 0) return "Già gestito.";
          if (!elencoCandidati(r.candidati).includes(b)) throw new Error("prodotto non proposto");
          const giac = await bloccaGiacenze(tx, [b]);
          if (!giac.has(b)) throw new Error("prodotto non trovato");
          const mov = await muovi(tx, giac, b, "SCARICO", r.qta, `Telegram · ${r.messaggio.mittente ?? ""}`);
          await tx.telegramRiga.update({ where: { id: r.id }, data: { movimentoId: mov.id } });
          // scelta umana → si impara il soprannome per la prossima volta
          await imparaSoprannome(tx, r.termine, b);
          return "Scaricato e memorizzato ✅";
        },
        { timeout: 30_000, maxWait: 10_000 },
      );
    } else if (azione === "x" && a) {
      const r = await prisma.telegramRiga.findUnique({
        where: { id: a },
        include: { messaggio: { select: { id: true, chatId: true } } },
      });
      if (!r || r.messaggio.chatId !== chatId) return void (await rispondiCallback(cq.id, "Non trovato."));
      messaggioId = r.messaggio.id;
      await prisma.telegramRiga.updateMany({ where: { id: r.id, stato: "IN_ATTESA" }, data: { stato: "SALTATA" } });
      esito = "Saltato.";
    } else if (azione === "u" && a) {
      const msg = await prisma.telegramMessaggio.findUnique({ where: { id: a } });
      if (!msg || msg.chatId !== chatId) return void (await rispondiCallback(cq.id, "Non trovato."));
      messaggioId = msg.id;
      esito = await annulla(msg.id, msg.createdAt);
    } else {
      return void (await rispondiCallback(cq.id));
    }
  } catch (e) {
    console.error("[telegram] pulsante fallito", e);
    return void (await rispondiCallback(cq.id, "Errore: riprova."));
  }

  await rispondiCallback(cq.id, esito);
  if (messaggioId) {
    const { testo, tastiera } = await costruisciRiepilogo(messaggioId);
    await modificaMessaggio(chatId, m.message_id, testo, tastiera);
  }
}

/** Disfa lo scarico: rimette in magazzino quanto era stato tolto e cancella i movimenti. */
async function annulla(messaggioId: string, creato: Date): Promise<string> {
  if (Date.now() - creato.getTime() > FINESTRA_ANNULLO_MS)
    return "Troppo tardi per annullare (oltre 24 ore): correggi dal gestionale.";
  return prisma.$transaction(
    async (tx) => {
      const claim = await tx.telegramMessaggio.updateMany({
        where: { id: messaggioId, annullato: false },
        data: { annullato: true },
      });
      if (claim.count === 0) return "Già annullato.";
      const righe = await tx.telegramRiga.findMany({ where: { messaggioId } });
      const movimenti = await tx.movimento.findMany({
        where: { id: { in: righe.flatMap((r) => (r.movimentoId ? [r.movimentoId] : [])) } },
      });
      const giac = await bloccaGiacenze(tx, movimenti.map((x) => x.productId));
      for (const x of movimenti) await disfa(tx, giac, x);
      await tx.telegramRiga.updateMany({
        where: { messaggioId, stato: { in: STATI_FATTI } },
        data: { stato: "ANNULLATA" },
      });
      await tx.telegramRiga.updateMany({
        where: { messaggioId, stato: "IN_ATTESA" },
        data: { stato: "SALTATA" },
      });
      return "Scarico annullato ↩️";
    },
    { timeout: 30_000, maxWait: 10_000 },
  );
}
