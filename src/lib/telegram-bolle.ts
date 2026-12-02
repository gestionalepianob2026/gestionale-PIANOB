// Bot Telegram: una foto o un PDF di una bolla/fattura mandato nel gruppo
// viene letto dall'AI (la stessa della pagina "Scansiona") e abbinato al
// magazzino. Il bot risponde con il riepilogo e:
//  - se ogni riga è certa: pulsante «✅ Carica in magazzino» (un tocco);
//  - se qualcosa va controllato: pulsante «🔎 Controlla nel gestionale», che
//    apre la pagina Scansiona già compilata con questa bolla.
// Più foto mandate insieme (album) = pagine della stessa bolla.
// La lettura dura fino a un paio di minuti: avviene DOPO aver risposto a
// Telegram (after), altrimenti Telegram ripeterebbe il messaggio.

import { after } from "next/server";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { analizzaDocumento, type FileDocumento, type RisultatoScan } from "@/lib/scansione";
import { salvaBolla } from "@/lib/salva-bolla";
import type { RigaAbbinata } from "@/lib/abbina-bolla";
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
const ATTESA_ALBUM_MS = 4000; // tempo per ricevere tutte le foto di un album

const fmt = (n: number) => new Intl.NumberFormat("it-IT", { maximumFractionDigits: 2 }).format(n);
const euro = (n: number) => new Intl.NumberFormat("it-IT", { style: "currency", currency: "EUR" }).format(n);

/** true se il messaggio contiene un documento da leggere come bolla. */
export function eBolla(m: TgMessaggioMedia): boolean {
  return !!(m.photo?.length || m.document);
}

function urlSito(): string | null {
  const u = process.env.PUBLIC_URL || process.env.RENDER_EXTERNAL_URL || "";
  return /^https:\/\//.test(u) ? u.replace(/\/+$/, "") : null;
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

// --- arrivo della foto/PDF -------------------------------------------------------

export async function gestisciBolla(m: TgMessaggioMedia, chatId: string, mittente: string): Promise<void> {
  const file = fileDelMessaggio(m);
  if (!file) return;
  if (file.dimensione > MAX_FILE_TG) {
    await inviaMessaggio(chatId, "⚠️ File troppo grande per il bot (massimo 20 MB): caricalo dalla pagina Scansiona del gestionale.", {
      rispondiA: m.message_id,
    });
    return;
  }

  // Album: la prima foto crea la bozza, le altre si aggiungono a quella.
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
      // messaggio già ricevuto (Telegram riprova) o foto di un album arrivata insieme alla prima
      if (m.media_group_id)
        await prisma.bozzaBolla.updateMany({
          where: { chatId, gruppoMedia: m.media_group_id, stato: "ELABORAZIONE", NOT: { file: { has: file.id } } },
          data: { file: { push: file.id } },
        });
      return;
    }
    throw e;
  }

  const risposta = (await inviaMessaggio(chatId, "⏳ Sto leggendo la bolla… (di solito meno di un minuto)", {
    rispondiA: m.message_id,
  })) as { message_id?: number } | null;
  const rispostaId = risposta?.message_id ?? null;
  await prisma.bozzaBolla.update({ where: { id: bozzaId }, data: { rispostaId } });

  after(() => leggiBozza(bozzaId, chatId, rispostaId, !!m.media_group_id));
}

