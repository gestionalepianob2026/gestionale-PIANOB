// Abbinamento delle righe di una bolla/fattura agli articoli del magazzino.
//
// I fornitori chiamano gli articoli a modo loro ("N.MAILLART PLATINECHAMPAGNE
// 1ER CRU L0,75" = "Maillart Platine"), quindi un confronto di parole non basta.
// Ordine dei tentativi, dal più sicuro:
//  1. MEMORIA: abbinamenti confermati su bolle precedenti, per codice articolo
//     del fornitore o per descrizione stampata (con il fattore cartone→pezzi).
//  2. Nome identico a un articolo del magazzino.
//  3. Ricerca per somiglianza → i migliori candidati → l'AI sceglie quello
//     giusto ragionando su marca, prodotto, formato, annata e prezzo, e dice
//     quanti pezzi di magazzino ci sono in un'unità del documento.
//  4. Senza AI: il candidato migliore, solo se nettamente il migliore.
// Tutto ciò che non è certo resta "da confermare" per l'utente.

import { articoloUnificato, trovaUnificato } from "@/lib/unificati";
import type { PrismaClient } from "@prisma/client";
import { aiConfigurata, aiErrorMessage, generaJSON } from "@/lib/ai";
import { normalizzaTermine } from "@/lib/consumi";
import { chiaveFornitore } from "@/lib/fornitori";
import { costruisciIndice, cercaSimili, leggiFormato } from "@/lib/somiglianza";
import type { DocumentoEstratto, RigaEstratta } from "@/lib/bolla";

export type FonteAbbinamento = "memoria" | "nome" | "ai" | "simile" | "nessuno";

export type CandidatoRiga = {
  id: string;
  prodotto: string;
  quantita: number;
  fornitore: string | null;
  prezzoUnit: number;
};

export type RigaAbbinata = {
  // dati letti dal documento
  prodotto: string; // nome da usare se diventa un articolo nuovo
  testoOriginale: string;
  codice: string | null;
  categoria: string;
  tipologia: string | null;
  um: string | null;
  quantita: number;
  prezzoUnit: number;
  ivaRate: number;
  fornitore: string | null;
  pezziPerConfezione: number | null;
  dubbia: boolean;
  nota: string | null;
  // abbinamento
  match: (CandidatoRiga & { certo: boolean }) | null;
  fonte: FonteAbbinamento;
  confidenza: number; // 0..1
  motivo: string | null;
  fattore: number; // pezzi di magazzino per 1 unità del documento
  candidati: CandidatoRiga[];
};

/** Chiavi con cui una riga viene ricordata (codice e/o descrizione stampata). */
export function chiaviMemoria(riga: { codice?: string | null; testoOriginale?: string | null; prodotto?: string | null }): string[] {
  const out: string[] = [];
  const cod = normalizzaTermine(riga.codice ?? "").replace(/\s+/g, "");
  if (cod.length >= 3 && /\d/.test(cod)) out.push(`cod:${cod}`);
  const desc = normalizzaTermine(riga.testoOriginale || riga.prodotto || "");
  if (desc.length >= 3) out.push(`desc:${desc.slice(0, 180)}`);
  return out;
}

// --- Giudice AI --------------------------------------------------------------

