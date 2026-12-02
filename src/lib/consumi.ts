// Helper per la sottrazione consumi da messaggio (es. WhatsApp dei dipendenti).

/** Normalizza un soprannome per il confronto/alias: minuscolo, accenti via, spazi singoli. */
export function normalizzaTermine(s: string): string {
  return s
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "") // toglie accenti
    .replace(/[^\p{L}\p{N}\s]/gu, " ") // punteggiatura -> spazio
    .replace(/\s+/g, " ")
    .trim();
}

export type RigaMessaggio = { qta: number; termine: string; raw: string };

// --- Parole d'imballo ---------------------------------------------------------
// I ragazzi scrivono "3 bt aperol", "2 buste di avocado", "1 ct prosecco",
// "latta di ceci": la parola d'imballo non fa parte del nome del prodotto e
// impedisce di trovarlo. Si toglie per cercare (il termine originale resta).

const IMBALLI_SINGOLI = [
  "bt", "btg", "bott", "bottiglia", "bottiglie", "busta", "buste", "bustina", "bustine", "pz", "pezzo",
  "pezzi", "lattina", "lattine", "latta", "secchiello", "secchio", "brik", "brick", "vaschetta",
  "vaschette", "barattolo", "barattoli", "vasetto", "vasetti", "sacco", "sacchetto", "sacchetti",
  "rotolo", "rotoli", "kg", "gr", "lt", "fusto", "fusti", "tanica",
];
// imballi che contengono PIÙ pezzi: la quantità scritta non è quella da scaricare
const IMBALLI_MULTIPLI = [
  "ct", "cartone", "cartoni", "conf", "confezione", "confezioni", "pacc", "pacco", "pacchi", "cassa",
  "casse", "cassetta", "cassette", "fardello", "fardelli", "scatola", "scatole", "box",
];
const RE_IMBALLO = new RegExp(
  `^(?:(${[...IMBALLI_SINGOLI, ...IMBALLI_MULTIPLI].join("|")})\\b\\.?\\s*(?:(?:di|da|de|ti)\\s+)?)`,
  "i",
);

/**
 * Toglie la parola d'imballo iniziale: "bt Beaufort extra brut" → "Beaufort extra brut".
 * `multiplo` = l'imballo contiene più pezzi (cartone, confezione…).
 */
export function pulisciTermine(termine: string): { pulito: string; imballo: string | null; multiplo: boolean } {
  const t = termine.trim();
  const m = t.match(RE_IMBALLO);
  if (!m) return { pulito: t, imballo: null, multiplo: false };
  const resto = t.slice(m[0].length).trim();
  // "latte intero" non è "latta"; se togliendo non resta niente il termine è il prodotto stesso
  if (!resto) return { pulito: t, imballo: null, multiplo: false };
  const imballo = m[1].toLowerCase();
  return { pulito: resto, imballo, multiplo: IMBALLI_MULTIPLI.includes(imballo) };
}

/** Radice di una parola per ignorare singolare/plurale: "cedrate"/"cedrata" → "cedrat". */
export function radice(w: string): string {
  return w.length >= 4 && /[aeiou]$/.test(w) ? w.slice(0, -1) : w;
}

/** Chiave di confronto di un soprannome: normalizzato, senza imballo, senza plurali. */
export function chiaveTermine(termine: string): string {
  return normalizzaTermine(pulisciTermine(termine).pulito).split(" ").filter(Boolean).map(radice).join(" ");
}

// --- Abbinamento locale deterministico (senza AI) ---------------------------
// Serve a riconoscere i termini "chiari" senza chiamare l'API: solo quando il
// prodotto è certo (nome esatto o unico candidato) si abbina qui; tutto ciò che
// resta ambiguo viene lasciato all'AI. Così si risparmiano chiamate.

export type ProdottoIndicizzato = { id: string; norm: string; words: string[] };