async function leggiBozza(bozzaId: string, chatId: string, rispostaId: number | null, album: boolean): Promise<void> {
  const mostra = async (testo: string, tastiera?: Tastiera) => {
    if (rispostaId) await modificaMessaggio(chatId, rispostaId, testo, tastiera);
    else await inviaMessaggio(chatId, testo, { tastiera });
  };
  try {
    if (album) await new Promise((r) => setTimeout(r, ATTESA_ALBUM_MS));
    const bozza = await prisma.bozzaBolla.findUniqueOrThrow({ where: { id: bozzaId } });

    const files: FileDocumento[] = [];
    for (const [i, id] of bozza.file.entries()) {
      const f = await scaricaFile(id);
      if (!f) throw new Error("download non riuscito");
      const nome = f.percorso.split("/").pop() || `pagina-${i + 1}`;
      files.push({ nome, tipo: tipoDaNome(nome), buf: f.buf });
    }

    const esito = await analizzaDocumento(files);
    if (!esito.ok) {
      await prisma.bozzaBolla.update({ where: { id: bozzaId }, data: { stato: "ERRORE", errore: esito.errore.slice(0, 500) } });
      await mostra(`⚠️ Non sono riuscito a leggere la bolla: ${escapeHtml(esito.errore)}`);
      return;
    }
    await prisma.bozzaBolla.update({
      where: { id: bozzaId },
      data: { stato: "IN_ATTESA", risultato: JSON.stringify(esito.risultato) },
    });
    const { testo, tastiera } = riepilogo(bozzaId, esito.risultato, "IN_ATTESA");
    await mostra(testo, tastiera);
  } catch (e) {
    console.error("[telegram] lettura bolla", e);
    await prisma.bozzaBolla
      .update({ where: { id: bozzaId }, data: { stato: "ERRORE", errore: "errore interno" } })
      .catch(() => {});
    await mostra("⚠️ Non sono riuscito a leggere la bolla. Riprova o caricala dalla pagina Scansiona del gestionale.");
  }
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

// --- riepilogo -----------------------------------------------------------------

type StatoRiga = "certa" | "nuova" | "controllo";

/** Una riga si carica da Telegram solo se è sicura: articolo certo, o nuovo senza dubbi. */
function statoRiga(r: RigaAbbinata): StatoRiga {
  if (r.dubbia) return "controllo";
  if (r.match) return r.match.certo ? "certa" : "controllo";
  // nessun articolo: nuovo senza chiedere solo con le stesse regole della pagina
  // Scansiona (nessun candidato, o l'AI li ha esclusi tutti con sicurezza)
  return r.candidati.length === 0 || (r.fonte === "nessuno" && r.confidenza >= 0.85) ? "nuova" : "controllo";
}

function riepilogo(
  bozzaId: string,
  ris: RisultatoScan,
  stato: string,
  extra?: string,
): { testo: string; tastiera: Tastiera } {
  const stati = ris.righe.map(statoRiga);
  const n = (s: StatoRiga) => stati.filter((x) => x === s).length;
  const daControllare = n("controllo");
  const giaCaricata = ris.avvisi.some((a) => a.includes("risulta già caricato"));
  const totale = ris.righe.reduce((s, r) => s + r.prezzoUnit * r.quantita, 0);

  const titolo =
    `🧾 <b>${escapeHtml(ris.tipoDocumento || "Bolla")}${ris.numero ? ` n. ${escapeHtml(ris.numero)}` : ""}</b>` +
    (ris.fornitore ? ` · ${escapeHtml(ris.fornitore)}` : "") +
    (ris.data ? ` · ${ris.data.split("-").reverse().join("/")}` : "");
  const linee = [
    titolo,
    `${ris.righe.length} righe${totale > 0 ? ` · ${euro(totale)} + IVA` : ""}`,
    `✅ ${n("certa")} riconosciute · 🆕 ${n("nuova")} nuove · ❓ ${daControllare} da controllare`,
    "",
  ];
  const MAX = 30;
  ris.righe.slice(0, MAX).forEach((r, i) => {
    const s = stati[i];
    const pezzi = r.quantita * (r.fattore || 1);
    const q = r.fattore && r.fattore !== 1 ? `${fmt(r.quantita)}×${fmt(r.fattore)}` : fmt(r.quantita);
    if (s === "certa") linee.push(`✅ ${q} × ${escapeHtml(r.match!.prodotto)}`);
    else if (s === "nuova") linee.push(`🆕 ${q} × ${escapeHtml(r.prodotto)} <i>(articolo nuovo)</i>`);
    else
      linee.push(
        `❓ ${fmt(pezzi)} × ${escapeHtml(r.testoOriginale || r.prodotto)}` +
          (r.match ? ` → ${escapeHtml(r.match.prodotto)}?` : " → nuovo?"),
      );
  });
  if (ris.righe.length > MAX) linee.push(`… e altre ${ris.righe.length - MAX} righe`);
  for (const a of ris.avvisi) linee.push(`⚠️ ${escapeHtml(a)}`);
  if (extra) linee.push("", extra);

  const tastiera: Tastiera = [];
  if (stato === "IN_ATTESA") {
    if (daControllare === 0 && !giaCaricata && ris.righe.length > 0)
      tastiera.push([{ text: "✅ Carica in magazzino", callback_data: `bc:${bozzaId}` }]);
    const url = urlSito();
    if (url) tastiera.push([{ text: daControllare ? "🔎 Controlla e carica nel gestionale" : "🔎 Apri nel gestionale", url: `${url}/scansiona?bozza=${bozzaId}` }]);
    tastiera.push([{ text: "✖️ Scarta", callback_data: `bs:${bozzaId}` }]);
    if (daControllare > 0 && !url) linee.push("", "Ci sono righe da controllare: apri <b>Scansiona</b> nel gestionale.");
  }
  return { testo: linee.join("\n"), tastiera };
}

// --- pulsanti ------------------------------------------------------------------

export async function gestisciCallbackBolla(
  cqId: string,
  chatId: string,
  messageId: number,
  azione: "bc" | "bs",
  bozzaId: string,
  chi: string,
): Promise<void> {
  const bozza = await prisma.bozzaBolla.findUnique({ where: { id: bozzaId } });
  if (!bozza || bozza.chatId !== chatId || !bozza.risultato) return void (await rispondiCallback(cqId, "Non trovata."));
  const ris = JSON.parse(bozza.risultato) as RisultatoScan;

  if (azione === "bs") {
    const c = await prisma.bozzaBolla.updateMany({ where: { id: bozzaId, stato: "IN_ATTESA" }, data: { stato: "SCARTATA" } });
    await rispondiCallback(cqId, c.count ? "Bolla scartata." : "Già gestita.");
    if (c.count) {
      const { testo } = riepilogo(bozzaId, ris, "SCARTATA", `✖️ Scartata da ${escapeHtml(chi)}: nulla è stato caricato.`);
      await modificaMessaggio(chatId, messageId, testo, []);
    }
    return;
  }

  // carica: solo se tutto è sicuro (ricontrollato qui, non ci si fida del pulsante)
  if (ris.righe.some((r) => statoRiga(r) === "controllo"))
    return void (await rispondiCallback(cqId, "Ci sono righe da controllare: usa il gestionale."));
  const presa = await prisma.bozzaBolla.updateMany({ where: { id: bozzaId, stato: "IN_ATTESA" }, data: { stato: "CARICAMENTO" } });
  if (presa.count === 0) return void (await rispondiCallback(cqId, "Già gestita."));

  const esito = await salvaBolla(
    {
      numero: ris.numero,
      fornitore: ris.fornitore,
      data: ris.data,
      invio: `tg:${bozzaId}`, // anche con doppio tocco la merce si carica una volta sola
      righe: ris.righe.map((r) => ({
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
        productId: r.match?.id ?? null,
      })),
    },
    null,
  );
  if (!esito.ok) {
    await prisma.bozzaBolla.updateMany({ where: { id: bozzaId, stato: "CARICAMENTO" }, data: { stato: "IN_ATTESA" } });
    return void (await rispondiCallback(cqId, esito.errore));
  }
  await prisma.bozzaBolla.update({ where: { id: bozzaId }, data: { stato: "CARICATA", bollaId: esito.bollaId } });
  await rispondiCallback(cqId, "Caricata in magazzino ✅");
  const { testo } = riepilogo(
    bozzaId,
    ris,
    "CARICATA",
    `✅ <b>Caricata in magazzino</b> da ${escapeHtml(chi)}: ${esito.aggiornati} articoli aggiornati, ${esito.nuovi} nuovi.`,
  );
  await modificaMessaggio(chatId, messageId, testo, []);
}

/** Bozza per la pagina Scansiona (solo se ancora da caricare). */
export async function bozzaPerScansiona(id: string): Promise<RisultatoScan | null> {
  const b = await prisma.bozzaBolla.findUnique({ where: { id } });
  if (!b || b.stato !== "IN_ATTESA" || !b.risultato) return null;
  return JSON.parse(b.risultato) as RisultatoScan;
}
