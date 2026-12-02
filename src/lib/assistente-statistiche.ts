// Assistente statistiche: si scrive cosa si vuole sapere ("statistiche sulle
// bevande analcoliche negli ultimi 3 mesi") e si riceve un Excel completo.
//
// Divisione dei compiti, per non avere mai numeri inventati:
//  1. l'AI (Claude) capisce la richiesta e la traduce in un PIANO: quali
//     articoli (categorie, sottocategorie, fornitori, parole), quale periodo,
//     quali fogli e colonne;
//  2. il gestionale calcola TUTTI i numeri dal database, in modo esatto;
//  3. l'AI legge le tabelle calcolate e scrive le osservazioni (solo con quei
//     numeri);
//  4. si genera l'Excel (copertina + un foglio per tabella), curato nell'aspetto.

import ExcelJS from "exceljs";
import { prisma } from "@/lib/prisma";
import { generaJSON } from "@/lib/ai";
import { normalizzaTermine } from "@/lib/consumi";
import { stessoFornitore } from "@/lib/abbina-bolla";
import { giornoRoma, dowRoma } from "@/lib/statistiche";

// --- metriche disponibili ------------------------------------------------------

type Formato = "testo" | "numero" | "euro" | "percento" | "data" | "giorni" | "sino";
type Metrica = { label: string; formato: Formato; somma?: boolean; descrizione: string };

const METRICHE_ARTICOLO: Record<string, Metrica> = {
  prodotto: { label: "Articolo", formato: "testo", descrizione: "nome dell'articolo" },
  categoria: { label: "Categoria", formato: "testo", descrizione: "macro-categoria" },
  tipologia: { label: "Sottocategoria", formato: "testo", descrizione: "sottocategoria" },
  fornitore: { label: "Fornitore", formato: "testo", descrizione: "fornitore abituale" },
  unita: { label: "Unità", formato: "testo", descrizione: "unità della giacenza (bt, kg, pz…)" },
  giacenza: { label: "Giacenza", formato: "numero", somma: true, descrizione: "quantità in magazzino oggi" },
  prezzo: { label: "Prezzo unitario", formato: "euro", descrizione: "ultimo costo unitario, IVA esclusa" },
  valore_giacenza: { label: "Valore giacenza", formato: "euro", somma: true, descrizione: "giacenza × prezzo" },
  soglia: { label: "Scorta minima", formato: "numero", descrizione: "soglia sotto scorta" },
  sotto_scorta: { label: "Sotto scorta", formato: "sino", descrizione: "giacenza sotto la soglia minima" },
  consumo: { label: "Consumo (pz)", formato: "numero", somma: true, descrizione: "pezzi scaricati nel periodo" },
  consumo_valore: { label: "Consumo (€)", formato: "euro", somma: true, descrizione: "valore a costo dei consumi del periodo" },
  quota_consumo: { label: "Quota consumo", formato: "percento", descrizione: "% del valore consumato sul totale della selezione" },
  consumo_medio_giorno: { label: "Consumo medio/giorno", formato: "numero", descrizione: "pezzi consumati al giorno nel periodo" },
  giorni_copertura: { label: "Giorni di copertura", formato: "giorni", descrizione: "per quanti giorni basta la giacenza al ritmo di consumo" },
  acquisti: { label: "Acquisti (pz)", formato: "numero", somma: true, descrizione: "pezzi caricati da bolle nel periodo" },
  acquisti_valore: { label: "Acquisti (€)", formato: "euro", somma: true, descrizione: "valore a costo degli acquisti del periodo" },
  rettifiche: { label: "Rettifiche inventario", formato: "numero", somma: true, descrizione: "differenza netta dei conteggi fisici (negativo = ammanchi)" },
  n_movimenti: { label: "N. movimenti", formato: "numero", somma: true, descrizione: "numero di movimenti nel periodo" },
  ultimo_acquisto: { label: "Ultimo acquisto", formato: "data", descrizione: "data dell'ultimo carico" },
  ultimo_consumo: { label: "Ultimo consumo", formato: "data", descrizione: "data dell'ultimo scarico" },
};

const METRICHE_GRUPPO: Record<string, Metrica> = {
  gruppo: { label: "Gruppo", formato: "testo", descrizione: "nome del gruppo" },
  n_articoli: { label: "N. articoli", formato: "numero", somma: true, descrizione: "articoli nel gruppo" },
  giacenza: METRICHE_ARTICOLO.giacenza,
  valore_giacenza: METRICHE_ARTICOLO.valore_giacenza,
  consumo: METRICHE_ARTICOLO.consumo,
  consumo_valore: METRICHE_ARTICOLO.consumo_valore,
  quota_consumo: METRICHE_ARTICOLO.quota_consumo,
  acquisti: METRICHE_ARTICOLO.acquisti,
  acquisti_valore: METRICHE_ARTICOLO.acquisti_valore,
  rettifiche: METRICHE_ARTICOLO.rettifiche,
  sotto_scorta: { label: "Articoli sotto scorta", formato: "numero", somma: true, descrizione: "quanti articoli sono sotto scorta" },
  articolo_top: { label: "Articolo più consumato", formato: "testo", descrizione: "articolo con il consumo in € più alto" },
};

const METRICHE_ANDAMENTO: Record<string, Metrica> = {
  periodo: { label: "Periodo", formato: "testo", descrizione: "giorno, settimana, mese o giorno della settimana" },
  consumo: METRICHE_ARTICOLO.consumo,
  consumo_valore: METRICHE_ARTICOLO.consumo_valore,
  acquisti: METRICHE_ARTICOLO.acquisti,
  acquisti_valore: METRICHE_ARTICOLO.acquisti_valore,
  n_movimenti: METRICHE_ARTICOLO.n_movimenti,
};

const GRUPPI = ["categoria", "tipologia", "fornitore"] as const;
const TEMPI = ["mese", "settimana", "giorno", "giorno_settimana"] as const;

