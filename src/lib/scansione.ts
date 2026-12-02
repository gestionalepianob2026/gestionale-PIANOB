// Lettura di una bolla/fattura (foto, PDF, Excel, CSV, XML) e abbinamento al
// magazzino. Usata dalla pagina "Scansiona" e dal bot Telegram: stessa AI,
// stesse regole, stesso risultato.

import readExcelFile from "read-excel-file/node";
import { prisma } from "@/lib/prisma";
import { aiConfigurata, aiErrorMessage, generaJSON, type Parte } from "@/lib/ai";
import {
  BOLLA_SCHEMA,
  SYSTEM_BOLLA,
  foglioATesto,
  leggiFatturaXml,
  normalizzaDocumento,
  descriviTassonomia,
  type DocumentoEstratto,
  type Tassonomia,
} from "@/lib/bolla";
import { abbinaDocumento, type RigaAbbinata } from "@/lib/abbina-bolla";
import { caricaFornitori, risolviFornitore } from "@/lib/fornitori";

export const MAX_FILES = 6;
export const MAX_BYTES = 20 * 1024 * 1024; // per file
const MAX_IMG_BYTES = 4_800_000; // l'API Anthropic accetta immagini fino a 5 MB
const MAX_TEXT = 80_000; // caratteri di testo (Excel/CSV) inviati all'AI

export type FileDocumento = { nome: string; tipo: string; buf: Buffer };

export type RisultatoScan = {
  fonte: "xml" | "ai";
  numero: string | null;
  fornitore: string | null;
  data: string | null;
  tipoDocumento: string;
  avvisi: string[];
  righe: RigaAbbinata[];
};

export type EsitoScan =
  | { ok: true; risultato: RisultatoScan }
  | { ok: false; errore: string; status: number; code?: string };

type Kind = "pdf" | "image" | "xlsx" | "xls" | "xml" | "text" | "heic" | "altro";

function classifica(f: FileDocumento): Kind {
  const nome = f.nome.toLowerCase();
  const t = f.tipo.toLowerCase();
  if (t === "application/pdf" || nome.endsWith(".pdf")) return "pdf";
  if (/\.(heic|heif)$/.test(nome) || /heic|heif/.test(t)) return "heic";
  if (t.startsWith("image/") || /\.(jpe?g|png|webp|gif)$/.test(nome)) return "image";
  if (nome.endsWith(".xlsx") || t.includes("spreadsheetml")) return "xlsx";
  if (nome.endsWith(".xls") || t === "application/vnd.ms-excel") return "xls";
  if (nome.endsWith(".xml") || nome.endsWith(".p7m") || t.includes("xml")) return "xml";
  if (nome.endsWith(".csv") || nome.endsWith(".txt") || t.startsWith("text/")) return "text";
  return "altro";
}

function mediaTypeImmagine(buf: Buffer, dichiarato: string) {
  if (buf[0] === 0x89 && buf[1] === 0x50) return "image/png" as const;
  if (buf[0] === 0xff && buf[1] === 0xd8) return "image/jpeg" as const;
  if (buf[0] === 0x47 && buf[1] === 0x49) return "image/gif" as const;
  if (buf.subarray(8, 12).toString() === "WEBP") return "image/webp" as const;
  if (dichiarato === "image/png") return "image/png" as const;
  return "image/jpeg" as const;
}

function decodificaTesto(buf: Buffer): string {
  const utf8 = buf.toString("utf8");
  return utf8.includes("�") ? buf.toString("latin1") : utf8;
}

/** Allinea i fornitori letti a quelli già in uso (Giesse = giesse = GIESSE). */
async function uniscaFornitori(doc: DocumentoEstratto) {
  const mappa = await caricaFornitori(prisma);
  doc.fornitore = risolviFornitore(mappa, doc.fornitore);
  for (const r of doc.righe) r.fornitore = risolviFornitore(mappa, r.fornitore) ?? doc.fornitore;
}

/** Categorie del magazzino (macro → sottocategorie in uso). */
async function caricaTassonomia(): Promise<Tassonomia> {
  const g = await prisma.product.groupBy({ by: ["categoria", "tipologia"], _count: true });
  const t: Tassonomia = new Map();
  for (const r of g.sort((x, y) => y._count - x._count)) {
    const subs = t.get(r.categoria) ?? [];
    if (r.tipologia && !subs.includes(r.tipologia)) subs.push(r.tipologia);
    t.set(r.categoria, subs);
  }
  return t;
}

async function completa(doc: DocumentoEstratto, fonte: "xml" | "ai"): Promise<EsitoScan> {
  await uniscaFornitori(doc);
  const { righe, avvisoAI } = await abbinaDocumento(prisma, doc);
  let giaCaricata: string | null = null;
  if (doc.numero) {
    const prec = await prisma.bolla.findFirst({
      where: { numero: doc.numero, ...(doc.fornitore ? { fornitore: { equals: doc.fornitore, mode: "insensitive" } } : {}) },
      select: { createdAt: true },
      orderBy: { createdAt: "desc" },
    });
    if (prec)
      giaCaricata = `Attenzione: il documento n. ${doc.numero}${doc.fornitore ? ` di ${doc.fornitore}` : ""} risulta già caricato il ${prec.createdAt.toLocaleDateString("it-IT", { timeZone: "Europe/Rome" })}. Se lo confermi di nuovo, la merce viene caricata due volte.`;
  }
  return {
    ok: true,
    risultato: {
      fonte,
      numero: doc.numero,
      fornitore: doc.fornitore,
      data: doc.data,
      tipoDocumento: doc.tipoDocumento,
      avvisi: [...(giaCaricata ? [giaCaricata] : []), ...doc.avvisi, ...(avvisoAI ? [avvisoAI] : [])],
      righe,
    },
  };
}