const SYSTEM_ABBINA = `Sei il responsabile del magazzino di un bar/ristorante italiano (cocktail bar con cucina, carta vini importante). Ricevi le righe di una bolla/fattura di un fornitore e, per ogni riga, alcuni ARTICOLI DEL MAGAZZINO candidati. Devi dire a quale articolo corrisponde ogni riga, oppure null se nessun candidato è lo stesso prodotto.

I fornitori scrivono i nomi in modo molto diverso dal magazzino. Riconosci:
- abbreviazioni e troncamenti: "KULMB." = Kulmbacher, "CHARD." = Chardonnay, "B.D.B." = Blanc de Blancs, "B.D.N." = Blanc de Noirs, "V.V." = Vieilles Vignes, "TOV." = tovaglioli, "MOZZ." = mozzarella, "S.PELL." = San Pellegrino;
- iniziali del produttore: "D.DAGUENEAU" = Didier Dagueneau, "J.SELOSSE" = Jacques Selosse, "N.MAILLART" = Nicolas Maillart;
- parole attaccate: "PLATINECHAMPAGNE" = Platine + Champagne; produttore prima o dopo il nome del vino;
- formati: "L0,75" = "0,75 L" = "75 CL" = "CL.75" = "BT 750ML" (bottiglia standard); "MAGNUM"/"MG" = 1,5 L; "VAP" = vetro a perdere; "PET" = plastica;
- annate abbreviate: "23" o "'23" = 2023; parole commerciali inutili: codici interni, lotti, "NEW PACK", "SENZA BOX", "ASTUCCIO", gradazione alcolica.

- marchi commerciali e nomi di fantasia: "ESTATHE" = Estathè (Ferrero) = tè freddo; "VINTAGE POT." = patatine (potato chips); "LOLLO" = lattuga lollo; "CILIEGINO" = pomodorino; "RAPE ROSSE" = barbabietole.

REGOLE PER SCEGLIERE
1. Stesso articolo = stessa marca/produttore + stesso prodotto/cuvée + stessa variante + stesso formato.
2. Varianti diverse sono articoli DIVERSI: Zero/normale, rosso/bianco/rosato, gusti diversi, Brut/Extra Brut/Nature, riserve, età diverse (12 anni ≠ 7 anni), capacità diverse (33 cl ≠ 50 cl ≠ 75 cl; 0,75 ≠ magnum), senza lattosio/normale, 0% grassi/intero. Se esiste solo la variante o il formato sbagliato rispondi null: meglio creare un articolo nuovo che caricare quello sbagliato.
3. Fresco e lavorato sono articoli DIVERSI: un prodotto fresco (funghi, patate, verdure crude, carne cruda) NON è la sua versione "al vapore", "cotta", "grigliata", "surgelata", "sott'olio", "a cubetti", "purè", e viceversa.
4. Vini con annata diversa: se nel magazzino lo stesso vino c'è solo con un'altra annata (o senza annata), sceglilo con confidenza al massimo 0.8 e scrivilo nel motivo. Se c'è anche l'annata giusta, scegli quella.
5. Il nome del magazzino è spesso più corto ("Maillart Platine", "Acqua San Pellegrino") o senza formato: va bene, purché non ci sia un candidato più preciso. Il magazzino può avere un articolo GENERICO che copre tutta una famiglia di prodotti di quel fornitore (es. "Patatine" per tutte le buste di patatine, "Continisio Pomodorini" per i pomodorini di ogni varietà): se non c'è un articolo più specifico, scegli quello generico con confidenza 0.7-0.85 e scrivi "articolo generico" nel motivo.
6. Nel magazzino ci sono DOPPIONI (lo stesso prodotto scritto in due modi). Se più candidati sono lo stesso prodotto scegli, nell'ordine: quello che riporta lo stesso formato della riga (es. "cl. 33" per una riga 33 cl); quello con lo stesso fornitore della bolla; quello col prezzo più vicino; quello con giacenza maggiore. Segnalalo nel motivo ("doppione in magazzino").
7. Usa il PREZZO come indizio: lo stesso articolo ha di solito un prezzo simile all'ultimo acquisto; un prezzo molto diverso indica un altro formato o un collo invece del pezzo.
8. Se nessun candidato è lo stesso prodotto: scelta null (con confidenza alta se sei sicuro che non c'è). Non scegliere mai un candidato che nel motivo descrivi come "non presente", "prodotto diverso" o "variante diversa": in quel caso la scelta è null.

FATTORE (quanti pezzi dell'articolo di magazzino ci sono in 1 unità di quantità della riga). Di norma 1.
- Diverso da 1 solo con un indizio chiaro: la riga è un collo ("CT", "CF", "CRT", "cartone", "X24", "6x75") E l'articolo di magazzino è il pezzo singolo, confermato dal prezzo (prezzo riga ≈ fattore × prezzo magazzino) o dal nome del magazzino senza confezione.
- Se il nome dell'articolo di magazzino è già la confezione (es. "BIRRA ... CL.33x24") o il prezzo del magazzino è simile a quello della riga, il fattore è 1.
- Esempio: riga "COCA COLA VETRO 33CL X24", 2 CT a 14,40 €; magazzino "Coca Cola 33cl" a 0,60 € → fattore 24.

CONFIDENZA: 0.95-1 solo se è certamente lo stesso articolo; 0.8-0.9 molto probabile; 0.5-0.8 plausibile ma da verificare; sotto 0.5 dubbio.
NOME_SCELTO: copia esattamente il nome dell'articolo scelto (null se scelta è null). Serve a verificare che il numero sia giusto.
MOTIVO: brevissimo, in italiano, max 14 parole (es. "stesso produttore e cuvée, annata 2023", "formato diverso: 50 cl vs 75 cl").
ESEMPI GIÀ CONFERMATI: se ricevi esempi di righe che il locale ha già abbinato in passato, sono decisioni del titolare e valgono più di ogni regola generica: usa le stesse abbreviazioni, gli stessi articoli (anche generici) e gli stessi fattori per righe simili (stesso prodotto con annata, lotto o confezione diversi). Non usarli per forzare un prodotto diverso.
Rispondi per TUTTE le righe ricevute.`;

