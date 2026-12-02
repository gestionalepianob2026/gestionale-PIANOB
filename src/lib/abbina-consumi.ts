// Abbinamento dei soprannomi dei consumi ("san pell") ai prodotti del catalogo.
// Usato sia dalla pagina web (incolla messaggio) sia dal bot Telegram.
// Ordine: alias già imparati → abbinamento locale certo → AI (solo per il resto).
// Il termine si confronta anche senza la parola d'imballo ("bt aperol" → "aperol")
// e senza plurali ("cedrate" = "cedrata").

import { prisma } from "@/lib/prisma";
import { aiConfigurata, aiErrorMessage, generaJSON } from "@/lib/ai";
import {
  abbinaLocale,
  chiaveTermine,
  normalizzaTermine,
  preparaIndice,
  pulisciTermine,
  type RigaMessaggio,
} from "@/lib/consumi";

export type Fonte = "alias" | "diretto" | "ai" | "nessuno";

export type RigaConsumo = {
  termine: string;
  qta: number;
  raw: string;
  productId: string | null;
  prodotto: string | null;
  categoria: string | null;
  confidenza: number; // 0..1
  fonte: Fonte;
  /** altri prodotti plausibili (id), dal più probabile: per i pulsanti di scelta */
  alternative: string[];
  /** il termine parla di un cartone/confezione: la quantità va verificata */
  confezione: boolean;
};

// Prompt statico (identico a ogni richiesta). Il catalogo va in un blocco
// separato, messo in cache: dalla seconda richiesta costa ~10%.
const SYSTEM = `Sei un assistente di un bar/ristorante italiano. I dipendenti scrivono i prodotti CONSUMATI nel turno con soprannomi, abbreviazioni o nomi storpiati (es. "san pell" = San Pellegrino, "kulmbaker" = Kulmbacher, "coca zero" = Coca Cola Zero, "lome" = limone/Lemonsoda, "cocha" = Coca Cola).

Ti vengono dati un CATALOGO numerato (riga: indice<TAB>prodotto | categoria), un elenco numerato di TERMINI e, come aiuto, i prodotti che il locale consuma più spesso e alcuni soprannomi già confermati. Per ogni termine indica il prodotto del catalogo più probabile.
- Parole d'imballo (bt, busta, ct, conf, latta, pezzo…) non fanno parte del nome. Plurali e singolari sono lo stesso prodotto. Errori di battitura e parole attaccate sono frequenti ("Philadhelfia" = Philadelphia, "feever tree" = Fever-Tree).
- Pensa a cosa si consuma in un bar con cucina: "panna" in un turno è la panna da cucina/montare, "pils" la birra Pils alla spina o in bottiglia del locale, "coca" la Coca Cola. A parità di plausibilità preferisci i prodotti consumati spesso.
- Termini GENERICI ("panna", "crudo", "prosecco", "yogurt", "pane", "tonic"): se nel catalogo ci sono prodotti di quel tipo, scegli il più probabile (consumato spesso, uso da bar/cucina) con confidenza bassa e metti gli altri in "alternative". Il gruppo sceglierà con un tocco: una proposta è sempre meglio di niente.
- "nome": copia esattamente il nome del prodotto scelto (null se idx è null): serve a verificare l'indice.
- "n" è il numero del termine nell'elenco; "idx" è l'indice del prodotto più probabile nel catalogo; null SOLO se nel catalogo non c'è nessun prodotto di quel tipo (es. sacchi dell'immondizia, se non sono a catalogo).
- "alternative": fino a 3 altri indici plausibili (es. gli altri formati della stessa bevanda), dal più probabile; [] se non ce ne sono.
- "confidenza" da 0 a 1: alta solo se il prodotto è praticamente certo. Se più prodotti sono ugualmente plausibili (es. stessa bevanda in formati diversi) abbassa la confidenza e metti gli altri in "alternative".
- Non inventare indici fuori dal catalogo e rispondi per tutti i termini.`;

const SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["risultati"],
  properties: {
    risultati: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["n", "idx", "nome", "alternative", "confidenza"],
        properties: {
          n: { type: "integer" },
          idx: { anyOf: [{ type: "integer" }, { type: "null" }] },
          nome: { anyOf: [{ type: "string" }, { type: "null" }] },
          alternative: { type: "array", items: { type: "integer" } },
          confidenza: { type: "number" },
        },
      },
    },
  },
} as const;

export async function abbinaRighe(
  parsed: RigaMessaggio[],
): Promise<{ righe: RigaConsumo[]; aiAttiva: boolean; messaggioAI?: string }> {
  const da = new Date(Date.now() - 120 * 24 * 3600 * 1000);
  const [prodotti, aliasRows, frequenti] = await Promise.all([
    prisma.product.findMany({
      select: { id: true, prodotto: true, categoria: true },
      orderBy: [{ prodotto: "asc" }, { id: "asc" }],
    }),
    prisma.alias.findMany({
      select: { termine: true, productId: true, usi: true },
      orderBy: { usi: "desc" },
    }),
    prisma.movimento.groupBy({
      by: ["productId"],
      where: { tipo: "SCARICO", createdAt: { gte: da } },
      _count: { _all: true },
      orderBy: { _count: { productId: "desc" } },
      take: 60,
    }),
  ]);
  const prodById = new Map(prodotti.map((p) => [p.id, p]));
  const idxById = new Map(prodotti.map((p, i) => [p.id, i]));
  // alias per termine esatto e per chiave "pulita" (senza imballo e plurali):
  // "bt beaufort extra brut" imparato una volta vale anche per "beaufort extra brut"
  const aliasEsatti = new Map(aliasRows.map((a) => [a.termine, a.productId]));
  const aliasChiave = new Map<string, string>();
  for (const a of aliasRows) {
    const k = chiaveTermine(a.termine);
    if (k && !aliasChiave.has(k)) aliasChiave.set(k, a.productId); // i più usati vincono
  }

  const righe: RigaConsumo[] = parsed.map((r) => ({
    termine: r.termine,
    qta: r.qta,
    raw: r.raw,
    productId: null,
    prodotto: null,
    categoria: null,
    confidenza: 0,
    fonte: "nessuno" as Fonte,
    alternative: [],
    confezione: pulisciTermine(r.termine).multiplo,
  }));

  const assegna = (i: number, id: string, confidenza: number, fonte: Fonte) => {
    const p = prodById.get(id);
    if (!p) return;
    righe[i].productId = p.id;
    righe[i].prodotto = p.prodotto;
    righe[i].categoria = p.categoria;
    righe[i].confidenza = confidenza;
    righe[i].fonte = fonte;
  };

  // 1) alias appresi  2) abbinamento locale deterministico
  const indice = preparaIndice(prodotti);
  const daAI: number[] = [];
  righe.forEach((r, i) => {
    const pid = aliasEsatti.get(normalizzaTermine(r.termine)) ?? aliasChiave.get(chiaveTermine(r.termine));
    if (pid && prodById.has(pid)) return assegna(i, pid, 1, "alias");
    const m = abbinaLocale(pulisciTermine(r.termine).pulito, indice);
    if (m) return assegna(i, m.productId, m.score, "diretto");
    daAI.push(i);
  });

  // 3) AI solo per ciò che resta ambiguo
  let aiAttiva = false;
  let messaggioAI: string | undefined;

  if (daAI.length > 0 && aiConfigurata()) {
    try {
      const catalogo = prodotti.map((p, idx) => `${idx + 1}\t${p.prodotto} | ${p.categoria}`).join("\n");
      // termini unici (stesso soprannome ripetuto = una sola domanda)
      const termini: string[] = [];
      const posizione = new Map<string, number>(); // chiave termine → n (1-based)
      for (const i of daAI) {
        const k = chiaveTermine(righe[i].termine);
        if (!posizione.has(k)) {
          termini.push(righe[i].termine);
          posizione.set(k, termini.length);
        }
      }
      const piuUsati = frequenti.flatMap((f) => {
        const i = idxById.get(f.productId);
        return i === undefined ? [] : [`${i + 1}\t${prodotti[i].prodotto}`];
      });
      const esempi = aliasRows
        .slice(0, 40)
        .flatMap((a) => (prodById.has(a.productId) ? [`"${a.termine}" → ${prodById.get(a.productId)!.prodotto}`] : []));

      const out = await generaJSON({
        uso: "consumi",
        system: SYSTEM,
        contestoStabile: `CATALOGO:\n${catalogo}`,
        parti: [
          {
            tipo: "testo",
            testo:
              (piuUsati.length ? `PRODOTTI CONSUMATI PIÙ SPESSO (indice<TAB>prodotto):\n${piuUsati.join("\n")}\n\n` : "") +
              (esempi.length ? `SOPRANNOMI GIÀ CONFERMATI DAI RAGAZZI:\n${esempi.join("\n")}\n\n` : "") +
              `TERMINI da abbinare:\n${termini.map((t, i) => `${i + 1}. ${t}`).join("\n")}`,
          },
        ],
        schema: SCHEMA as unknown as Record<string, unknown>,
        nomeSchema: "abbinamenti",
        maxTokens: Math.min(16000, 1000 + termini.length * 120),
        sforzo: "low",
      });
      if (out.esito !== "ok") throw new Error("risposta AI non utilizzabile");

      const parsedAI = JSON.parse(out.testo) as {
        risultati?: { n?: number; idx?: number | null; nome?: string | null; alternative?: number[]; confidenza?: number }[];
      };

      // indici del catalogo da 1 (lo 0 è la risposta "a caso" più frequente)
      const valido = (x: unknown): x is number => typeof x === "number" && x >= 1 && x <= prodotti.length;
      const perNome = new Map(prodotti.map((p, k) => [normalizzaTermine(p.prodotto), k + 1]));
      const verifica = (idx: unknown, nome: string | null | undefined): number | null => {
        const n = normalizzaTermine(nome ?? "");
        const i = valido(idx) ? idx : null;
        if (!n) return null; // senza nome l'indice non è verificabile: meglio i pulsanti
        if (i !== null && normalizzaTermine(prodotti[i - 1].prodotto) === n) return i;
        return perNome.get(n) ?? null; // indice sbagliato: vale il nome, se esiste
      };
      const perN = new Map<number, { idx: number | null; alt: number[]; conf: number }>();
      for (const r of parsedAI.risultati ?? []) {
        if (typeof r.n !== "number") continue;
        perN.set(r.n, {
          idx: verifica(r.idx, r.nome),
          alt: (r.alternative ?? []).filter(valido).slice(0, 3),
          conf: Math.min(1, Math.max(0, Number(r.confidenza) || 0)),
        });
      }
      for (const i of daAI) {
        const n = posizione.get(chiaveTermine(righe[i].termine));
        const res = n ? perN.get(n) : undefined;
        if (!res) continue;
        // anche i suggerimenti deboli vengono proposti (restano da confermare)
        if (res.idx !== null) assegna(i, prodotti[res.idx - 1].id, res.conf, "ai");
        righe[i].alternative = res.alt.map((k) => prodotti[k - 1].id).filter((id) => id !== righe[i].productId);
      }
      aiAttiva = true;
    } catch (e) {
      console.error("consumi parse AI error", e);
      messaggioAI = `${aiErrorMessage(e).message} Abbina a mano i prodotti non riconosciuti.`;
    }
  } else if (daAI.length > 0) {
    messaggioAI =
      "AI non attiva (manca la chiave API): abbina a mano i prodotti non riconosciuti. Verranno memorizzati per la prossima volta.";
  }

  return { righe, aiAttiva, messaggioAI };
}