// --- piano (scritto dall'AI) -------------------------------------------------------

type Foglio = {
  nome: string;
  tipo: "articoli" | "gruppi" | "andamento";
  raggruppa: string | null;
  colonne: string[];
  ordina: string | null;
  decrescente: boolean;
  limite: number | null;
};
export type Piano = {
  titolo: string;
  sottotitolo: string;
  filtro: {
    categorie: string[];
    tipologie: string[];
    fornitori: string[];
    parole: string[];
    escludi_parole: string[];
    solo_con_movimenti: boolean;
    solo_sotto_scorta: boolean;
  };
  periodo: { da: string | null; a: string | null; descrizione: string };
  fogli: Foglio[];
  non_disponibile: string | null;
};

const strOrNull = { anyOf: [{ type: "string" }, { type: "null" }] };
const SCHEMA_PIANO = {
  type: "object",
  additionalProperties: false,
  required: ["titolo", "sottotitolo", "filtro", "periodo", "fogli", "non_disponibile"],
  properties: {
    titolo: { type: "string" },
    sottotitolo: { type: "string" },
    filtro: {
      type: "object",
      additionalProperties: false,
      required: ["categorie", "tipologie", "fornitori", "parole", "escludi_parole", "solo_con_movimenti", "solo_sotto_scorta"],
      properties: {
        categorie: { type: "array", items: { type: "string" } },
        tipologie: { type: "array", items: { type: "string" } },
        fornitori: { type: "array", items: { type: "string" } },
        parole: { type: "array", items: { type: "string" } },
        escludi_parole: { type: "array", items: { type: "string" } },
        solo_con_movimenti: { type: "boolean" },
        solo_sotto_scorta: { type: "boolean" },
      },
    },
    periodo: {
      type: "object",
      additionalProperties: false,
      required: ["da", "a", "descrizione"],
      properties: { da: strOrNull, a: strOrNull, descrizione: { type: "string" } },
    },
    fogli: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["nome", "tipo", "raggruppa", "colonne", "ordina", "decrescente", "limite"],
        properties: {
          nome: { type: "string" },
          tipo: { type: "string", enum: ["articoli", "gruppi", "andamento"] },
          raggruppa: strOrNull,
          colonne: { type: "array", items: { type: "string" } },
          ordina: strOrNull,
          decrescente: { type: "boolean" },
          limite: { anyOf: [{ type: "integer" }, { type: "null" }] },
        },
      },
    },
    non_disponibile: strOrNull,
  },
} as const;

const elenco = (m: Record<string, Metrica>) =>
  Object.entries(m)
    .map(([k, v]) => `  - ${k}: ${v.descrizione}`)
    .join("\n");

const SYSTEM_PIANO = `Sei l'analista dati del gestionale di magazzino di un cocktail bar con cucina (PIANO B). Il titolare scrive in italiano, anche in modo sbrigativo, che statistiche vuole. Tu NON calcoli numeri: traduci la richiesta in un PIANO che il gestionale eseguirà sui dati veri.

DATI DISPONIBILI: articoli di magazzino (nome, categoria, sottocategoria, fornitore, giacenza, prezzo di costo, scorta minima) e movimenti (CARICO = acquisto da bolla, SCARICO = consumo di fine turno o dal bot, RETTIFICA = conteggio fisico). NON ci sono incassi, prezzi di vendita, scontrini, coperti, margini, personale: se la richiesta li vuole, scrivilo in "non_disponibile" e offri la cosa più vicina che si può calcolare (es. consumi a costo).

FILTRO (quali articoli). Usa i nomi ESATTI dell'elenco categorie/sottocategorie qui sotto. Interpreta con buon senso:
- "analcolici"/"bevande analcoliche"/"soft drink" = categoria BEVANDE (tutte le sue sottocategorie: acqua, bibite, succhi, toniche, tè freddo, sciroppi…); le birre sono alcoliche (ALCOLICI/Birra).
- "vini" = VINI; "bollicine"/"spumanti" = VINI con sottocategorie Bollicine e Champagne; "superalcolici"/"distillati" = ALCOLICI esclusi Birra, Aperitivi, Amari, Liquori se il senso è "spirits".
- un marchio o prodotto ("coca cola", "Nicola Gatta") va in "parole" (cerca nel nome dell'articolo); un fornitore in "fornitori".
- liste vuote = nessun limite. Se la richiesta è su tutto il magazzino lascia tutto vuoto.
- solo_con_movimenti=true quando si parla di consumi/acquisti/"cosa vendiamo", così non escono centinaia di righe a zero.

PERIODO: date YYYY-MM-DD (oggi è indicato sotto). Gli acquisti sono datati con la data della fattura/bolla (non del giorno in cui è stata caricata); i consumi con il giorno dello scarico. "ultimo mese" = ultimi 30 giorni; "quest'anno" = dal 1 gennaio; nessuna indicazione = null/null (tutto lo storico) e descrizione "tutto lo storico". I numeri di consumo e acquisto valgono solo nel periodo; giacenza e valore sono sempre di oggi.

FOGLI (da 2 a 5, nell'ordine in cui si leggono). Fai un report COMPLETO, come lo farebbe un bravo controller:
- tipo "gruppi" con raggruppa = ${GRUPPI.join(" | ")}: confronto tra gruppi. Colonne possibili:
${elenco(METRICHE_GRUPPO)}
- tipo "articoli": una riga per articolo. Colonne possibili:
${elenco(METRICHE_ARTICOLO)}
- tipo "andamento" con raggruppa = ${TEMPI.join(" | ")}: andamento nel tempo (scegli la grana adatta al periodo: giorno fino a 31 giorni, settimana fino a 6 mesi, mese oltre). Colonne possibili:
${elenco(METRICHE_ANDAMENTO)}
"ordina" è una delle colonne del foglio; per andamento usa "periodo" non decrescente. "limite" per le classifiche (es. top 20), altrimenti null. Nomi dei fogli brevi (max 28 caratteri). La prima colonna di un foglio articoli è "prodotto", di un foglio gruppi "gruppo", di un andamento "periodo".

Se ci sono richieste precedenti nella conversazione, la nuova può essere un seguito ("ora solo quelle di Coca Cola", "fammelo per mese"): parti dal piano precedente e modificalo.
TITOLO breve e chiaro; SOTTOTITOLO una frase che dice cosa contiene il report.`;

