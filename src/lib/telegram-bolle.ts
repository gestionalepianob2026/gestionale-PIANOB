// Bot Telegram: foto o PDF di bolle/fatture mandati nel gruppo vengono letti
// dall'AI (la stessa della pagina "Scansiona") e abbinati al magazzino.
//
// - Più file insieme: l'AI capisce quali sono pagine della stessa fattura e
//   quali fatture diverse; ogni fattura ha il suo riepilogo.
// - Tutto si conferma su Telegram: per ogni riga incerta il bot fa UNA domanda
//   con i pulsanti (articolo giusto / articolo nuovo / non caricare), una alla
//   volta nello stesso messaggio. Le righe sicure non chiedono nulla.
// - Ogni risposta viene ricordata (memoria delle bolle + esempi per l'AI):
//   la stessa riga la volta dopo è riconosciuta da sola.
// La lettura dura fino a un paio di minuti: avviene DOPO aver risposto a
// Telegram (after), altrimenti Telegram ripeterebbe il messaggio.

import { after } from "next/server";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { analizzaDocumento, type FileDocumento, type RisultatoScan } from "@/lib/scansione";
import { salvaBolla } from "@/lib/salva-bolla";
import { aiConfigurata, generaJSON, type Parte } from "@/lib/ai";
import type { CandidatoRiga, RigaAbbinata } from "@/lib/abbina-bolla";
import { escapeHtml, inviaMessaggio, modificaMessaggio, rispondiCallback, scaricaFile, type Tastiera } from "@/lib/telegram";

type TgFoto = { file_id: string; file_size?: number; width?: number; height?: number };
type TgDocumento = { file_id: string; file_name?: string; mime_type?: string; file_size?: number };
export type TgMessaggioMedia = {
  message_id: number;
  chat: { id: number };
  from?: { first_name?: string; last_name?: string };
  photo?: TgFoto[];
  document?: TgDocumento;
  media_group_id?: string;
};

const MAX_FILE_TG = 20 * 1024 * 1024; // limite di download delle API Bot
const ATTESA_ALBUM_MS = 5000; // tempo per ricevere tutti i file mandati insieme
const MAX_FILE_INSIEME = 10; // Telegram manda al massimo 10 file per album

const fmt = (n: number) => new Intl.NumberFormat("it-IT", { maximumFractionDigits: 2 }).format(n);
const euro = (n: number) => new Intl.NumberFormat("it-IT", { style: "currency", currency: "EUR" }).format(n);
const corto = (t: string, n: number) => (t.length > n ? `${t.slice(0, n - 1)}…` : t);

/** Riga salvata nella bozza, con la decisione presa su Telegram. */
type RigaBozza = RigaAbbinata & { decisione?: "articolo" | "nuovo" | "salta"; chi?: string };
type Bozza = Omit<RisultatoScan, "righe"> & { righe: RigaBozza[] };

/** true se il messaggio contiene un documento da leggere come bolla. */
export function eBolla(m: TgMessaggioMedia): boolean {
  return !!(m.photo?.length || m.document);
}

/** File da leggere: la foto più grande, oppure il documento. */
function fileDelMessaggio(m: TgMessaggioMedia): { id: string; dimensione: number } | null {
  if (m.photo?.length) {
    const f = [...m.photo].sort((a, b) => (b.file_size ?? b.width ?? 0) - (a.file_size ?? a.width ?? 0))[0];
    return { id: f.file_id, dimensione: f.file_size ?? 0 };
  }
  if (m.document) return { id: m.document.file_id, dimensione: m.document.file_size ?? 0 };
  return null;
}

// --- arrivo dei file ---------------------------------------------------------------