const SCHEMA_ABBINA = {
  type: "object",
  additionalProperties: false,
  required: ["risultati"],
  properties: {
    risultati: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["riga", "scelta", "nome_scelto", "confidenza", "fattore", "motivo"],
        properties: {
          riga: { type: "integer" },
          scelta: { anyOf: [{ type: "integer" }, { type: "null" }] },
          // il nome dell'articolo scelto, copiato: se non corrisponde al numero la scelta è scartata
          nome_scelto: { anyOf: [{ type: "string" }, { type: "null" }] },
          confidenza: { type: "number" },
          fattore: { type: "number" },
          motivo: { type: "string" },
        },
      },
    },
  },
} as const;

type Verdetto = { scelta: number | null; confidenza: number; fattore: number; motivo: string };
type VerdettoAI = Partial<Verdetto & { riga: number; nome_scelto: string | null }>;

/**
 * Il numero scelto dall'AI è coerente col nome che ha copiato? Se no, si cerca
 * il nome tra le opzioni; se non c'è, la scelta non vale (meglio chiedere).
 */
function sceltaVerificata(v: VerdettoAI, opzioni: { prodotto: string }[]): number | null {
  const n = typeof v.scelta === "number" && v.scelta >= 1 && v.scelta <= opzioni.length ? v.scelta : null;
  const nome = normalizzaTermine(v.nome_scelto ?? "");
  if (n === null || !nome) return n;
  if (normalizzaTermine(opzioni[n - 1].prodotto) === nome) return n;
  const k = opzioni.findIndex((o) => normalizzaTermine(o.prodotto) === nome);
  return k >= 0 ? k + 1 : null;
}

const fmt = (n: number) => (Math.round(n * 100) / 100).toString().replace(".", ",");

function descriviRiga(i: number, r: RigaEstratta, fornitoreDoc: string | null, cands: CandidatoRiga[], extra: Map<string, { categoria: string; tipologia: string | null }>) {
  const righe = [
    `RIGA ${i}: "${r.testoOriginale || r.descrizione}"` +
      (r.codice ? ` | codice fornitore ${r.codice}` : "") +
      ` | quantità ${fmt(r.quantita)}${r.um ? ` ${r.um}` : ""}` +
      (r.prezzoUnit > 0 ? ` | prezzo netto ${fmt(r.prezzoUnit)} €/${r.um || "unità"}` : "") +
      (r.pezziPerConfezione ? ` | ${r.pezziPerConfezione} pezzi per confezione` : "") +
      (r.fornitore || fornitoreDoc ? ` | fornitore ${r.fornitore || fornitoreDoc}` : ""),
  ];
  cands.forEach((c, k) => {
    const e = extra.get(c.id);
    righe.push(
      `  ${k + 1}) ${c.prodotto}` +
        ` | ${e?.categoria ?? ""}${e?.tipologia ? `/${e.tipologia}` : ""}` +
        (c.fornitore ? ` | fornitore ${c.fornitore}` : "") +
        (c.prezzoUnit > 0 ? ` | ultimo prezzo ${fmt(c.prezzoUnit)} €` : "") +
        ` | giacenza ${fmt(c.quantita)}`,
    );
  });
  if (cands.length === 0) righe.push("  (nessun candidato)");
  return righe.join("\n");
}