// --- dati ------------------------------------------------------------------------

type Articolo = {
  id: string;
  prodotto: string;
  categoria: string;
  tipologia: string | null;
  fornitore: string | null;
  unita: string | null;
  quantita: number;
  prezzoUnit: number;
  sogliaMin: number;
};
type Mov = { productId: string; tipo: string; quantita: number; qtaPrima: number; qtaDopo: number; createdAt: Date };

async function caricaDati() {
  const [articoli, movimenti] = await Promise.all([
    prisma.product.findMany({
      select: {
        id: true,
        prodotto: true,
        categoria: true,
        tipologia: true,
        fornitore: true,
        unita: true,
        quantita: true,
        prezzoUnit: true,
        sogliaMin: true,
      },
    }),
    prisma.movimento.findMany({
      select: { productId: true, tipo: true, quantita: true, qtaPrima: true, qtaDopo: true, createdAt: true, note: true },
    }),
  ]);
  const bolle = await prisma.bolla.findMany({ select: { numero: true, data: true, createdAt: true } });
  return { articoli: articoli as Articolo[], movimenti: dataAcquisti(movimenti, bolle) };
}

/**
 * Un acquisto conta nel giorno della FATTURA, non in quello in cui è stata
 * caricata (le fatture di novembre caricate il 2 dicembre sono acquisti di
 * novembre). Il movimento di carico nasce insieme alla sua bolla (stessa
 * transazione) e ne riporta il numero nella nota: così si ritrova la data.
 */
function dataAcquisti(
  movimenti: (Mov & { note: string | null })[],
  bolle: { numero: string | null; data: Date | null; createdAt: Date }[],
): Mov[] {
  const conData = bolle.filter((b) => b.data);
  return movimenti.map(({ note, ...m }) => {
    if (m.tipo !== "CARICO" || !note?.startsWith("Bolla")) return m;
    const numero = note.match(/^Bolla n\. (.+?)(?: · |$)/)?.[1]?.trim() ?? null;
    let migliore: { data: Date | null; distanza: number } | null = null;
    for (const b of conData) {
      if (numero && b.numero !== numero) continue;
      const distanza = Math.abs(b.createdAt.getTime() - m.createdAt.getTime());
      if (distanza <= 120_000 && (!migliore || distanza < migliore.distanza)) migliore = { data: b.data, distanza };
    }
    return migliore?.data ? { ...m, createdAt: migliore.data } : m;
  });
}

function contesto(articoli: Articolo[], movimenti: Mov[]): string {
  const tass = new Map<string, Map<string, number>>();
  for (const a of articoli) {
    const t = tass.get(a.categoria) ?? new Map<string, number>();
    const k = a.tipologia ?? "(senza sottocategoria)";
    t.set(k, (t.get(k) ?? 0) + 1);
    tass.set(a.categoria, t);
  }
  const forn = new Map<string, number>();
  for (const a of articoli) if (a.fornitore) forn.set(a.fornitore, (forn.get(a.fornitore) ?? 0) + 1);
  const date = movimenti.map((m) => m.createdAt.getTime());
  const primo = date.length ? giornoRoma(new Date(Math.min(...date))) : "nessuno";
  return [
    `OGGI: ${giornoRoma(new Date())}. Primo movimento registrato: ${primo}. Articoli: ${articoli.length}. Movimenti: ${movimenti.length}.`,
    "",
    "CATEGORIE → sottocategorie (numero articoli):",
    ...[...tass.entries()].map(
      ([c, t]) => `- ${c}: ${[...t.entries()].sort((x, y) => y[1] - x[1]).map(([k, n]) => `${k} (${n})`).join(", ")}`,
    ),
    "",
    "FORNITORI (numero articoli):",
    [...forn.entries()]
      .sort((x, y) => y[1] - x[1])
      .slice(0, 80)
      .map(([f, n]) => `${f} (${n})`)
      .join("; "),
  ].join("\n");
}

// --- calcolo ------------------------------------------------------------------------

type Valore = string | number | null;
export type FoglioCalcolato = {
  nome: string;
  colonne: { key: string; label: string; formato: Formato }[];
  righe: Record<string, Valore>[];
  totali: Record<string, Valore> | null;
};

const GIORNI = ["Lunedì", "Martedì", "Mercoledì", "Giovedì", "Venerdì", "Sabato", "Domenica"];
const MESI = ["gen", "feb", "mar", "apr", "mag", "giu", "lug", "ago", "set", "ott", "nov", "dic"];