export async function gestisciBolla(m: TgMessaggioMedia, chatId: string, mittente: string): Promise<void> {
  const file = fileDelMessaggio(m);
  if (!file) return;
  if (file.dimensione > MAX_FILE_TG) {
    await inviaMessaggio(chatId, "⚠️ File troppo grande per Telegram (massimo 20 MB): mandalo in più parti o come foto.", {
      rispondiA: m.message_id,
    });
    return;
  }

  // File mandati insieme (album): il primo crea la bozza, gli altri si aggiungono.
  if (m.media_group_id) {
    const agg = await prisma.bozzaBolla.updateMany({
      where: { chatId, gruppoMedia: m.media_group_id, stato: "ELABORAZIONE" },
      data: { file: { push: file.id } },
    });
    if (agg.count > 0) return;
  }

  let bozzaId: string;
  try {
    const b = await prisma.bozzaBolla.create({
      data: {
        chatId,
        messageId: m.message_id,
        mittente,
        stato: "ELABORAZIONE",
        gruppoMedia: m.media_group_id ?? null,
        file: [file.id],
      },
    });
    bozzaId = b.id;
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") {
      // messaggio già ricevuto (Telegram riprova) o file dell'album arrivato insieme al primo
      if (m.media_group_id)
        await prisma.bozzaBolla.updateMany({
          where: { chatId, gruppoMedia: m.media_group_id, stato: "ELABORAZIONE", NOT: { file: { has: file.id } } },
          data: { file: { push: file.id } },
        });
      return;
    }
    throw e;
  }

  const risposta = (await inviaMessaggio(chatId, "⏳ Sto leggendo… (di solito meno di un minuto per fattura)", {
    rispondiA: m.message_id,
  })) as { message_id?: number } | null;
  const rispostaId = risposta?.message_id ?? null;
  await prisma.bozzaBolla.update({ where: { id: bozzaId }, data: { rispostaId } });

  after(() => leggiBozza(bozzaId, chatId, rispostaId, !!m.media_group_id, mittente));
}

function tipoDaNome(nome: string): string {
  const n = nome.toLowerCase();
  if (n.endsWith(".pdf")) return "application/pdf";
  if (n.endsWith(".png")) return "image/png";
  if (n.endsWith(".webp")) return "image/webp";
  if (/\.jpe?g$/.test(n)) return "image/jpeg";
  if (n.endsWith(".xlsx")) return "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
  if (n.endsWith(".xml") || n.endsWith(".p7m")) return "application/xml";
  if (n.endsWith(".csv") || n.endsWith(".txt")) return "text/plain";
  return "application/octet-stream";
}

const eImmagine = (f: FileDocumento) => f.tipo.startsWith("image/");

// --- più fatture insieme ------------------------------------------------------------

const SYSTEM_GRUPPI = `Ricevi alcune foto mandate insieme nel gruppo di un bar. Possono essere pagine della STESSA bolla/fattura oppure documenti DIVERSI (fornitori diversi, numeri diversi, date diverse). Raggruppa le foto per documento.
- Stesso documento: stesso fornitore E stesso numero/data, oppure una pagina che chiaramente continua la precedente (righe senza intestazione, "segue", totali finali, numerazione pagine 2/3...).
- Documenti diversi: intestazione diversa, numero diverso, fornitore diverso.
Ogni foto deve stare in un solo gruppo. Nel dubbio tra "stesso" e "diverso" scegli "stesso" solo se il fornitore è lo stesso.`;

const SCHEMA_GRUPPI = {
  type: "object",
  additionalProperties: false,
  required: ["documenti"],
  properties: {
    documenti: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["foto", "fornitore", "numero"],
        properties: {
          foto: { type: "array", items: { type: "integer" } },
          fornitore: { anyOf: [{ type: "string" }, { type: "null" }] },
          numero: { anyOf: [{ type: "string" }, { type: "null" }] },
        },
      },
    },
  },
} as const;

/**
 * Divide i file mandati insieme in documenti. Ogni PDF/Excel/XML è un documento
 * a sé (contiene già tutte le sue pagine); le foto le raggruppa l'AI.
 * Se l'AI non risponde o dà un raggruppamento incoerente, le foto restano un
 * unico documento (come prima).
 */