async function giudiceAI(
  doc: DocumentoEstratto,
  daGiudicare: { i: number; riga: RigaEstratta; cands: CandidatoRiga[] }[],
  extra: Map<string, { categoria: string; tipologia: string | null }>,
  esempi: string,
): Promise<Map<number, Verdetto>> {
  const out = new Map<number, Verdetto>();
  // blocchi da 25 righe in parallelo: risposte più rapide e mai troncate
  const blocchi: (typeof daGiudicare)[] = [];
  for (let k = 0; k < daGiudicare.length; k += 25) blocchi.push(daGiudicare.slice(k, k + 25));

  // al massimo 4 richieste insieme (limiti di frequenza dell'AI); un blocco
  // fallito non fa perdere gli altri
  let prossimo = 0;
  let errore: unknown = null;
  const lavora = async () => {
    while (prossimo < blocchi.length) {
      const blocco = blocchi[prossimo++];
      try {
        await esegui(blocco);
      } catch (e) {
        errore ??= e;
      }
    }
  };
  const esegui = async (blocco: (typeof blocchi)[number]) => {
      const testo =
        `Documento: ${doc.tipoDocumento}${doc.fornitore ? ` del fornitore "${doc.fornitore}"` : " (fornitore non indicato)"}.\n\n` +
        esempi +
        blocco.map((b) => descriviRiga(b.i, b.riga, doc.fornitore, b.cands, extra)).join("\n\n");
      const res = await generaJSON({
        uso: "scan",
        system: SYSTEM_ABBINA,
        parti: [{ tipo: "testo", testo }],
        schema: SCHEMA_ABBINA as unknown as Record<string, unknown>,
        nomeSchema: "abbinamenti_bolla",
        maxTokens: 12000,
        sforzo: "medium",
      });
      if (res.esito !== "ok") throw new Error(`abbinamento AI: ${res.esito}`);
      const parsed = JSON.parse(res.testo) as { risultati?: VerdettoAI[] };
      for (const v of parsed.risultati ?? []) {
        if (typeof v.riga !== "number") continue;
        const b = blocco.find((x) => x.i === v.riga);
        if (!b) continue;
        const scelta = sceltaVerificata(v, b.cands);
        const fattore = Number(v.fattore);
        out.set(v.riga, {
          scelta,
          confidenza: Math.min(1, Math.max(0, Number(v.confidenza) || 0)),
          fattore: Number.isFinite(fattore) && fattore >= 1 && fattore <= 500 ? Math.round(fattore * 1000) / 1000 : 1,
          motivo: String(v.motivo ?? "").slice(0, 140),
        });
      }
  };
  await Promise.all(Array.from({ length: Math.min(4, blocchi.length) }, () => lavora()));
  if (errore && out.size < daGiudicare.length) {
    if (out.size === 0) throw errore;
    console.error("abbinamento bolla: blocco non riuscito", errore);
  }
  return out;
}

// --- Seconda ricerca: tutto il magazzino ---------------------------------------
// Le righe che sembrano "nuove" possono avere in magazzino un nome che non ha
// nessuna parola in comune con la bolla ("VINTAGE POT. SALE MARINO" = "Patatine",
// "ESTATHE PESCA" = "Tè Pesca"). Prima di creare un doppione l'AI guarda l'intero
// catalogo (messo in cache: dalla seconda bolla costa ~1/10).

const SYSTEM_CATALOGO = `${SYSTEM_ABBINA}

QUESTA VOLTA non ci sono candidati: per queste righe una prima ricerca per nome non ha trovato nulla di sicuro. Cerca tu nell'intero CATALOGO DEL MAGAZZINO qui sotto (una riga per articolo: numero<TAB>nome | categoria | fornitore | ultimo prezzo). "scelta" è il NUMERO dell'articolo nel catalogo, oppure null se il prodotto non c'è davvero. Ragiona per significato, non per parole uguali, ma rispetta tutte le regole (varianti, formati, fresco/lavorato): nel dubbio null.`;

type ProdottoCatalogo = {
  id: string;
  prodotto: string;
  categoria: string;
  tipologia: string | null;
  fornitore: string | null;
  prezzoUnit: number;
};

async function giudiceCatalogo(
  doc: DocumentoEstratto,
  righe: { i: number; riga: RigaEstratta }[],
  prodotti: ProdottoCatalogo[],
  esempi: string,
): Promise<Map<number, Verdetto & { productId: string | null }>> {
  const out = new Map<number, Verdetto & { productId: string | null }>();
  // ordine stabile = stesso testo a ogni bolla = cache
  const ordinati = [...prodotti].sort((a, b) => a.prodotto.localeCompare(b.prodotto, "it") || a.id.localeCompare(b.id));
  const catalogo = ordinati
    .map(
      (p, k) =>
        `${k + 1}\t${p.prodotto} | ${p.categoria}${p.tipologia ? `/${p.tipologia}` : ""}` +
        (p.fornitore ? ` | ${p.fornitore}` : " | -") +
        (p.prezzoUnit > 0 ? ` | ${fmt(p.prezzoUnit)} €` : ""),
    )
    .join("\n");
  for (let k = 0; k < righe.length; k += 30) {
    const blocco = righe.slice(k, k + 30);
    const testo =
      `Documento: ${doc.tipoDocumento}${doc.fornitore ? ` del fornitore "${doc.fornitore}"` : " (fornitore non indicato)"}.\n\n` +
      esempi +
      blocco.map((b) => descriviRiga(b.i, b.riga, doc.fornitore, [], new Map()).replace("\n  (nessun candidato)", "")).join("\n");
    const res = await generaJSON({
      uso: "scan",
      system: SYSTEM_CATALOGO,
      contestoStabile: `CATALOGO DEL MAGAZZINO:\n${catalogo}`,
      parti: [{ tipo: "testo", testo }],
      schema: SCHEMA_ABBINA as unknown as Record<string, unknown>,
      nomeSchema: "abbinamenti_catalogo",
      maxTokens: 8000,
      sforzo: "medium",
    });
    if (res.esito !== "ok") throw new Error(`ricerca nel magazzino: ${res.esito}`);
    const parsed = JSON.parse(res.testo) as { risultati?: VerdettoAI[] };
    for (const v of parsed.risultati ?? []) {
      if (typeof v.riga !== "number" || !blocco.some((b) => b.i === v.riga)) continue;
      const n = sceltaVerificata(v, ordinati);
      const p = n !== null ? ordinati[n - 1] : null;
      const fattore = Number(v.fattore);
      out.set(v.riga, {
        scelta: n,
        productId: p?.id ?? null,
        confidenza: Math.min(1, Math.max(0, Number(v.confidenza) || 0)),
        fattore: Number.isFinite(fattore) && fattore >= 1 && fattore <= 500 ? Math.round(fattore * 1000) / 1000 : 1,
        motivo: String(v.motivo ?? "").slice(0, 140),
      });
    }
  }
  return out;
}

