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

REGOLE PER SCEGLIERE
1. Stesso articolo = stessa marca/produttore + stesso prodotto/cuvée + stessa variante + stesso formato.
2. Varianti diverse sono articoli DIVERSI: Zero/normale, rosso/bianco/rosato, gusti diversi, Brut/Extra Brut/Nature, riserve, età diverse (12 anni ≠ 7 anni), capacità diverse (33 cl ≠ 50 cl ≠ 75 cl; 0,75 ≠ magnum). Se esiste solo la variante o il formato sbagliato rispondi null: meglio creare un articolo nuovo che caricare quello sbagliato.
3. Vini con annata diversa: se nel magazzino lo stesso vino c'è solo con un'altra annata (o senza annata), sceglilo con confidenza al massimo 0.8 e scrivilo nel motivo. Se c'è anche l'annata giusta, scegli quella.
4. Il nome del magazzino è spesso più corto ("Maillart Platine", "Acqua San Pellegrino") o senza formato: va bene, purché non ci sia un candidato più preciso.
5. Nel magazzino ci sono DOPPIONI (lo stesso prodotto scritto in due modi). Se più candidati sono lo stesso prodotto scegli: quello con lo stesso fornitore della bolla; a parità, quello col prezzo più vicino; a parità, quello con giacenza maggiore. Segnalalo nel motivo ("doppione in magazzino").
6. Usa il PREZZO come indizio: lo stesso articolo ha di solito un prezzo simile all'ultimo acquisto; un prezzo molto diverso indica un altro formato o un collo invece del pezzo.
7. Se nessun candidato è lo stesso prodotto: scelta null (con confidenza alta se sei sicuro che non c'è). Non scegliere mai un candidato che nel motivo descrivi come "non presente", "prodotto diverso" o "variante diversa": in quel caso la scelta è null.

FATTORE (quanti pezzi dell'articolo di magazzino ci sono in 1 unità di quantità della riga). Di norma 1.
- Diverso da 1 solo con un indizio chiaro: la riga è un collo ("CT", "CF", "CRT", "cartone", "X24", "6x75") E l'articolo di magazzino è il pezzo singolo, confermato dal prezzo (prezzo riga ≈ fattore × prezzo magazzino) o dal nome del magazzino senza confezione.
- Se il nome dell'articolo di magazzino è già la confezione (es. "BIRRA ... CL.33x24") o il prezzo del magazzino è simile a quello della riga, il fattore è 1.
- Esempio: riga "COCA COLA VETRO 33CL X24", 2 CT a 14,40 €; magazzino "Coca Cola 33cl" a 0,60 € → fattore 24.

CONFIDENZA: 0.95-1 solo se è certamente lo stesso articolo; 0.8-0.9 molto probabile; 0.5-0.8 plausibile ma da verificare; sotto 0.5 dubbio.
MOTIVO: brevissimo, in italiano, max 14 parole (es. "stesso produttore e cuvée, annata 2023", "formato diverso: 50 cl vs 75 cl").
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
        required: ["riga", "scelta", "confidenza", "fattore", "motivo"],
        properties: {
          riga: { type: "integer" },
          scelta: { anyOf: [{ type: "integer" }, { type: "null" }] },
          confidenza: { type: "number" },
          fattore: { type: "number" },
          motivo: { type: "string" },
        },
      },
    },
  },
} as const;

type Verdetto = { scelta: number | null; confidenza: number; fattore: number; motivo: string };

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
      const parsed = JSON.parse(res.testo) as { risultati?: Partial<Verdetto & { riga: number }>[] };
      for (const v of parsed.risultati ?? []) {
        if (typeof v.riga !== "number") continue;
        const b = blocco.find((x) => x.i === v.riga);
        if (!b) continue;
        const scelta =
          typeof v.scelta === "number" && v.scelta >= 1 && v.scelta <= b.cands.length ? v.scelta : null;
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
    db.abbinamentoBolla.findMany({ select: { fornitore: true, chiave: true, productId: true, fattore: true, usi: true } }),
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

  const daGiudicare: { i: number; riga: RigaEstratta; cands: CandidatoRiga[] }[] = [];

  doc.righe.forEach((r, i) => {
    const out = righe[i];
    const fornRiga = chiaveFornitore(r.fornitore) || fornDoc;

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

    // candidati per somiglianza (servono anche per i pulsanti di scelta)
    const simili = cercaSimili(indice, `${r.testoOriginale || ""} ${r.descrizione}`, {
      fornitore: r.fornitore || doc.fornitore,
      max: 12,
    });
    out.candidati = simili.map((c) => cand(c.id));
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
      verdetti = await giudiceAI(doc, daGiudicare, extra);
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

  return { righe, avvisoAI };
}