async function raggruppaDocumenti(files: FileDocumento[]): Promise<FileDocumento[][]> {
  const gruppi: FileDocumento[][] = files.filter((f) => !eImmagine(f)).map((f) => [f]);
  const foto = files.filter(eImmagine);
  if (foto.length <= 1 || !aiConfigurata()) {
    if (foto.length) gruppi.push(foto);
    return gruppi;
  }
  try {
    const parti: Parte[] = [];
    foto.forEach((f, i) => {
      parti.push({ tipo: "testo", testo: `FOTO ${i + 1}` });
      parti.push({ tipo: "immagine", mediaType: f.tipo, base64: f.buf.toString("base64") });
    });
    parti.push({ tipo: "testo", testo: `Raggruppa queste ${foto.length} foto per documento (numeri da 1 a ${foto.length}).` });
    const res = await generaJSON({
      uso: "scan",
      system: SYSTEM_GRUPPI,
      parti,
      schema: SCHEMA_GRUPPI as unknown as Record<string, unknown>,
      nomeSchema: "gruppi_documenti",
      maxTokens: 2000,
      sforzo: "low",
    });
    if (res.esito !== "ok") throw new Error(res.esito);
    const docs = (JSON.parse(res.testo) as { documenti?: { foto?: number[] }[] }).documenti ?? [];
    const visti = new Set<number>();
    const trovati: FileDocumento[][] = [];
    for (const d of docs) {
      const idx = [...new Set(d.foto ?? [])].filter((n) => Number.isInteger(n) && n >= 1 && n <= foto.length).sort((a, b) => a - b);
      if (idx.some((n) => visti.has(n))) throw new Error("foto in due gruppi");
      idx.forEach((n) => visti.add(n));
      if (idx.length) trovati.push(idx.map((n) => foto[n - 1]));
    }
    if (visti.size !== foto.length) throw new Error("foto mancanti");
    gruppi.push(...trovati);
  } catch (e) {
    console.warn("[telegram] raggruppamento foto non riuscito: un solo documento", e);
    gruppi.push(foto);
  }
  return gruppi;
}

async function leggiBozza(
  bozzaId: string,
  chatId: string,
  rispostaId: number | null,
  album: boolean,
  mittente: string,
): Promise<void> {
  const mostraSu = (id: number | null) => async (testo: string, tastiera?: Tastiera) => {
    if (id) await modificaMessaggio(chatId, id, testo, tastiera);
    else await inviaMessaggio(chatId, testo, { tastiera });
  };
  const mostra = mostraSu(rispostaId);
  try {
    if (album) await new Promise((r) => setTimeout(r, ATTESA_ALBUM_MS));
    const bozza = await prisma.bozzaBolla.findUniqueOrThrow({ where: { id: bozzaId } });

    const files: FileDocumento[] = [];
    for (const [i, id] of bozza.file.slice(0, MAX_FILE_INSIEME).entries()) {
      const f = await scaricaFile(id);
      if (!f) throw new Error("download non riuscito");
      const nome = f.percorso.split("/").pop() || `pagina-${i + 1}`;
      files.push({ nome, tipo: tipoDaNome(nome), buf: f.buf });
    }

    const gruppi = files.length > 1 ? await raggruppaDocumenti(files) : [files];

    // un messaggio (e una bozza) per documento: il primo usa la bozza già creata
    const lavori: { id: string; mostra: (t: string, k?: Tastiera) => Promise<void>; files: FileDocumento[] }[] = [
      { id: bozzaId, mostra, files: gruppi[0] },
    ];
    if (gruppi.length > 1) {
      await mostra(`📚 Ho ricevuto <b>${gruppi.length} documenti diversi</b>: li leggo tutti, un riepilogo per ciascuno.\n\n⏳ Documento 1 di ${gruppi.length}…`);
      for (let k = 1; k < gruppi.length; k++) {
        const msg = (await inviaMessaggio(chatId, `⏳ Documento ${k + 1} di ${gruppi.length}…`)) as { message_id?: number } | null;
        if (!msg?.message_id) continue;
        const b = await prisma.bozzaBolla.create({
          data: {
            chatId,
            messageId: msg.message_id, // id del messaggio del bot: unico nella chat
            mittente,
            stato: "ELABORAZIONE",
            file: [],
            rispostaId: msg.message_id,
          },
        });
        lavori.push({ id: b.id, mostra: mostraSu(msg.message_id), files: gruppi[k] });
      }
    }

    // due documenti alla volta: veloce ma senza superare i limiti dell'AI
    let prossimo = 0;
    const lavora = async () => {
      while (prossimo < lavori.length) {
        const l = lavori[prossimo++];
        await leggiDocumento(l.id, l.files, l.mostra);
      }
    };
    await Promise.all([lavora(), lavora()]);
  } catch (e) {
    console.error("[telegram] lettura bolla", e);
    await prisma.bozzaBolla
      .updateMany({ where: { id: bozzaId, stato: "ELABORAZIONE" }, data: { stato: "ERRORE", errore: "errore interno" } })
      .catch(() => {});
    await mostra("⚠️ Non sono riuscito a leggere i file. Rimandali (meglio in PDF o foto ben dritte).");
  }
}