// --- Fornitori -----------------------------------------------------------------

const FORME_SOCIETARIE = new Set([
  "srl", "srls", "spa", "snc", "sas", "sapa", "soc", "coop", "societa", "cooperativa", "agricola",
  "s", "r", "l", "p", "a", "n", "c", "di", "e", "ditta", "f", "lli", "fratelli", "group", "distribuzione",
]);

/** Parole che identificano un fornitore ("Continisio Angelantonio" → continisio, angelantonio). */
function paroleFornitore(nome: string | null | undefined): string[] {
  return normalizzaTermine(nome ?? "")
    .split(" ")
    .filter((w) => w.length >= 3 && !FORME_SOCIETARIE.has(w));
}

/** true se due nomi indicano lo stesso fornitore ("Dimarno Group S.r.l." ≈ "Dimarno"). */
export function stessoFornitore(a: string | null | undefined, b: string | null | undefined): boolean {
  const pa = paroleFornitore(a);
  const pb = paroleFornitore(b);
  if (pa.length === 0 || pb.length === 0) return false;
  return pa[0] === pb[0] || pa.some((w) => w.length >= 5 && pb.includes(w));
}

// --- Abbinamento completo ----------------------------------------------------

const COLLI = /^(ct|cf|crt|cart|cartone|conf|confezione|cassa|cs|pack|fardello|fd|scatola|sc|box)$/i;

/** Soglia sopra cui un abbinamento dell'AI viene proposto come già confermato. */
export const SOGLIA_AI_CERTO = 0.9;