function inizioGiorno(s: string | null, fine = false): number | null {
  if (!s || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  // mezzanotte di Roma ≈ 23:00/22:00 UTC del giorno prima: si allarga di 2 ore
  const t = Date.parse(`${s}T00:00:00Z`);
  return fine ? t + 86_400_000 + 2 * 3_600_000 : t - 2 * 3_600_000;
}

function filtraArticoli(articoli: Articolo[], f: Piano["filtro"]): Articolo[] {
  const cat = f.categorie.map((x) => x.toLowerCase());
  const tip = f.tipologie.map((x) => x.toLowerCase());
  const parole = f.parole.map(normalizzaTermine).filter(Boolean);
  const escludi = f.escludi_parole.map(normalizzaTermine).filter(Boolean);
  return articoli.filter((a) => {
    if (cat.length && !cat.includes(a.categoria.toLowerCase())) return false;
    if (tip.length && !tip.includes((a.tipologia ?? "").toLowerCase())) return false;
    if (f.fornitori.length && !f.fornitori.some((x) => stessoFornitore(a.fornitore, x) || normalizzaTermine(a.fornitore ?? "").includes(normalizzaTermine(x))))
      return false;
    const nome = normalizzaTermine(`${a.prodotto} ${a.fornitore ?? ""}`);
    if (parole.length && !parole.some((p) => nome.includes(p))) return false;
    if (escludi.some((p) => nome.includes(p))) return false;
    return true;
  });
}

function settimana(d: Date): string {
  const g = giornoRoma(d);
  const t = new Date(`${g}T12:00:00Z`);
  t.setUTCDate(t.getUTCDate() - dowRoma(d));
  return t.toISOString().slice(0, 10);
}

function calcola(piano: Piano, articoli: Articolo[], movimenti: Mov[]): FoglioCalcolato[] {
  const da = inizioGiorno(piano.periodo.da);
  const a = inizioGiorno(piano.periodo.a, true);
  let scelti = filtraArticoli(articoli, piano.filtro);
  const ids = new Set(scelti.map((x) => x.id));
  const tutti = movimenti.filter((m) => ids.has(m.productId));
  const nelPeriodo = tutti.filter((m) => (da === null || m.createdAt.getTime() >= da) && (a === null || m.createdAt.getTime() < a));

  const primo = nelPeriodo.length ? Math.min(...nelPeriodo.map((m) => m.createdAt.getTime())) : Date.now();
  const inizio = da ?? primo;
  const fine = Math.min(a ?? Date.now(), Date.now());
  const giorni = Math.max(1, Math.round((fine - inizio) / 86_400_000));

  // metriche per articolo
  const per = new Map<string, Record<string, Valore>>();
  for (const x of scelti) {
    per.set(x.id, {
      prodotto: x.prodotto,
      categoria: x.categoria,
      tipologia: x.tipologia,
      fornitore: x.fornitore,
      unita: x.unita ?? "pz",
      giacenza: x.quantita,
      prezzo: x.prezzoUnit,
      valore_giacenza: Math.max(0, x.quantita) * x.prezzoUnit,
      soglia: x.sogliaMin,
      sotto_scorta: x.sogliaMin > 0 && x.quantita < x.sogliaMin ? "Sì" : "No",
      consumo: 0,
      consumo_valore: 0,
      acquisti: 0,
      acquisti_valore: 0,
      rettifiche: 0,
      n_movimenti: 0,
      ultimo_acquisto: null,
      ultimo_consumo: null,
    });
  }
  const prezzo = new Map(scelti.map((x) => [x.id, x.prezzoUnit]));
  for (const m of nelPeriodo) {
    const r = per.get(m.productId)!;
    const p = prezzo.get(m.productId) ?? 0;
    r.n_movimenti = (r.n_movimenti as number) + 1;
    if (m.tipo === "SCARICO") {
      r.consumo = (r.consumo as number) + m.quantita;
      r.consumo_valore = (r.consumo_valore as number) + m.quantita * p;
    } else if (m.tipo === "CARICO") {
      r.acquisti = (r.acquisti as number) + m.quantita;
      r.acquisti_valore = (r.acquisti_valore as number) + m.quantita * p;
    } else if (m.tipo === "RETTIFICA") {
      r.rettifiche = (r.rettifiche as number) + (m.qtaDopo - m.qtaPrima);
    }
  }
  // ultime date su tutto lo storico (non solo il periodo)
  for (const m of tutti) {
    const r = per.get(m.productId)!;
    const k = m.tipo === "CARICO" ? "ultimo_acquisto" : m.tipo === "SCARICO" ? "ultimo_consumo" : null;
    if (k && (!r[k] || giornoRoma(m.createdAt) > (r[k] as string))) r[k] = giornoRoma(m.createdAt);
  }
  const totConsumoValore = [...per.values()].reduce((s, r) => s + (r.consumo_valore as number), 0);
  for (const r of per.values()) {
    const c = r.consumo as number;
    r.quota_consumo = totConsumoValore > 0 ? (r.consumo_valore as number) / totConsumoValore : 0;
    r.consumo_medio_giorno = c / giorni;
    r.giorni_copertura = c > 0 ? Math.max(0, r.giacenza as number) / (c / giorni) : null;
  }

  if (piano.filtro.solo_sotto_scorta) scelti = scelti.filter((x) => per.get(x.id)!.sotto_scorta === "Sì");
  if (piano.filtro.solo_con_movimenti) scelti = scelti.filter((x) => (per.get(x.id)!.n_movimenti as number) > 0);
  const righeArticoli = scelti.map((x) => per.get(x.id)!);

  const fogli: FoglioCalcolato[] = [];
  const nomiUsati = new Set<string>();
  for (const f of piano.fogli.slice(0, 6)) {
    const catalogo = f.tipo === "articoli" ? METRICHE_ARTICOLO : f.tipo === "gruppi" ? METRICHE_GRUPPO : METRICHE_ANDAMENTO;
    const primaCol = f.tipo === "articoli" ? "prodotto" : f.tipo === "gruppi" ? "gruppo" : "periodo";
    const chiavi = [primaCol, ...f.colonne.filter((c) => c !== primaCol && c in catalogo)];
    let righe: Record<string, Valore>[] = [];

    if (f.tipo === "articoli") {
      righe = righeArticoli.map((r) => ({ ...r }));
    } else if (f.tipo === "gruppi") {
      const by = (GRUPPI as readonly string[]).includes(f.raggruppa ?? "") ? (f.raggruppa as (typeof GRUPPI)[number]) : "categoria";
      const g = new Map<string, Record<string, Valore>>();
      for (const r of righeArticoli) {
        const k = (r[by] as string | null) || "(non indicato)";
        const t = g.get(k) ?? {
          gruppo: k, n_articoli: 0, giacenza: 0, valore_giacenza: 0, consumo: 0, consumo_valore: 0,
          acquisti: 0, acquisti_valore: 0, rettifiche: 0, sotto_scorta: 0, articolo_top: null, _top: -1,
        };
        for (const c of ["giacenza", "valore_giacenza", "consumo", "consumo_valore", "acquisti", "acquisti_valore", "rettifiche"])
          t[c] = (t[c] as number) + (r[c] as number);
        t.n_articoli = (t.n_articoli as number) + 1;
        if (r.sotto_scorta === "Sì") t.sotto_scorta = (t.sotto_scorta as number) + 1;
        if ((r.consumo_valore as number) > (t._top as number) && (r.consumo_valore as number) > 0) {
          t._top = r.consumo_valore as number;
          t.articolo_top = r.prodotto as string;
        }
        g.set(k, t);
      }
      const tot = [...g.values()].reduce((s, r) => s + (r.consumo_valore as number), 0);
      righe = [...g.values()].map((r) => {
        const { _top, ...resto } = r;
        void _top;
        return { ...resto, quota_consumo: tot > 0 ? (r.consumo_valore as number) / tot : 0 };
      });
    } else {
      const by = (TEMPI as readonly string[]).includes(f.raggruppa ?? "") ? (f.raggruppa as (typeof TEMPI)[number]) : "mese";
      const g = new Map<string, Record<string, Valore>>();
      const chiave = (d: Date) => {
        if (by === "giorno") return giornoRoma(d);
        if (by === "settimana") return settimana(d);
        if (by === "giorno_settimana") return String(dowRoma(d));
        return giornoRoma(d).slice(0, 7);
      };
      if (by === "giorno_settimana") for (let k = 0; k < 7; k++) g.set(String(k), { periodo: String(k), consumo: 0, consumo_valore: 0, acquisti: 0, acquisti_valore: 0, n_movimenti: 0 });
      const visibili = new Set(righeArticoli.map((r) => r.prodotto));
      const idVisibili = new Set(scelti.filter((x) => visibili.has(x.prodotto)).map((x) => x.id));
      for (const m of nelPeriodo) {
        if (!idVisibili.has(m.productId)) continue;
        const k = chiave(m.createdAt);
        const t = g.get(k) ?? { periodo: k, consumo: 0, consumo_valore: 0, acquisti: 0, acquisti_valore: 0, n_movimenti: 0 };
        const p = prezzo.get(m.productId) ?? 0;
        t.n_movimenti = (t.n_movimenti as number) + 1;
        if (m.tipo === "SCARICO") {
          t.consumo = (t.consumo as number) + m.quantita;
          t.consumo_valore = (t.consumo_valore as number) + m.quantita * p;
        } else if (m.tipo === "CARICO") {
          t.acquisti = (t.acquisti as number) + m.quantita;
          t.acquisti_valore = (t.acquisti_valore as number) + m.quantita * p;
        }
        g.set(k, t);
      }
      righe = [...g.values()].sort((x, y) => String(x.periodo).localeCompare(String(y.periodo), "it", { numeric: true }));
      for (const r of righe) {
        const k = String(r.periodo);
        if (by === "giorno_settimana") r.periodo = GIORNI[Number(k)];
        else if (by === "mese") r.periodo = `${MESI[Number(k.slice(5, 7)) - 1]} ${k.slice(0, 4)}`;
        else if (by === "settimana") r.periodo = `sett. dal ${k.slice(8, 10)}/${k.slice(5, 7)}/${k.slice(0, 4)}`;
        else r.periodo = `${k.slice(8, 10)}/${k.slice(5, 7)}/${k.slice(0, 4)}`;
      }
    }

    if (f.tipo !== "andamento" && f.ordina && chiavi.includes(f.ordina)) {
      const k = f.ordina;
      righe.sort((x, y) => {
        const a1 = x[k];
        const b1 = y[k];
        const c =
          typeof a1 === "number" && typeof b1 === "number"
            ? a1 - b1
            : String(a1 ?? "").localeCompare(String(b1 ?? ""), "it", { numeric: true });
        if (c !== 0) return f.decrescente ? -c : c;
        // a parità (es. consumi tutti a zero) prima chi vale di più in magazzino, poi per nome
        const v = (Number(y.valore_giacenza) || 0) - (Number(x.valore_giacenza) || 0);
        return v !== 0 ? v : String(x[chiavi[0]] ?? "").localeCompare(String(y[chiavi[0]] ?? ""), "it");
      });
    }
    if (f.limite && f.limite > 0) righe = righe.slice(0, f.limite);

    const colonne = chiavi.map((k) => {
      const m = catalogo[k];
      const label = k === "gruppo" ? (f.raggruppa === "fornitore" ? "Fornitore" : f.raggruppa === "tipologia" ? "Sottocategoria" : "Categoria") : m.label;
      return { key: k, label, formato: m.formato };
    });
    const somme = colonne.filter((c) => catalogo[c.key].somma);
    const totali: Record<string, Valore> | null =
      somme.length && righe.length > 1
        ? Object.fromEntries([
            [colonne[0].key, "TOTALE"],
            ...somme.map((c) => [c.key, righe.reduce((s, r) => s + (Number(r[c.key]) || 0), 0)]),
            ...(chiavi.includes("quota_consumo") ? [["quota_consumo", righe.reduce((s, r) => s + (Number(r.quota_consumo) || 0), 0)]] : []),
          ])
        : null;

    let nome = (f.nome || "Foglio").replace(/[\\/?*[\]:]/g, " ").slice(0, 28).trim() || "Foglio";
    while (nomiUsati.has(nome.toLowerCase())) nome = `${nome.slice(0, 25)} ${nomiUsati.size + 1}`;
    nomiUsati.add(nome.toLowerCase());
    fogli.push({ nome, colonne, righe: righe.map((r) => Object.fromEntries(chiavi.map((k) => [k, r[k] ?? null]))), totali });
  }
  return fogli;
}

// --- osservazioni (AI sui numeri calcolati) ----------------------------------------

const SYSTEM_OSSERVAZIONI = `Sei il controller di un cocktail bar con cucina. Ricevi un report già calcolato dal gestionale (tabelle con numeri veri). Scrivi da 4 a 7 osservazioni utili al titolare, in italiano semplice: cosa salta all'occhio, cosa conviene fare (riordinare, ridurre scorte ferme, controllare ammanchi, prodotti che crescono o calano).
REGOLE: usa SOLO numeri presenti nelle tabelle (puoi arrotondare o fare somme/percentuali semplici). Non inventare incassi, margini o dati che non ci sono. Ogni osservazione max 30 parole, senza formattazione markdown. Valori in euro sono a costo, IVA esclusa.`;

const SCHEMA_OSSERVAZIONI = {
  type: "object",
  additionalProperties: false,
  required: ["osservazioni"],
  properties: { osservazioni: { type: "array", items: { type: "string" } } },
} as const;

function tabellaTesto(f: FoglioCalcolato, max = 40): string {
  const v = (x: Valore, formato: Formato) =>
    x === null ? "-" : typeof x === "number" ? (formato === "percento" ? `${(x * 100).toFixed(1)}%` : String(Math.round(x * 100) / 100)) : x;
  const righe = f.righe.slice(0, max).map((r) => f.colonne.map((c) => v(r[c.key], c.formato)).join(" | "));
  return [
    `FOGLIO "${f.nome}" (${f.righe.length} righe${f.righe.length > max ? `, prime ${max}` : ""})`,
    f.colonne.map((c) => c.label).join(" | "),
    ...righe,
    ...(f.totali ? [f.colonne.map((c) => v(f.totali![c.key] ?? null, c.formato)).join(" | ")] : []),
  ].join("\n");
}

// --- Excel ------------------------------------------------------------------------

const C = {
  ink: "FF0A0A0A",
  brand: "FFDCFC5C",
  brandDark: "FFBCE82E",
  zebra: "FFF7F8F9",
  linea: "FFE5E7EB",
  muted: "FF6B7280",
  slate: "FF374151",
  tint: "FFF4FBFC",
  danger: "FFDC2626",
  ok: "FF16A34A",
};
const NUM_FMT: Record<Formato, string | undefined> = {
  testo: undefined,
  numero: "#,##0;[Red]-#,##0;\"–\"",
  euro: '#,##0.00 "€";[Red]-#,##0.00 "€";"–"',
  percento: "0.0%;-0.0%;\"–\"",
  data: "dd/mm/yyyy",
  giorni: "#,##0 \"gg\"",
  sino: undefined,
};

function valoreCella(v: Valore, formato: Formato): ExcelJS.CellValue {
  if (v === null) return null;
  if (formato === "data" && typeof v === "string") return new Date(`${v}T12:00:00Z`);
  if (typeof v === "number" && formato !== "percento") return Math.round(v * 1000) / 1000;
  return v;
}

async function creaExcel(piano: Piano, fogli: FoglioCalcolato[], osservazioni: string[], autore: string): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = `PIANO B · ${autore}`;
  wb.created = new Date();
  const font = (extra: Partial<ExcelJS.Font> = {}): Partial<ExcelJS.Font> => ({ name: "Calibri", size: 11, color: { argb: C.ink }, ...extra });
  const riempi = (argb: string): ExcelJS.Fill => ({ type: "pattern", pattern: "solid", fgColor: { argb } });

  // copertina
  const cop = wb.addWorksheet("Riepilogo", { views: [{ showGridLines: false }], properties: { tabColor: { argb: C.brandDark } } });
  cop.columns = [{ width: 3 }, { width: 34 }, { width: 70 }];
  cop.mergeCells("B2:C2");
  cop.getCell("B2").value = "PIANO B";
  cop.getCell("B2").font = font({ size: 11, bold: true, color: { argb: C.muted } });
  cop.mergeCells("B3:C3");
  cop.getCell("B3").value = piano.titolo;
  cop.getCell("B3").font = font({ size: 22, bold: true });
  cop.getRow(3).height = 34;
  cop.mergeCells("B4:C4");
  cop.getCell("B4").value = piano.sottotitolo;
  cop.getCell("B4").font = font({ size: 12, color: { argb: C.slate } });
  cop.getCell("B4").alignment = { wrapText: true, vertical: "top" };
  cop.getRow(4).height = 32;
  for (const c of ["B5", "C5"]) cop.getCell(c).fill = riempi(C.brand);
  cop.getRow(5).height = 5;

  const info: [string, string][] = [
    ["Periodo", piano.periodo.descrizione],
    ["Creato il", new Date().toLocaleString("it-IT", { timeZone: "Europe/Rome", dateStyle: "long", timeStyle: "short" })],
    ["Richiesto da", autore],
    [
      "Articoli considerati",
      [
        piano.filtro.categorie.length ? `categorie: ${piano.filtro.categorie.join(", ")}` : "",
        piano.filtro.tipologie.length ? `sottocategorie: ${piano.filtro.tipologie.join(", ")}` : "",
        piano.filtro.fornitori.length ? `fornitori: ${piano.filtro.fornitori.join(", ")}` : "",
        piano.filtro.parole.length ? `nome contiene: ${piano.filtro.parole.join(", ")}` : "",
        piano.filtro.escludi_parole.length ? `esclusi: ${piano.filtro.escludi_parole.join(", ")}` : "",
        piano.filtro.solo_sotto_scorta ? "solo sotto scorta" : "",
        piano.filtro.solo_con_movimenti ? "solo articoli movimentati nel periodo" : "",
      ]
        .filter(Boolean)
        .join(" · ") || "tutto il magazzino",
    ],
    ["Valori", "a costo d'acquisto, IVA esclusa; giacenze e valori di magazzino ad oggi"],
  ];
  let r = 7;
  for (const [k, v] of info) {
    cop.getCell(`B${r}`).value = k;
    cop.getCell(`B${r}`).font = font({ bold: true, color: { argb: C.muted } });
    cop.getCell(`C${r}`).value = v;
    cop.getCell(`C${r}`).font = font();
    cop.getCell(`C${r}`).alignment = { wrapText: true, vertical: "top" };
    r++;
  }
  if (piano.non_disponibile) {
    r++;
    cop.mergeCells(`B${r}:C${r}`);
    cop.getCell(`B${r}`).value = `ℹ️ ${piano.non_disponibile}`;
    cop.getCell(`B${r}`).font = font({ italic: true, color: { argb: C.slate } });
    cop.getCell(`B${r}`).alignment = { wrapText: true };
    cop.getRow(r).height = 32;
    r++;
  }
  r++;
  cop.mergeCells(`B${r}:C${r}`);
  cop.getCell(`B${r}`).value = "Cosa dicono i numeri";
  cop.getCell(`B${r}`).font = font({ size: 14, bold: true });
  r++;
  for (const o of osservazioni) {
    cop.mergeCells(`B${r}:C${r}`);
    const c = cop.getCell(`B${r}`);
    c.value = `•  ${o}`;
    c.font = font({ size: 11 });
    c.alignment = { wrapText: true, vertical: "top" };
    c.fill = riempi(C.tint);
    cop.getRow(r).height = Math.max(20, Math.ceil(o.length / 95) * 16 + 6);
    r++;
  }
  r++;
  cop.mergeCells(`B${r}:C${r}`);
  cop.getCell(`B${r}`).value = "Contenuto";
  cop.getCell(`B${r}`).font = font({ size: 14, bold: true });
  r++;
  for (const f of fogli) {
    cop.getCell(`B${r}`).value = { text: f.nome, hyperlink: `#'${f.nome}'!A1` };
    cop.getCell(`B${r}`).font = font({ color: { argb: "FF2563EB" }, underline: true });
    cop.getCell(`C${r}`).value = `${f.righe.length} righe`;
    cop.getCell(`C${r}`).font = font({ color: { argb: C.muted } });
    r++;
  }

  // un foglio per tabella
  for (const f of fogli) {
    const ws = wb.addWorksheet(f.nome, {
      views: [{ state: "frozen", ySplit: 4, xSplit: 1, showGridLines: false }],
      pageSetup: { orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 0, paperSize: 9 },
    });
    const n = f.colonne.length;
    const ultima = ws.getColumn(n).letter;
    ws.mergeCells(`A1:${ultima}1`);
    ws.getCell("A1").value = `${piano.titolo} — ${f.nome}`;
    ws.getCell("A1").font = font({ size: 16, bold: true });
    ws.getRow(1).height = 26;
    ws.mergeCells(`A2:${ultima}2`);
    ws.getCell("A2").value = `${piano.periodo.descrizione} · valori a costo, IVA esclusa · ${f.righe.length} righe`;
    ws.getCell("A2").font = font({ size: 10, color: { argb: C.muted } });

    const intest = ws.getRow(4);
    f.colonne.forEach((c, k) => {
      const cell = intest.getCell(k + 1);
      cell.value = c.label;
      cell.font = font({ bold: true, color: { argb: C.ink } });
      cell.fill = riempi(C.brand);
      cell.alignment = { vertical: "middle", horizontal: c.formato === "testo" ? "left" : "center", wrapText: true };
      cell.border = { bottom: { style: "medium", color: { argb: C.ink } } };
    });
    intest.height = 30;

    // numeri con decimali (kg, litri) → 2 decimali; pezzi interi → nessun decimale
    const formati = f.colonne.map((c) => {
      if (c.formato !== "numero") return NUM_FMT[c.formato];
      const decimali = [...f.righe, ...(f.totali ? [f.totali] : [])].some((r) => {
        const v = r[c.key];
        return typeof v === "number" && Math.abs(v - Math.round(v)) > 0.0005;
      });
      return decimali ? '#,##0.00;[Red]-#,##0.00;"–"' : NUM_FMT.numero;
    });

    f.righe.forEach((riga, i) => {
      const row = ws.getRow(5 + i);
      f.colonne.forEach((c, k) => {
        const cell = row.getCell(k + 1);
        cell.value = valoreCella(riga[c.key], c.formato);
        if (formati[k]) cell.numFmt = formati[k]!;
        cell.font = font(
          c.formato === "sino" && riga[c.key] === "Sì" ? { bold: true, color: { argb: C.danger } } : k === 0 ? { bold: true } : {},
        );
        cell.alignment = { vertical: "middle", horizontal: c.formato === "testo" ? "left" : c.formato === "sino" ? "center" : "right" };
        if (i % 2 === 1) cell.fill = riempi(C.zebra);
        cell.border = { bottom: { style: "hair", color: { argb: C.linea } } };
      });
      row.height = 18;
    });

    const fineDati = 4 + f.righe.length;
    if (f.totali) {
      const row = ws.getRow(fineDati + 1);
      f.colonne.forEach((c, k) => {
        const cell = row.getCell(k + 1);
        const v = f.totali![c.key];
        cell.value = v === undefined ? null : valoreCella(v, c.formato);
        if (formati[k]) cell.numFmt = formati[k]!;
        cell.font = font({ bold: true });
        cell.fill = riempi(C.tint);
        cell.alignment = { horizontal: c.formato === "testo" ? "left" : "right" };
        cell.border = { top: { style: "medium", color: { argb: C.ink } } };
      });
      row.height = 20;
    }
    if (f.righe.length > 0) ws.autoFilter = { from: { row: 4, column: 1 }, to: { row: fineDati, column: n } };

    // barre dentro le celle per le colonne di valore: si vede subito chi pesa di più
    const evidenzia = f.colonne.findIndex((c) => ["consumo_valore", "valore_giacenza", "acquisti_valore", "consumo"].includes(c.key));
    if (evidenzia >= 0 && f.righe.length > 1) {
      const col = ws.getColumn(evidenzia + 1).letter;
      ws.addConditionalFormatting({
        ref: `${col}5:${col}${fineDati}`,
        rules: [
          {
            type: "dataBar",
            priority: 1,
            minLength: 0,
            maxLength: 100,
            gradient: false,
            showValue: true,
            color: { argb: C.brandDark },
            cfvo: [{ type: "min" }, { type: "max" }],
          } as unknown as ExcelJS.ConditionalFormattingRule,
        ],
      });
    }
    const copertura = f.colonne.findIndex((c) => c.key === "giorni_copertura");
    if (copertura >= 0 && f.righe.length > 0) {
      const col = ws.getColumn(copertura + 1).letter;
      ws.addConditionalFormatting({
        ref: `${col}5:${col}${fineDati}`,
        rules: [
          {
            type: "cellIs",
            operator: "lessThan",
            formulae: ["7"],
            priority: 2,
            style: { font: { bold: true, color: { argb: C.danger } } },
          },
        ],
      });
    }

    // larghezze colonne in base al contenuto
    f.colonne.forEach((c, k) => {
      const lungh = Math.max(
        c.label.length * (c.formato === "testo" ? 1 : 0.8),
        ...f.righe.slice(0, 300).map((r) => {
          const v = r[c.key];
          if (v === null) return 2;
          if (typeof v === "number") return c.formato === "euro" ? 12 : c.formato === "percento" ? 8 : 9;
          return String(v).length;
        }),
      );
      ws.getColumn(k + 1).width = Math.min(k === 0 ? 48 : 36, Math.max(c.formato === "testo" ? 12 : 11, Math.ceil(lungh) + 3));
    });
    ws.headerFooter.oddFooter = `&L${piano.titolo}&RPagina &P di &N`;
  }

  return Buffer.from(await wb.xlsx.writeBuffer());
}