async function leggiDocumento(
  bozzaId: string,
  files: FileDocumento[],
  mostra: (testo: string, tastiera?: Tastiera) => Promise<void>,
): Promise<void> {
  try {
    const esito = await analizzaDocumento(files);
    if (!esito.ok) {
      await prisma.bozzaBolla.update({ where: { id: bozzaId }, data: { stato: "ERRORE", errore: esito.errore.slice(0, 500) } });
      await mostra(`⚠️ Non sono riuscito a leggere questo documento: ${escapeHtml(esito.errore)}`);
      return;
    }
    const bozza: Bozza = esito.risultato;
    await prisma.bozzaBolla.update({
      where: { id: bozzaId },
      data: { stato: "IN_ATTESA", risultato: JSON.stringify(bozza) },
    });
    const { testo, tastiera } = riepilogo(bozzaId, bozza, "IN_ATTESA");
    await mostra(testo, tastiera);
  } catch (e) {
    console.error("[telegram] lettura documento", e);
    await prisma.bozzaBolla
      .update({ where: { id: bozzaId }, data: { stato: "ERRORE", errore: "errore interno" } })
      .catch(() => {});
    await mostra("⚠️ Non sono riuscito a leggere questo documento. Rimandalo da solo.");
  }
}

// --- stato delle righe ----------------------------------------------------------

type StatoRiga = "certa" | "nuova" | "controllo" | "saltata";

/** Una riga si carica solo se è sicura o se qualcuno ha risposto alla domanda. */
function statoRiga(r: RigaBozza): StatoRiga {
  if (r.decisione === "salta") return "saltata";
  if (r.decisione === "nuovo") return "nuova";
  if (r.decisione === "articolo") return "certa";
  if (r.dubbia) return "controllo";
  if (r.match) return r.match.certo ? "certa" : "controllo";
  // nessun articolo: nuovo senza chiedere solo se non c'è niente di simile, o
  // se l'AI ha escluso con sicurezza tutti gli articoli simili
  return r.candidati.length === 0 || (r.fonte === "nessuno" && r.confidenza >= 0.85) ? "nuova" : "controllo";
}

/** Articoli proposti nei pulsanti: prima quello indicato dall'AI. */
function opzioni(r: RigaBozza): CandidatoRiga[] {
  const out: CandidatoRiga[] = [];
  for (const c of [r.match, ...r.candidati]) if (c && !out.some((o) => o.id === c.id)) out.push(c);
  return out.slice(0, 4);
}

const COLLO = /^(ct|cf|crt|cart|cartone|conf|confezione|cassa|cs|pack|fardello|fd|scatola|sc|box)\.?$/i;

/**
 * Pezzi di magazzino per 1 unità della riga quando l'articolo l'ha scelto una
 * persona: si sceglie tra 1 e "pezzi per confezione" quello che rende il prezzo
 * più simile all'ultimo acquisto di quell'articolo.
 */
function fattorePerScelta(r: RigaBozza, scelto: CandidatoRiga): number {
  if (r.match?.id === scelto.id) return r.fattore || 1;
  const pezzi = r.pezziPerConfezione && r.pezziPerConfezione > 1 ? r.pezziPerConfezione : null;
  if (!pezzi) return 1;
  if (r.prezzoUnit > 0 && scelto.prezzoUnit > 0) {
    const distanza = (f: number) => Math.abs(Math.log(r.prezzoUnit / f / scelto.prezzoUnit));
    return distanza(pezzi) < distanza(1) ? pezzi : 1;
  }
  return r.um && COLLO.test(r.um.trim()) ? pezzi : 1;
}

