// Ricerca per somiglianza tra la descrizione di un fornitore e gli articoli del
// magazzino. Serve a trovare i CANDIDATI (pochi, ma con dentro quello giusto)
// che poi l'AI sceglie, oppure — senza AI — a proporre l'abbinamento migliore.
//
// Pensata per i nomi reali delle bolle:
//  - abbreviazioni         "KULMB. PILS"            → "Kulmbacher Pils"
//  - parole attaccate      "PLATINECHAMPAGNE"       → "Platine Champagne"
//  - iniziali              "D.DAGUENEAU"            → "Didier Dagueneau"
//  - refusi / accenti      "Damne", "Noellat"       → "Damné", "Noëllat"
//  - formati               "L0,75", "CL.33", "75CL", "MAGNUM", "BT DA 0,75 LT"
//  - annate                "'23", "23", "2023"
// Le parole rare (marche, produttori, nomi di cuvée) pesano più di quelle comuni
// ("vino", "rosso", "gin", "cl"), con un peso calcolato sul catalogo stesso.

import { normalizzaTermine } from "@/lib/consumi";

// Parole che non distinguono un articolo da un altro.
const VUOTE = new Set([
  "di", "da", "del", "della", "dei", "delle", "dello", "de", "des", "du", "la", "le",
  "il", "lo", "gli", "i", "l", "e", "ed", "et", "and", "the", "a", "al", "in", "con",
  "per", "x", "n", "nr", "pz", "pezzi", "bt", "btg", "bott", "bottiglia", "bottiglie",
  "ct", "cf", "crt", "cartone", "conf", "confezione", "kg", "gr", "g", "cl", "ml", "l",
  "lt", "lit", "litri", "litro", "vol", "alc", "by", "doc", "docg", "igt", "igp", "dop",
  "aoc", "s", "srl", "spa", "pack", "box", "astuccio", "ast", "new", "senza",
]);

export type Formato = { ml: number | null; pezzi: number | null };

/** Legge capacità (in ml) e pezzi per confezione dal testo grezzo. */
export function leggiFormato(testo: string): Formato {
  const t = testo.toLowerCase().replace(/(\d),(\d)/g, "$1.$2");
  let ml: number | null = null;
  // "0.75 l", "l 0.75", "lt.1", "75 cl", "cl.70", "cl 33", "500 ml", "1,5lt"
  const re =
    /(?:(\d+(?:\.\d+)?)\s*(cl|ml|lt|litri|litro|l)\b)|(?:\b(cl|ml|lt|l)\s*\.?\s*(\d+(?:\.\d+)?))/g;
  for (const m of t.matchAll(re)) {
    const n = Number(m[1] ?? m[4]);
    const u = (m[2] ?? m[3]) as string;
    if (!Number.isFinite(n) || n <= 0) continue;
    const v = u === "ml" ? n : u === "cl" ? n * 10 : n * 1000;
    if (v >= 20 && v <= 30000) {
      ml = Math.round(v);
      break;
    }
  }
  if (ml === null && /\bmagnum\b|\bmg\b/.test(t)) ml = 1500;
  if (ml === null && /\bjeroboam\b/.test(t)) ml = 3000;
  // "x24", "24x", "6x75", "conf. 6", "cartone da 6", "(6 pz)"
  let pezzi: number | null = null;
  const p =
    t.match(/\bx\s*(\d{1,3})\b(?!\s*(?:cl|ml|l|lt|gr|g|kg)\b)/) ??
    t.match(/\b(\d{1,3})\s*x\s*\d/) ??
    t.match(/\b(?:conf|cf|ct|crt|cartone|box)\.?\s*(?:da\s*)?(\d{1,3})\b/) ??
    t.match(/\(?(\d{1,3})\s*(?:pz|pezzi|bt|bottiglie)\b\)?/);
  if (p) {
    const n = Number(p[1]);
    if (n >= 2 && n <= 200) pezzi = n;
  }
  return { ml, pezzi };
}