/** Pre-normalizza i nomi prodotto una volta sola per il confronto veloce. */
export function preparaIndice(
  prodotti: { id: string; prodotto: string }[],
): ProdottoIndicizzato[] {
  return prodotti.map((p) => {
    const norm = normalizzaTermine(p.prodotto);
    return { id: p.id, norm, words: norm.split(" ").filter(Boolean) };
  });
}

/** true se il token `t` combacia con la parola `w` (esatto o prefisso ≥3 char). */
function tokenMatch(t: string, w: string): boolean {
  if (t === w) return true;
  // singolare/plurale: "cedrate" = "cedrata", "crodini" = "crodino"
  if (t.length >= 4 && radice(t) === radice(w)) return true;
  // abbreviazione del termine ("san" → "sanpellegrino"); NON il contrario:
  // "ginger" non deve combaciare con la parola "gin"
  if (t.length >= 3 && w.startsWith(t)) return true;
  return false;
}

/**
 * Prova ad abbinare un termine a un prodotto SENZA AI.
 * Ritorna il match solo se è certo:
 *  - nome prodotto uguale al termine (score 1), oppure
 *  - un unico prodotto contiene tutti i token del termine (score 0.9), oppure
 *  - un unico prodotto inizia col termine (score 0.9).
 * Se ci sono zero o più candidati (ambiguo) ritorna null → deciderà l'AI.
 */
export function abbinaLocale(
  termine: string,
  indice: ProdottoIndicizzato[],
): { productId: string; score: number } | null {
  const norm = normalizzaTermine(termine);
  if (!norm) return null;
  const tks = norm.split(" ").filter(Boolean);
  if (tks.length === 0) return null;

  // 1) match esatto sul nome normalizzato
  // (due articoli con lo stesso nome = ambiguo: decide l'utente, non a caso)
  const chiave = tks.map(radice).join(" ");
  const esatti = indice.filter((p) => p.norm === norm || p.words.map(radice).join(" ") === chiave);
  if (esatti.length === 1) return { productId: esatti[0].id, score: 1 };
  if (esatti.length > 1) return null;

  // 2) tutti i token del termine presenti nel nome, con candidato UNICO
  const contiene = indice.filter((p) =>
    tks.every((t) => p.words.some((w) => tokenMatch(t, w))),
  );
  if (contiene.length === 1) return { productId: contiene[0].id, score: 0.9 };

  // 3) il nome prodotto inizia col termine, con candidato UNICO
  const prefix = indice.filter((p) => p.norm.startsWith(norm));
  if (prefix.length === 1) return { productId: prefix[0].id, score: 0.9 };

  return null;
}

/**
 * Parsa un messaggio (incollato o scritto in chat) in righe { quantità, soprannome }.
 * Riconosce "12 san pell", "3 mango mara", "16x panna", "san pell 12", "coca x2",
 * "2,5 vino", elenchi puntati ("- 3 aperol") e più prodotti sulla stessa riga
 * separati da virgola o punto e virgola ("12 coca, 3 sprite").
 * Scarta le righe senza una quantità (nomi mittente, orari, saluti).
 */
export function parseMessaggio(testo: string): {
  righe: RigaMessaggio[];
  ignorate: string[];
} {
  const righe: RigaMessaggio[] = [];
  const ignorate: string[] = [];

  const QTA = String.raw`(\d{1,4}(?:[.,]\d{1,2})?)`;
  const NOME = String.raw`(\p{L}[\p{L}\p{N}\s.'/-]*?)`;
  const qtaPrima = new RegExp(String.raw`^${QTA}(?:[x×*]\s*|\s+[x×*]\s+|\s+)${NOME}\s*$`, "u");
  const qtaDopo = new RegExp(String.raw`^${NOME}\s+[x×*]?\s*${QTA}\s*$`, "u");

  for (const rawLine of testo.split(/\r?\n/)) {
    // via l'intestazione di export chat "[12:30, 3/11/2026] Marco:" e i pallini d'elenco
    const line = rawLine
      .replace(/^\s*\[[^\]]{3,40}\]\s*[^:\d]{1,30}:\s*/u, "")
      .replace(/^\s*[-•*·–—>]+\s*/u, "")
      .trim();
    if (!line) continue;
    // più voci sulla stessa riga: ";" oppure "," seguita da spazio (la virgola decimale no)
    for (const parte of line.split(/\s*;\s*|\s*,\s+/)) {
      const p = parte.trim();
      if (!p) continue;
      const m = p.match(qtaPrima) ?? p.match(qtaDopo);
      if (!m) {
        ignorate.push(p);
        continue;
      }
      // qtaPrima ha (qta, nome), qtaDopo ha (nome, qta)
      const primaIlNumero = /^\d/.test(p);
      const qta = Number((primaIlNumero ? m[1] : m[2]).replace(",", "."));
      const termine = (primaIlNumero ? m[2] : m[1]).trim();
      if (!qta || qta <= 0 || !termine) {
        ignorate.push(p);
        continue;
      }
      righe.push({ qta, termine, raw: p });
    }
  }

  return { righe, ignorate };
}