// --- riepilogo e domanda ----------------------------------------------------------

function descrizioneDomanda(ris: Bozza, i: number, numeroDomanda: number, totaleDomande: number): string {
  const r = ris.righe[i];
  const pezzi = r.quantita * (r.fattore || 1);
  const linee = [
    "",
    `❓ <b>Domanda ${numeroDomanda} di ${totaleDomande}</b> — riga ${i + 1} della fattura:`,
    `<code>${escapeHtml(corto(r.testoOriginale || r.prodotto, 90))}</code>`,
    `${fmt(r.quantita)}${r.um ? ` ${escapeHtml(r.um)}` : ""}` +
      (r.prezzoUnit > 0 ? ` a ${euro(r.prezzoUnit)}` : "") +
      (r.fattore && r.fattore !== 1 ? ` (= ${fmt(pezzi)} pezzi)` : ""),
  ];
  if (r.dubbia) linee.push(`⚠️ Lettura incerta${r.nota ? `: ${escapeHtml(r.nota)}` : ""} — controlla quantità e prezzo sulla carta.`);
  if (r.match)
    linee.push(
      `Secondo me è <b>${escapeHtml(r.match.prodotto)}</b>` +
        (r.motivo ? ` (${escapeHtml(corto(r.motivo, 120))})` : ""),
    );
  else if (r.motivo) linee.push(`<i>${escapeHtml(corto(r.motivo, 140))}</i>`);
  const ops = opzioni(r);
  if (ops.length) {
    linee.push("Articoli del magazzino:");
    ops.forEach((c, k) =>
      linee.push(
        `<b>${k + 1}</b>) ${escapeHtml(c.prodotto)}` +
          (c.prezzoUnit > 0 ? ` · ${euro(c.prezzoUnit)}` : "") +
          ` · giacenza ${fmt(c.quantita)}` +
          (c.fornitore ? ` · ${escapeHtml(corto(c.fornitore, 30))}` : ""),
      ),
    );
    linee.push("Tocca il numero giusto, oppure «Nuovo articolo» se non c'è:");
  } else linee.push("Non ho trovato articoli simili: è un articolo nuovo?");
  return linee.join("\n");
}