/** Parole utili per il confronto (minuscole, senza accenti, numeri separati). */
export function parole(testo: string): string[] {
  return normalizzaTermine(
    testo
      // annata abbreviata: '23 / ’21 → 2023 / 2021
      .replace(/[’'`](\d{2})\b/g, (_, a) => ` 20${a}`)
      // iniziali attaccate: "D.DAGUENEAU" → "D DAGUENEAU"
      .replace(/\b([A-Za-z])\.(?=[A-Za-z]{3,})/g, "$1 "),
  )
    .replace(/(\d)([a-z])/g, "$1 $2")
    .replace(/([a-z])(\d)/g, "$1 $2")
    .split(" ")
    .filter((w) => w && !VUOTE.has(w) && !/^\d{1,3}$/.test(w)); // i numeri piccoli sono formati, gestiti a parte
}

/** Distanza di Levenshtein con uscita anticipata oltre `max`. */
function distanza(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i];
    let minRow = i;
    for (let j = 1; j <= b.length; j++) {
      const costo = a[i - 1] === b[j - 1] ? 0 : 1;
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + costo);
      if (cur[j] < minRow) minRow = cur[j];
    }
    if (minRow > max) return max + 1;
    prev = cur;
  }
  return prev[b.length];
}

/** Somiglianza tra due parole (0..1). */
function simParola(q: string, w: string): number {
  if (q === w) return 1;
  const corta = q.length <= w.length ? q : w;
  const lunga = q.length <= w.length ? w : q;
  // anni: devono coincidere esattamente
  if (/^\d+$/.test(q) || /^\d+$/.test(w)) return 0;
  // abbreviazione: "kulmb" → "kulmbacher", "chard" → "chardonnay"
  if (corta.length >= 3 && lunga.startsWith(corta)) return corta.length >= 5 ? 0.93 : 0.85;
  // iniziale: "d" → "didier" (peso basso)
  if (corta.length === 1) return lunga.startsWith(corta) ? 0.4 : 0;
  // parole attaccate: "platinechampagne" contiene "platine"
  if (corta.length >= 4 && lunga.length >= corta.length + 3 && lunga.includes(corta)) return 0.82;
  // refusi
  const max = lunga.length <= 4 ? 1 : lunga.length <= 8 ? 2 : 3;
  const d = distanza(q, w, max);
  if (d > max) return 0;
  const r = 1 - d / lunga.length;
  return r >= 0.7 ? r : 0;
}

export type ArticoloIndice = {
  id: string;
  prodotto: string;
  fornitoreKey: string;
  parole: string[];
  formato: Formato;
  compatto: string; // tutte le lettere/cifre attaccate, per i trigrammi
};

export type IndiceSomiglianza = {
  articoli: ArticoloIndice[];
  idf: Map<string, number>;
  vocabolario: string[];
};

function compatta(s: string) {
  return normalizzaTermine(s).replace(/\s+/g, "");
}

export function costruisciIndice(
  prodotti: { id: string; prodotto: string; fornitore?: string | null }[],
): IndiceSomiglianza {
  const df = new Map<string, number>();
  const articoli = prodotti.map((p) => {
    const ws = [...new Set(parole(p.prodotto))];
    for (const w of ws) df.set(w, (df.get(w) ?? 0) + 1);
    return {
      id: p.id,
      prodotto: p.prodotto,
      fornitoreKey: normalizzaTermine(p.fornitore ?? ""),
      parole: ws,
      formato: leggiFormato(p.prodotto),
      compatto: compatta(p.prodotto),
    };
  });
  const N = Math.max(1, articoli.length);
  const idf = new Map<string, number>();
  for (const [w, n] of df) idf.set(w, Math.log(1 + N / n));
  return { articoli, idf, vocabolario: [...df.keys()] };
}

function trigrammi(s: string): Set<string> {
  const out = new Set<string>();
  const t = `  ${s} `;
  for (let i = 0; i + 3 <= t.length; i++) out.add(t.slice(i, i + 3));
  return out;
}