// --- punto d'ingresso ----------------------------------------------------------------

export type Richiesta = { domanda: string; precedenti: { domanda: string; piano?: Piano }[] };
export type EsitoAssistente = {
  titolo: string;
  sottotitolo: string;
  periodo: string;
  osservazioni: string[];
  avviso: string | null;
  fogli: FoglioCalcolato[];
  piano: Piano;
  excel: string; // base64
  nomeFile: string;
};

export async function rispondiAssistente(r: Richiesta, autore: string): Promise<EsitoAssistente> {
  const { articoli, movimenti } = await caricaDati();

  const storia = r.precedenti
    .slice(-3)
    .map((p, i) => `RICHIESTA PRECEDENTE ${i + 1}: ${p.domanda}${p.piano ? `\nPIANO USATO: ${JSON.stringify(p.piano)}` : ""}`)
    .join("\n\n");
  const out = await generaJSON({
    uso: "scan",
    system: SYSTEM_PIANO,
    contestoStabile: contesto(articoli, movimenti),
    parti: [{ tipo: "testo", testo: `${storia ? `${storia}\n\n` : ""}NUOVA RICHIESTA: ${r.domanda}` }],
    schema: SCHEMA_PIANO as unknown as Record<string, unknown>,
    nomeSchema: "piano_report",
    maxTokens: 6000,
    sforzo: "medium",
  });
  if (out.esito !== "ok") throw new Error(out.esito === "rifiutato" ? "richiesta rifiutata" : "risposta incompleta");
  const piano = JSON.parse(out.testo) as Piano;
  if (!piano.fogli?.length) throw new Error("piano vuoto");

  const calcolati = calcola(piano, articoli, movimenti);
  const vuoto = calcolati.every((f) => f.righe.length === 0);
  // un foglio vuoto (es. andamento senza movimenti) non serve se gli altri hanno dati
  const fogli = vuoto ? calcolati : calcolati.filter((f) => f.righe.length > 0);

  let osservazioni: string[] = [];
  if (!vuoto) {
    try {
      const oss = await generaJSON({
        uso: "scan",
        system: SYSTEM_OSSERVAZIONI,
        parti: [
          {
            tipo: "testo",
            testo: `RICHIESTA: ${r.domanda}\nREPORT: ${piano.titolo} — ${piano.periodo.descrizione}\n\n${fogli.map((f) => tabellaTesto(f)).join("\n\n")}`,
          },
        ],
        schema: SCHEMA_OSSERVAZIONI as unknown as Record<string, unknown>,
        nomeSchema: "osservazioni",
        maxTokens: 3000,
        sforzo: "low",
      });
      if (oss.esito === "ok") osservazioni = ((JSON.parse(oss.testo) as { osservazioni?: string[] }).osservazioni ?? []).slice(0, 8);
    } catch (e) {
      console.error("assistente statistiche: osservazioni", e);
    }
  }

  const avviso = vuoto
    ? "Nessun articolo o movimento corrisponde alla richiesta: prova a dirlo in un altro modo o ad allargare il periodo."
    : piano.non_disponibile;
  const excel = await creaExcel(piano, fogli, osservazioni, autore);
  const slug = normalizzaTermine(piano.titolo).replace(/\s+/g, "-").slice(0, 50) || "statistiche";
  return {
    titolo: piano.titolo,
    sottotitolo: piano.sottotitolo,
    periodo: piano.periodo.descrizione,
    osservazioni,
    avviso,
    fogli,
    piano,
    excel: excel.toString("base64"),
    nomeFile: `PIANO-B_${slug}_${giornoRoma(new Date())}.xlsx`,
  };
}