function riepilogo(bozzaId: string, ris: Bozza, stato: string, extra?: string): { testo: string; tastiera: Tastiera } {
  const stati = ris.righe.map(statoRiga);
  const n = (s: StatoRiga) => stati.filter((x) => x === s).length;
  const domande = stati.flatMap((s, i) => (s === "controllo" ? [i] : []));
  const giaRisposte = ris.righe.filter((r) => r.decisione).length;
  const giaCaricata = ris.avvisi.some((a) => a.includes("risulta già caricato"));
  const totale = ris.righe.reduce((s, r, i) => s + (stati[i] === "saltata" ? 0 : r.prezzoUnit * r.quantita), 0);

  const titolo =
    `🧾 <b>${escapeHtml(ris.tipoDocumento || "Bolla")}${ris.numero ? ` n. ${escapeHtml(ris.numero)}` : ""}</b>` +
    (ris.fornitore ? ` · ${escapeHtml(ris.fornitore)}` : "") +
    (ris.data ? ` · ${ris.data.split("-").reverse().join("/")}` : "");
  const testa = [
    titolo,
    `${ris.righe.length} righe${totale > 0 ? ` · ${euro(totale)} + IVA` : ""}`,
    `✅ ${n("certa")} riconosciute · 🆕 ${n("nuova")} nuove` +
      (domande.length ? ` · ❓ ${domande.length} da confermare` : "") +
      (n("saltata") ? ` · ⏭️ ${n("saltata")} escluse` : ""),
    "",
  ];
  const corpo = ris.righe.map((r, i) => {
    const s = stati[i];
    const q = r.fattore && r.fattore !== 1 ? `${fmt(r.quantita)}×${fmt(r.fattore)}` : fmt(r.quantita);
    if (s === "certa") return `✅ ${q} × ${escapeHtml(corto(r.match!.prodotto, 60))}`;
    if (s === "nuova") return `🆕 ${q} × ${escapeHtml(corto(r.prodotto, 60))} <i>(nuovo)</i>`;
    if (s === "saltata") return `⏭️ <s>${escapeHtml(corto(r.testoOriginale || r.prodotto, 60))}</s>`;
    return `❓ ${q} × ${escapeHtml(corto(r.testoOriginale || r.prodotto, 60))}`;
  });
  const coda: string[] = ris.avvisi.map((a) => `⚠️ ${escapeHtml(a)}`);
  if (extra) coda.push("", extra);

  const tastiera: Tastiera = [];
  if (stato === "IN_ATTESA") {
    if (domande.length > 0) {
      const i = domande[0];
      coda.push(descrizioneDomanda(ris, i, giaRisposte + 1, giaRisposte + domande.length));
      opzioni(ris.righe[i]).forEach((c, k) =>
        tastiera.push([
          {
            text: `${k + 1}) ${k === 0 && ris.righe[i].match ? "👉 " : ""}${corto(c.prodotto, 40)}`,
            callback_data: `br:${bozzaId}:${i}:${k}`,
          },
        ]),
      );
      tastiera.push([
        { text: "🆕 Nuovo articolo", callback_data: `br:${bozzaId}:${i}:n` },
        { text: "⏭️ Non caricare", callback_data: `br:${bozzaId}:${i}:x` },
      ]);
    } else if (n("certa") + n("nuova") > 0) {
      tastiera.push([
        {
          text: giaCaricata ? "⚠️ Carica comunque (risulta già caricata)" : "✅ Carica in magazzino",
          callback_data: `bc:${bozzaId}`,
        },
      ]);
    }
    tastiera.push([{ text: "✖️ Scarta tutta la fattura", callback_data: `bs:${bozzaId}` }]);
  }

  // Telegram accetta al massimo 4096 caratteri: se serve si accorcia l'elenco righe
  let righeMostrate = corpo.length;
  const componi = () => {
    const lista = corpo.slice(0, righeMostrate);
    if (righeMostrate < corpo.length) lista.push(`… e altre ${corpo.length - righeMostrate} righe`);
    return [...testa, ...lista, ...coda].join("\n");
  };
  let testo = componi();
  while (testo.length > 3900 && righeMostrate > 5) {
    righeMostrate -= 5;
    testo = componi();
  }
  return { testo, tastiera };
}

// --- pulsanti ------------------------------------------------------------------