export async function abbinaDocumento(
  db: PrismaClient,
  doc: DocumentoEstratto,
): Promise<{ righe: RigaAbbinata[]; avvisoAI: string | null }> {
  const [prodotti, memoria, aliasRows] = await Promise.all([
    db.product.findMany({
      select: { id: true, prodotto: true, quantita: true, fornitore: true, prezzoUnit: true, categoria: true, tipologia: true },
    }),
    db.abbinamentoBolla.findMany({ select: { fornitore: true, chiave: true, productId: true, fattore: true, usi: true, updatedAt: true } }),
    db.alias.findMany({ select: { termine: true, productId: true } }),
  ]);
  const byId = new Map(prodotti.map((p) => [p.id, p]));
  const extra = new Map(prodotti.map((p) => [p.id, { categoria: p.categoria, tipologia: p.tipologia }]));
  const perNome = new Map(prodotti.map((p) => [normalizzaTermine(p.prodotto), p]));
  const aliasMap = new Map(aliasRows.map((a) => [a.termine, a.productId]));
  // memoria: "fornitore|chiave" esatta, e "chiave" per qualunque fornitore (la più usata)
  const memEsatta = new Map(memoria.map((m) => [`${m.fornitore}|${m.chiave}`, m]));
  const memQualsiasi = new Map<string, (typeof memoria)[number]>();
  for (const m of memoria) {
    const prima = memQualsiasi.get(m.chiave);
    if (!prima || m.usi > prima.usi) memQualsiasi.set(m.chiave, m);
  }
  const indice = costruisciIndice(prodotti);
  const fornDoc = chiaveFornitore(doc.fornitore);
  const esempi = esempiAppresi(memoria, byId, fornDoc);

  const cand = (id: string): CandidatoRiga => {
    const p = byId.get(id)!;
    return { id: p.id, prodotto: p.prodotto, quantita: p.quantita, fornitore: p.fornitore, prezzoUnit: p.prezzoUnit };
  };

  const righe: RigaAbbinata[] = doc.righe.map((r) => {
    const pezzi = r.pezziPerConfezione ?? leggiFormato(r.testoOriginale || r.descrizione).pezzi;
    return {
      prodotto: r.descrizione,
      testoOriginale: r.testoOriginale || r.descrizione,
      codice: r.codice,
      categoria: r.categoria,
      tipologia: r.tipologia,
      um: r.um,
      quantita: r.quantita,
      prezzoUnit: r.prezzoUnit,
      ivaRate: r.ivaRate,
      fornitore: r.fornitore,
      pezziPerConfezione: pezzi,
      dubbia: r.dubbia,
      nota: r.nota,
      match: null,
      fonte: "nessuno",
      confidenza: 0,
      motivo: null,
      // articolo nuovo comprato a cartoni: di solito si conta a pezzi
      fattore: pezzi && r.um && COLLI.test(r.um) ? pezzi : 1,
      candidati: [],
    };
  });

  const pezzi = (r: RigaEstratta) => r.pezziPerConfezione ?? leggiFormato(r.testoOriginale || r.descrizione).pezzi;
  const daGiudicare: { i: number; riga: RigaEstratta; cands: CandidatoRiga[] }[] = [];

  doc.righe.forEach((r, i) => {
    const out = righe[i];
    const fornRiga = chiaveFornitore(r.fornitore) || fornDoc;

    // 0) articoli che il locale tiene unificati (es. tutta la Coca Cola in «Coca Cola»):
    // regola fissa del titolare, vale prima di tutto il resto
    const unico = articoloUnificato(`${r.descrizione} ${r.testoOriginale ?? ""}`);
    const pUnico = unico ? trovaUnificato(prodotti, unico) : undefined;
    if (pUnico) {
      const mem = chiaviMemoria({ codice: r.codice, testoOriginale: r.testoOriginale, prodotto: r.descrizione })
        .map((k) => memEsatta.get(`${fornRiga}|${k}`) ?? memQualsiasi.get(k))
        .find((m) => m?.productId === pUnico.id);
      out.match = { ...cand(pUnico.id), certo: true };
      out.fonte = "nome";
      out.confidenza = 1;
      // pezzi per cartone: dalla memoria se c'è; altrimenti 1 o i pezzi scritti
      // ("X24"), scegliendo quello che dà il prezzo a pezzo più vicino all'ultimo
      const pz = pezzi(r);
      const scegli = () => {
        if (!pz || pz <= 1 || r.prezzoUnit <= 0 || pUnico.prezzoUnit <= 0) return out.fattore;
        const scarto = (f: number) => Math.abs(Math.log(r.prezzoUnit / f / pUnico.prezzoUnit));
        return scarto(pz) < scarto(1) ? pz : 1;
      };
      out.fattore = mem?.fattore ?? scegli();
      out.motivo = `Tutti i formati vanno in «${pUnico.prodotto}» (articolo unico)`;
      out.candidati = [];
      return;
    }

    // 1) memoria delle bolle precedenti
    for (const k of chiaviMemoria({ codice: r.codice, testoOriginale: r.testoOriginale, prodotto: r.descrizione })) {
      const m =
        memEsatta.get(`${fornRiga}|${k}`) ??
        // il codice vale solo per lo stesso fornitore; la descrizione anche per altri
        (k.startsWith("desc:") ? memQualsiasi.get(k) : undefined);
      if (m && byId.has(m.productId)) {
        out.match = { ...cand(m.productId), certo: true };
        out.fonte = "memoria";
        out.confidenza = 1;
        out.fattore = m.fattore;
        out.motivo = k.startsWith("cod:") ? "Riconosciuto dal codice articolo del fornitore" : "Riconosciuto da una bolla precedente";
        break;
      }
    }

    // candidati per somiglianza (servono anche per i pulsanti di scelta) più gli
    // articoli più vicini dello STESSO fornitore: le descrizioni delle bolle sono
    // piene di parole inutili ("CAT II ORG.ITALIA -PUGLIA-") che abbassano il
    // punteggio dell'articolo giusto
    const testoRiga = `${r.testoOriginale || ""} ${r.descrizione}`;
    const fornNome = r.fornitore || doc.fornitore;
    const ampi = cercaSimili(indice, testoRiga, { fornitore: fornNome, max: 200, minimo: 0.03 });
    const ids = ampi.filter((c) => c.score >= 0.1).slice(0, 12).map((c) => c.id);
    if (fornNome) {
      const delFornitore = ampi
        .filter((c) => {
          const p = byId.get(c.id)!;
          return stessoFornitore(p.fornitore, fornNome) || stessoFornitore(p.prodotto, fornNome);
        })
        .slice(0, 6)
        .map((c) => c.id);
      for (const id of delFornitore) if (!ids.includes(id)) ids.push(id);
    }
    out.candidati = ids.map(cand);
    if (out.match) {
      out.candidati = out.candidati.filter((c) => c.id !== out.match!.id).slice(0, 5);
      return;
    }

    // 2) nome identico o soprannome già imparato
    const norm = normalizzaTermine(r.descrizione);
    const normOrig = normalizzaTermine(r.testoOriginale || "");
    const identico = perNome.get(norm) ?? (normOrig ? perNome.get(normOrig) : undefined);
    const viaAlias = aliasMap.get(norm) ?? (normOrig ? aliasMap.get(normOrig) : undefined);
    const pid = identico?.id ?? (viaAlias && byId.has(viaAlias) ? viaAlias : undefined);
    if (pid) {
      out.match = { ...cand(pid), certo: true };
      out.fonte = "nome";
      out.confidenza = 1;
      out.fattore = 1;
      out.motivo = "Stesso nome dell'articolo in magazzino";
      out.candidati = out.candidati.filter((c) => c.id !== pid).slice(0, 5);
      return;
    }

    if (out.candidati.length > 0) daGiudicare.push({ i, riga: r, cands: out.candidati });
    else out.motivo = "Nessun articolo simile in magazzino: verrà creato nuovo";
  });

  // 3) l'AI sceglie tra i candidati
  let avvisoAI: string | null = null;
  let verdetti = new Map<number, Verdetto>();
  if (daGiudicare.length > 0 && aiConfigurata()) {
    try {
      verdetti = await giudiceAI(doc, daGiudicare, extra, esempi);
    } catch (e) {
      console.error("abbinamento bolla AI", e);
      avvisoAI = `Abbinamento intelligente non riuscito (${aiErrorMessage(e).message}): ho proposto gli articoli più simili, controllali.`;
    }
  }

  for (const { i, cands } of daGiudicare) {
    const out = righe[i];
    const v = verdetti.get(i);
    if (v) {
      out.motivo = v.motivo || null;
      out.confidenza = v.confidenza;
      // scelta debolissima = in realtà nessun articolo: restano i candidati da cliccare
      if (v.scelta !== null && v.confidenza >= 0.5) {
        const scelto = cands[v.scelta - 1];
        out.match = { ...scelto, certo: v.confidenza >= SOGLIA_AI_CERTO };
        out.fonte = "ai";
        out.fattore = v.fattore;
      } else {
        out.fonte = "nessuno"; // l'AI esclude tutti i candidati: articolo nuovo
      }
    } else {
      // 4) senza AI: il più simile, solo se nettamente il migliore (da confermare)
      const [primo, secondo] = cercaSimili(indice, `${out.testoOriginale} ${out.prodotto}`, {
        fornitore: out.fornitore || doc.fornitore,
        max: 2,
      });
      if (primo && primo.score >= 0.72 && (!secondo || primo.score - secondo.score >= 0.12)) {
        out.match = { ...cand(primo.id), certo: false };
        out.fonte = "simile";
        out.confidenza = primo.score;
        out.fattore = 1;
        out.motivo = "Nome simile: controlla che sia lo stesso articolo";
      }
    }
    out.candidati = cands.filter((c) => c.id !== out.match?.id).slice(0, 5);
  }

  // 5) righe ancora "nuove": l'AI cerca nell'intero magazzino prima di creare un doppione
  const senzaArticolo = righe.flatMap((out, i) =>
    !out.match && (out.fonte === "nessuno" || out.fonte === "simile") ? [{ i, riga: doc.righe[i] }] : [],
  );
  if (senzaArticolo.length > 0 && aiConfigurata() && !avvisoAI) {
    try {
      const trovati = await giudiceCatalogo(doc, senzaArticolo, prodotti, esempi);
      for (const { i } of senzaArticolo) {
        const v = trovati.get(i);
        // qui l'AI ha cercato tra 1800 articoli: si accettano solo proposte convinte
        if (!v?.productId || v.confidenza < 0.65 || !byId.has(v.productId)) continue;
        const out = righe[i];
        out.match = { ...cand(v.productId), certo: v.confidenza >= SOGLIA_AI_CERTO };
        out.fonte = "ai";
        out.confidenza = v.confidenza;
        out.fattore = v.fattore;
        out.motivo = v.motivo ? `${v.motivo} (cercato in tutto il magazzino)` : "Trovato cercando in tutto il magazzino";
        out.candidati = out.candidati.filter((c) => c.id !== v.productId).slice(0, 5);
      }
    } catch (e) {
      // non grave: le righe restano "nuove" e l'utente può sempre scegliere a mano
      console.error("abbinamento bolla: ricerca nel magazzino non riuscita", e);
    }
  }

  // 6) controllo del prezzo: lo stesso articolo costa più o meno come l'ultima
  // volta. Un prezzo per pezzo 3 volte più alto o più basso vuol dire, quasi
  // sempre, articolo o fattore cartone→pezzi sbagliato: si chiede conferma.
  for (const out of righe) {
    const m = out.match;
    if (!m || out.prezzoUnit <= 0 || m.prezzoUnit <= 0) continue;
    const perPezzo = out.prezzoUnit / (out.fattore || 1);
    const rapporto = perPezzo / m.prezzoUnit;
    if (rapporto > 3 || rapporto < 1 / 3) {
      m.certo = false;
      out.confidenza = Math.min(out.confidenza, 0.7);
      out.motivo = `${out.motivo ? `${out.motivo} · ` : ""}prezzo ${fmt(perPezzo)} € a pezzo contro ${fmt(m.prezzoUnit)} € dell'ultima volta: controlla articolo e pezzi per confezione`;
    }
  }

  // 7) meno domande, senza rischi: una proposta dell'AI già molto probabile
  // diventa sicura solo se DUE prove indipendenti la confermano: stesso
  // fornitore dell'articolo in magazzino e prezzo a pezzo praticamente uguale
  // all'ultimo acquisto (±25%). Varianti e formati diversi hanno quasi sempre
  // prezzi diversi, quindi questa doppia prova non scambia gli articoli.
  for (const out of righe) {
    const m = out.match;
    if (!m || m.certo || out.fonte !== "ai" || out.dubbia || out.confidenza < 0.8) continue;
    if (out.prezzoUnit <= 0 || m.prezzoUnit <= 0) continue;
    const rapporto = out.prezzoUnit / (out.fattore || 1) / m.prezzoUnit;
    if (rapporto < 0.8 || rapporto > 1.25) continue;
    if (!stessoFornitore(m.fornitore, out.fornitore || doc.fornitore)) continue;
    m.certo = true;
    out.motivo = `${out.motivo ? `${out.motivo} · ` : ""}confermato da stesso fornitore e stesso prezzo`;
  }

  // 8) il bot decide da solo (scelta del titolare): una proposta ragionevole
  // diventa definitiva. Se il prezzo a pezzo non torna si prova l'altro fattore
  // (1 o pezzi per cartone); si chiede solo se il prezzo resta assurdo.
  for (const [i, out] of righe.entries()) {
    const m = out.match;
    if (!m || m.certo || out.confidenza < 0.4) continue;
    if (out.prezzoUnit > 0 && m.prezzoUnit > 0) {
      const pz = pezzi(doc.righe[i]);
      const scarto = (f: number) => Math.abs(Math.log(out.prezzoUnit / f / m.prezzoUnit));
      if (pz && pz > 1) out.fattore = scarto(pz) < scarto(1) ? pz : 1;
      if (scarto(out.fattore || 1) > Math.log(3)) continue; // prezzo incompatibile: si chiede
    }
    m.certo = true;
    out.motivo = `${out.motivo ? `${out.motivo} · ` : ""}scelto in automatico`;
  }

  return { righe, avvisoAI };
}