// --- Ricerca tollerante ai refusi (per il selettore manuale) -----------------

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

/**
 * Cerca prodotti per `query`: prima per parole contenute (ordine libero),
 * poi, se non trova nulla, con tolleranza ai refusi ("cocha" → "Coca Cola").
 * Serve solo a PROPORRE candidati: l'abbinamento resta una scelta dell'utente.
 */
export function cercaProdotti<T extends { prodotto: string }>(
  prodotti: T[],
  query: string,
  limite = 50,
): T[] {
  const norm = normalizzaTermine(query);
  if (!norm) return prodotti.slice(0, limite);
  const tks = norm.split(" ").filter(Boolean);

  const esatti = prodotti.filter((p) => {
    const n = normalizzaTermine(p.prodotto);
    return tks.every((t) => n.includes(t));
  });
  if (esatti.length > 0) {
    // prima i prodotti in cui il termine inizia una parola ("cola" → Coca Cola
    // prima di "Agricola"), poi gli altri
    const inizio = (p: T) => {
      const w = normalizzaTermine(p.prodotto).split(" ");
      return tks.every((t) => w.some((x) => x.startsWith(t))) ? 0 : 1;
    };
    return [...esatti].sort((a, b) => inizio(a) - inizio(b)).slice(0, limite);
  }

  // Fuzzy. Una "unità" del prodotto è una parola o l'unione di 2-3 parole
  // consecutive (così "cocacola" ≈ "coca cola", "san pelegrino" ≈ "sanpellegrino").
  const punteggiati: { p: T; score: number }[] = [];
  const congiunto = tks.join("");
  for (const p of prodotti) {
    const words = normalizzaTermine(p.prodotto).split(" ").filter(Boolean);
    const unita = [...words];
    for (let n = 2; n <= 3; n++)
      for (let k = 0; k + n <= words.length; k++)
        unita.push(words.slice(k, k + n).join(""));

    // Costo di un token contro un'unità: parola intera = d, prefisso = d + 0.5
    const costo = (t: string, max: number) => {
      let best = max + 1;
      for (const u of unita) {
        const pieno = distanza(t, u, max);
        const pref =
          u.length > t.length ? distanza(t, u.slice(0, t.length), max) + 0.5 : max + 1;
        const d = Math.min(pieno, pref);
        if (d < best) best = d;
        if (best === 0) break;
      }
      return best;
    };

    // A) ogni token somiglia a una parte del nome
    let a = 0;
    for (const t of tks) {
      const max = t.length <= 4 ? 1 : 2;
      const c = costo(t, max);
      if (c > max) {
        a = Infinity;
        break;
      }
      a += c;
    }
    // B) tutta la query unita somiglia a una parte del nome
    const maxB = congiunto.length <= 4 ? 1 : 2;
    const b = tks.length > 1 ? costo(congiunto, maxB) : Infinity;

    const score = Math.min(a, b > maxB ? Infinity : b);
    if (Number.isFinite(score)) punteggiati.push({ p, score });
  }
  punteggiati.sort((a, b) => a.score - b.score);
  return punteggiati.slice(0, limite).map((x) => x.p);
}