function jaccard(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let inter = 0;
  for (const x of a) if (b.has(x)) inter++;
  return inter / (a.size + b.size - inter);
}

export type Candidato = { id: string; score: number };

/**
 * I migliori `max` articoli per una descrizione. `fornitore` (se noto) dà un
 * piccolo vantaggio agli articoli dello stesso fornitore.
 */
export function cercaSimili(
  indice: IndiceSomiglianza,
  descrizione: string,
  opzioni: { fornitore?: string | null; max?: number; minimo?: number } = {},
): Candidato[] {
  const max = opzioni.max ?? 10;
  const minimo = opzioni.minimo ?? 0.18;
  const q = [...new Set(parole(descrizione))];
  if (q.length === 0) return [];
  const formatoQ = leggiFormato(descrizione);
  const fornKey = normalizzaTermine(opzioni.fornitore ?? "");
  const idfMedio = Math.log(1 + indice.articoli.length / 2);
  const pesoQ = (w: string) => indice.idf.get(w) ?? idfMedio * 1.2; // parola mai vista: probabilmente un nome proprio

  // Somiglianza di ogni parola cercata con tutto il vocabolario (una volta sola).
  const simili = q.map((w) => {
    const m = new Map<string, number>();
    for (const v of indice.vocabolario) {
      const s = simParola(w, v);
      if (s > 0) m.set(v, s);
    }
    return m;
  });
  const pesoTotQ = q.reduce((s, w) => s + pesoQ(w), 0);
  const triQ = trigrammi(compatta(descrizione));

  const out: Candidato[] = [];
  for (const a of indice.articoli) {
    if (a.parole.length === 0) continue;
    // quanto della descrizione si ritrova nell'articolo
    let copertoQ = 0;
    const usate = new Map<string, number>(); // parola articolo → miglior somiglianza
    for (let i = 0; i < q.length; i++) {
      let best = 0;
      let bestW = "";
      for (const w of a.parole) {
        const s = simili[i].get(w) ?? 0;
        if (s > best) {
          best = s;
          bestW = w;
        }
      }
      if (best > 0) {
        copertoQ += best * pesoQ(q[i]);
        usate.set(bestW, Math.max(usate.get(bestW) ?? 0, best));
      }
    }
    if (copertoQ === 0) {
      // nessuna parola in comune: può ancora valere per le parole attaccate
      const tj = jaccard(triQ, trigrammi(a.compatto));
      if (tj < 0.35) continue;
    }
    // quanto dell'articolo si ritrova nella descrizione
    let pesoTotA = 0;
    let copertoA = 0;
    for (const w of a.parole) {
      const p = indice.idf.get(w) ?? idfMedio;
      pesoTotA += p;
      copertoA += (usate.get(w) ?? 0) * p;
    }
    const rq = pesoTotQ > 0 ? copertoQ / pesoTotQ : 0;
    const ra = pesoTotA > 0 ? copertoA / pesoTotA : 0;
    // l'articolo a magazzino ha spesso un nome più corto: conta di più che le
    // sue parole siano tutte presenti (ra) che il contrario (rq).
    const f = rq + ra > 0 ? (1.6 * rq * ra) / (0.6 * rq + ra) : 0;
    const tri = jaccard(triQ, trigrammi(a.compatto));
    let score = 0.8 * f + 0.2 * tri;

    // formato: capacità diversa = quasi certamente un altro articolo
    if (formatoQ.ml && a.formato.ml) {
      if (Math.abs(formatoQ.ml - a.formato.ml) <= formatoQ.ml * 0.04) score += 0.06;
      else score *= 0.55;
    }
    if (fornKey && a.fornitoreKey && fornKey === a.fornitoreKey) score += 0.07;
    if (score >= minimo) out.push({ id: a.id, score: Math.min(1, score) });
  }
  return out.sort((x, y) => y.score - x.score).slice(0, max);
}