/** Pulsanti delle bolle: bc:<id> carica, bs:<id> scarta, br:<id>:<riga>:<scelta> risposta. */
export async function gestisciCallbackBolla(
  cqId: string,
  chatId: string,
  messageId: number,
  dati: string,
  chi: string,
): Promise<void> {
  const [azione, bozzaId, rigaTxt, scelta] = dati.split(":");
  const bozza = await prisma.bozzaBolla.findUnique({ where: { id: bozzaId } });
  if (!bozza || bozza.chatId !== chatId || !bozza.risultato) return void (await rispondiCallback(cqId, "Non trovata."));
  const ris = JSON.parse(bozza.risultato) as Bozza;

  if (azione === "bs") {
    const c = await prisma.bozzaBolla.updateMany({ where: { id: bozzaId, stato: "IN_ATTESA" }, data: { stato: "SCARTATA" } });
    await rispondiCallback(cqId, c.count ? "Fattura scartata." : "Già gestita.");
    if (c.count) {
      const { testo } = riepilogo(bozzaId, ris, "SCARTATA", `✖️ Scartata da ${escapeHtml(chi)}: nulla è stato caricato.`);
      await modificaMessaggio(chatId, messageId, testo, []);
    }
    return;
  }

  if (azione === "br") {
    if (bozza.stato !== "IN_ATTESA") return void (await rispondiCallback(cqId, "Fattura già gestita."));
    const i = Number(rigaTxt);
    const r = ris.righe[i];
    if (!r || statoRiga(r) !== "controllo") return void (await rispondiCallback(cqId, "Già risposto."));
    let conferma: string;
    if (scelta === "n") {
      r.decisione = "nuovo";
      r.match = null;
      conferma = "Sarà un articolo nuovo";
    } else if (scelta === "x") {
      r.decisione = "salta";
      conferma = "Riga esclusa";
    } else {
      const c = opzioni(r)[Number(scelta)];
      if (!c) return void (await rispondiCallback(cqId, "Scelta non valida."));
      r.fattore = fattorePerScelta(r, c);
      r.match = { ...c, certo: true };
      r.decisione = "articolo";
      r.confidenza = 1;
      conferma = `→ ${c.prodotto}`;
    }
    r.chi = chi;
    // se nel frattempo un altro ha risposto, la mia risposta non sovrascrive la sua
    const ok = await prisma.bozzaBolla.updateMany({
      where: { id: bozzaId, stato: "IN_ATTESA", updatedAt: bozza.updatedAt },
      data: { risultato: JSON.stringify(ris) },
    });
    if (ok.count === 0) return void (await rispondiCallback(cqId, "Qualcun altro ha appena risposto: riprova."));
    await rispondiCallback(cqId, corto(conferma, 190));
    const { testo, tastiera } = riepilogo(bozzaId, ris, "IN_ATTESA");
    await modificaMessaggio(chatId, messageId, testo, tastiera);
    return;
  }

  if (azione !== "bc") return void (await rispondiCallback(cqId));

  // carica: solo se non resta nessuna domanda (ricontrollato qui, non ci si fida del pulsante)
  if (ris.righe.some((r) => statoRiga(r) === "controllo"))
    return void (await rispondiCallback(cqId, "Rispondi prima alle domande."));
  const daCaricare = ris.righe.filter((r) => statoRiga(r) !== "saltata");
  if (daCaricare.length === 0) return void (await rispondiCallback(cqId, "Nessuna riga da caricare."));
  const presa = await prisma.bozzaBolla.updateMany({ where: { id: bozzaId, stato: "IN_ATTESA" }, data: { stato: "CARICAMENTO" } });
  if (presa.count === 0) return void (await rispondiCallback(cqId, "Già gestita."));

  const esito = await salvaBolla(
    {
      numero: ris.numero,
      fornitore: ris.fornitore,
      data: ris.data,
      invio: `tg:${bozzaId}`, // anche con doppio tocco la merce si carica una volta sola
      righe: daCaricare.map((r) => ({
        prodotto: r.prodotto,
        testoOriginale: r.testoOriginale,
        codice: r.codice,
        categoria: r.categoria,
        tipologia: r.tipologia,
        fornitore: r.fornitore,
        prezzoUnit: r.prezzoUnit,
        ivaRate: r.ivaRate,
        quantita: r.quantita,
        fattore: r.fattore,
        productId: statoRiga(r) === "certa" ? (r.match?.id ?? null) : null,
      })),
    },
    null,
  );
  if (!esito.ok) {
    await prisma.bozzaBolla.updateMany({ where: { id: bozzaId, stato: "CARICAMENTO" }, data: { stato: "IN_ATTESA" } });
    return void (await rispondiCallback(cqId, corto(esito.errore, 190)));
  }
  await prisma.bozzaBolla.update({ where: { id: bozzaId }, data: { stato: "CARICATA", bollaId: esito.bollaId } });
  await rispondiCallback(cqId, "Caricata in magazzino ✅");
  const { testo } = riepilogo(
    bozzaId,
    ris,
    "CARICATA",
    `✅ <b>Caricata in magazzino</b> da ${escapeHtml(chi)}: ${esito.aggiornati} articoli aggiornati, ${esito.nuovi} nuovi. Le risposte sono memorizzate: la prossima volta queste righe le riconosco da solo.`,
  );
  await modificaMessaggio(chatId, messageId, testo, []);
}

/** Bozza per la pagina Scansiona (solo se ancora da caricare). */
export async function bozzaPerScansiona(id: string): Promise<RisultatoScan | null> {
  const b = await prisma.bozzaBolla.findUnique({ where: { id } });
  if (!b || b.stato !== "IN_ATTESA" || !b.risultato) return null;
  return JSON.parse(b.risultato) as RisultatoScan;
}
