// Bot Telegram: i ragazzi scrivono i consumi nel gruppo ("12 san pell") e il
// magazzino si scarica da solo.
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
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { bloccaGiacenze } from "@/lib/giacenza";
import { cercaProdotti, normalizzaTermine, parseMessaggio, pulisciTermine } from "@/lib/consumi";
import { comprendiMessaggio } from "@/lib/abbina-consumi";
import { eBolla, gestisciBolla, gestisciCallbackBolla, type TgMessaggioMedia } from "@/lib/telegram-bolle";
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

const AIUTO = `<b>Scarico consumi PIANO B</b>
Scrivete nel gruppo cosa avete consumato, una voce per riga:
<code>12 san pell
3 aperol
coca zero x6</code>
Scarico io il magazzino e rispondo con il riepilogo. Se non sono sicuro di un prodotto vi chiedo di sceglierlo con un tocco. Con «↩️ Annulla» si disfa tutto.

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

async function elaboraConsumi(m: TgMessage, chatId: string, testo: string): Promise<void> {
  // filtro rapido: senza nemmeno una cifra o una quantità a parole è chiacchiera
  const forseConsumi =
    parseMessaggio(testo.slice(0, 4000)).righe.length > 0 ||
    /(un[oa]?|due|tre|quattro|cinque|sei|sette|otto|nove|dieci|mezz[oa]|paio)/i.test(testo);
  if (!forseConsumi) return;

  const gia = await prisma.telegramMessaggio.findUnique({
    where: { chatId_messageId: { chatId, messageId: m.message_id } },
    select: { id: true },
  });
  if (gia) return;

  const capito = await comprendiMessaggio(testo.slice(0, 4000), parseMessaggio);
  if (capito.righe.length === 0 && capito.ignorate.length === 0) return; // nessun prodotto nel messaggio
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
          const mov = await scarica(tx, giac, d.productId, r.qta, `Telegram · ${mittente}`);
          await tx.telegramRiga.create({
            data: {
              messaggioId: msg.id,
              termine: r.termine,
              qta: r.qta,
              stato: "APPLICATA",
              productId: d.productId,
              movimentoId: mov,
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

  const { testo: t, tastiera } = await costruisciRiepilogo(idMsg);
  await inviaMessaggio(chatId, t, { rispondiA: m.message_id, tastiera });
}

/** Scarica `qta` dal prodotto (giacenza già bloccata). Ritorna l'id del movimento. */
async function scarica(
  tx: Prisma.TransactionClient,
  giac: Map<string, number>,
  productId: string,
  qta: number,
  note: string,
): Promise<string> {
  const qtaPrima = giac.get(productId) ?? 0;
  const qtaDopo = Math.max(0, qtaPrima - qta);
  const mov = await tx.movimento.create({
    data: { productId, tipo: "SCARICO", quantita: qta, qtaPrima, qtaDopo, note },
    select: { id: true },
  });
  await tx.product.update({ where: { id: productId }, data: { quantita: qtaDopo } });
  giac.set(productId, qtaDopo);
  return mov.id;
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
    if (r.stato === "APPLICATA" && p) {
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
        `• ${q} × «${termine}» — ${r.candidati ? "saltato" : "non c'è in magazzino (se esiste, aggiungilo dal gestionale)"}`,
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
        `\n<i>Tocca il prodotto giusto: ne scarico ${q} e la prossima volta lo riconosco da solo.</i>`,
    );
    for (const cp of cand)
      tastiera.push([{ text: `✅ ${cp.prodotto}`.slice(0, 64), callback_data: `r:${r.id}:${cp.id}` }]);
    tastiera.push([{ text: `✖ Nessuno di questi: non scaricare «${r.termine}»`.slice(0, 64), callback_data: `x:${r.id}` }]);
    if (attesa.length > 1)
      blocchi.push(`<i>Dopo ti chiedo: ${attesa.slice(1).map((x) => `«${escapeHtml(x.termine)}»`).join(", ")}</i>`);
  }
  if (nonFatte.length) blocchi.push(`⏭ <b>Non scaricato</b>\n${nonFatte.join("\n")}`);
  if (nonCapite.length)
    blocchi.push(
      `🤔 <b>Non ho capito</b>\n${nonCapite.join("\n")}\nRiscrivili con quantità e prodotto, es. <code>2 coca zero</code>`,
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
          const mov = await scarica(tx, giac, b, r.qta, `Telegram · ${r.messaggio.mittente ?? ""}`);
          await tx.telegramRiga.update({ where: { id: r.id }, data: { movimentoId: mov } });
          // scelta umana → si impara il soprannome per la prossima volta
          // si memorizza senza la parola d'imballo: "bt aperol" vale anche per "aperol"
          const termine = normalizzaTermine(pulisciTermine(r.termine).pulito);
          if (termine && termine.length <= 80)
            await tx.alias.upsert({
              where: { termine },
              create: { termine, productId: b },
              update: { productId: b, usi: { increment: 1 } },
            });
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
      for (const x of movimenti) {
        // si restituisce solo ciò che era stato davvero tolto (la giacenza non scende sotto 0)
        const resa = Math.max(0, x.qtaPrima - x.qtaDopo);
        if (giac.has(x.productId))
          await tx.product.update({
            where: { id: x.productId },
            data: { quantita: (giac.get(x.productId) ?? 0) + resa },
          });
        giac.set(x.productId, (giac.get(x.productId) ?? 0) + resa);
        await tx.movimento.delete({ where: { id: x.id } });
      }
      await tx.telegramRiga.updateMany({
        where: { messaggioId, stato: "APPLICATA" },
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