const errore = (errore: string, status: number, code?: string): EsitoScan => ({ ok: false, errore, status, code });

/** Legge i file (tutti = lo stesso documento) e abbina le righe al magazzino. */
export async function analizzaDocumento(files: FileDocumento[]): Promise<EsitoScan> {
  if (files.length === 0) return errore("Nessun file ricevuto", 400);
  if (files.length > MAX_FILES) return errore(`Puoi caricare al massimo ${MAX_FILES} file per volta.`, 400);

  const letti: (FileDocumento & { kind: Kind })[] = [];
  for (const f of files) {
    if (f.buf.length > MAX_BYTES) return errore(`“${f.nome}” è troppo grande (massimo 20 MB).`, 413);
    const kind = classifica(f);
    if (kind === "heic")
      return errore(`“${f.nome}”: il formato HEIC non è supportato. Scatta in JPG o usa “Più compatibile” nelle impostazioni foto.`, 400);
    if (kind === "xls")
      return errore(`“${f.nome}”: il vecchio formato .xls non è leggibile. Salvalo come .xlsx (o CSV) e riprova.`, 400);
    if (kind === "altro")
      return errore(`“${f.nome}”: formato non supportato. Usa foto (JPG/PNG), PDF, Excel (.xlsx), CSV o fattura XML.`, 400);
    if (kind === "image" && f.buf.length > MAX_IMG_BYTES)
      return errore(`“${f.nome}”: immagine troppo pesante (oltre 5 MB). Riprova: l'app la riduce da sola dal telefono.`, 413);
    letti.push({ ...f, kind });
  }

  const tassonomia = await caricaTassonomia();

  // Fattura elettronica XML da sola: lettura deterministica, senza AI.
  if (letti.length === 1 && letti[0].kind === "xml") {
    const doc = leggiFatturaXml(decodificaTesto(letti[0].buf), tassonomia);
    if (doc) return completa(doc, "xml");
    // XML non riconosciuto come FatturaPA: proseguo con l'AI sul testo.
  }

  if (!aiConfigurata())
    return errore(
      "Scansione AI non ancora attiva: inserisci la chiave dell'AI (OPENAI_API_KEY o ANTHROPIC_API_KEY) nelle impostazioni del server. Intanto puoi caricare fatture XML o inserire le righe a mano.",
      503,
      "NO_API_KEY",
    );

  // Costruzione dei contenuti per l'AI (tutti i file = lo stesso documento).
  const parti: Parte[] = [];
  let haImmagini = false;
  let testoTotale = 0;
  for (const [i, f] of letti.entries()) {
    if (letti.length > 1) parti.push({ tipo: "testo", testo: `File ${i + 1} di ${letti.length}: ${f.nome}` });
    if (f.kind === "pdf") {
      haImmagini = true;
      parti.push({ tipo: "pdf", nome: f.nome, base64: f.buf.toString("base64") });
    } else if (f.kind === "image") {
      haImmagini = true;
      parti.push({ tipo: "immagine", mediaType: mediaTypeImmagine(f.buf, f.tipo), base64: f.buf.toString("base64") });
    } else if (f.kind === "xlsx") {
      try {
        const fogli = await readExcelFile(f.buf);
        for (const s of fogli) {
          const t = foglioATesto(s.sheet, s.data as unknown[][]);
          testoTotale += t.length;
          parti.push({ tipo: "testo", testo: t });
        }
      } catch {
        return errore(`“${f.nome}”: non riesco ad aprire il file Excel (danneggiato o protetto da password).`, 400);
      }
    } else {
      const t = decodificaTesto(f.buf).slice(0, MAX_TEXT);
      testoTotale += t.length;
      parti.push({ tipo: "testo", testo: `### ${f.nome}\n${t}` });
    }
  }
  if (testoTotale > MAX_TEXT * 2)
    return errore("I fogli sono troppo grandi: carica solo il foglio o le righe della consegna.", 413);

  parti.push({
    tipo: "testo",
    testo:
      "Estrai i dati di questo documento (può essere una foto ruotata o scritta a mano, un PDF, una fattura o un foglio Excel). Il fornitore è il mittente/cedente, non il bar destinatario." +
      (tassonomia.size ? `\n\n${descriviTassonomia(tassonomia)}` : ""),
  });

  try {
    // Grafie a mano e foto storte richiedono più ragionamento; i fogli di testo no.
    const out = await generaJSON({
      uso: "scan",
      system: SYSTEM_BOLLA,
      parti,
      schema: BOLLA_SCHEMA as unknown as Record<string, unknown>,
      nomeSchema: "documento_acquisto",
      maxTokens: 32000,
      sforzo: haImmagini ? "high" : "medium",
    });

    if (out.esito === "rifiutato")
      return errore("L'AI ha rifiutato di leggere questo file. Prova con una foto diversa.", 422);

    let parsed: Record<string, unknown>;
    try {
      if (out.esito === "troncato") throw new Error("troncato");
      parsed = JSON.parse(out.testo);
    } catch {
      // risposta tagliata (limite di lunghezza) o non valida
      return errore(
        out.esito === "troncato"
          ? "Il documento è molto lungo e la lettura è stata interrotta: caricalo a pezzi (poche pagine per volta)."
          : "Non sono riuscito a leggere la risposta dell'AI. Riprova.",
        502,
      );
    }

    return await completa(normalizzaDocumento(parsed, tassonomia), "ai");
  } catch (e) {
    console.error("scan error", e);
    const { message, status } = aiErrorMessage(e);
    return errore(message, status);
  }
}