/**
 * L'esperienza del locale: righe già confermate in passato (descrizione del
 * fornitore → articolo), prima quelle dello stesso fornitore, poi le più usate.
 * Passate all'AI come esempi: più bolle si caricano, più impara le abitudini.
 */
function esempiAppresi(
  memoria: { fornitore: string; chiave: string; productId: string; fattore: number; usi: number; updatedAt: Date }[],
  byId: Map<string, { prodotto: string }>,
  fornDoc: string,
): string {
  const visti = new Set<string>();
  const scelti = memoria
    .filter((m) => m.chiave.startsWith("desc:") && byId.has(m.productId))
    .sort(
      (a, b) =>
        Number(!!fornDoc && b.fornitore === fornDoc) - Number(!!fornDoc && a.fornitore === fornDoc) ||
        b.usi - a.usi ||
        b.updatedAt.getTime() - a.updatedAt.getTime(),
    )
    .filter((m) => (visti.has(m.chiave) ? false : (visti.add(m.chiave), true)))
    .slice(0, 120);
  if (scelti.length === 0) return "";
  const righe = scelti.map(
    (m) => `- "${m.chiave.slice(5)}" → ${byId.get(m.productId)!.prodotto}${m.fattore !== 1 ? ` (fattore ${fmt(m.fattore)})` : ""}`,
  );
  return `ESEMPI GIÀ CONFERMATI DAL LOCALE (descrizione sul documento → articolo del magazzino):\n${righe.join("\n")}\n\n`;
}
