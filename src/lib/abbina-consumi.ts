// Abbinamento dei soprannomi dei consumi ("san pell") ai prodotti del catalogo.
// Usato sia dalla pagina web (incolla messaggio) sia dal bot Telegram.
// Ordine: alias già imparati → abbinamento locale certo → AI (solo per il resto).
// Il termine si confronta anche senza la parola d'imballo ("bt aperol" → "aperol")
// e senza plurali ("cedrate" = "cedrata").

import { articoloUnificato, trovaUnificato } from "@/lib/unificati";
import { prisma } from "@/lib/prisma";
import { ricordiPerAI } from "@/lib/telegram-memoria";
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
    const unico = articoloUnificato(r.termine);
    const pUnico = unico ? trovaUnificato(prodotti, unico) : undefined;
    if (pUnico) return assegna(i, pUnico.id, 1, "alias");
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

// --- Comprensione completa di un messaggio (bot Telegram e pagina web) -------
// Un solo passaggio AI legge TUTTO il messaggio come lo leggerebbe un collega:
// separa le voci ("2 coca e 3 sprite"), capisce quantità scritte a parole
// ("una", "mezza bottiglia"), ignora saluti e commenti, e abbina ogni voce al
// catalogo. Poi i controlli del server decidono cosa è CERTO (si scarica da
// solo) e cosa va confermato con un tocco: si scarica in automatico solo
// quando due fonti indipendenti concordano (memoria, nome inequivocabile,
// abitudini di consumo del locale).

export type RigaCompresa = RigaConsumo & {
  /** si può scaricare senza chiedere */
  certo: boolean;
  /** la quantità non è chiara (cartone, "un po'", numero strano) */
  qtaDubbia: boolean;
};

const SYSTEM_COMPRENDI = `Sei il magazziniere esperto di un bar/ristorante italiano (cocktail bar con cucina). I ragazzi scrivono nel gruppo cosa hanno CONSUMATO nel turno, di fretta, con soprannomi, abbreviazioni, errori di battitura e frasi libere. Devi capire il messaggio come lo capirebbe un collega e abbinare ogni prodotto al CATALOGO.

Ricevi: il CATALOGO numerato (indice<TAB>prodotto | categoria | unità), i prodotti che il locale consuma più spesso (con quante volte), i soprannomi GIÀ CONFERMATI dai ragazzi (valgono come verità), le REGOLE DEL LOCALE e gli ERRORI GIÀ CORRETTI (se ci sono) e il MESSAGGIO.

LETTURA DEL MESSAGGIO
- Ogni prodotto consumato è una "voce". Una riga può contenere più voci ("2 coca e 3 sprite", "coca 2, fanta 1"); una voce può stare su più righe solo se è evidente.
- Quantità: numeri ("12", "x6", "6x", "2,5"), parole ("una", "due", "mezza" = 0.5, "un paio" = 2). Se manca la quantità ma è chiaro che è stato consumato un prodotto, qta = 1 e quantita_dubbia = true.
- Imballi: "bt", "busta", "latta", "pz"… non fanno parte del nome. Se parlano di cartoni/casse/confezioni ("1 ct prosecco", "cassa birra") la quantità in pezzi non è certa: se il numero di pezzi è scritto ("cassa da 24") usa quei pezzi, altrimenti, se una REGOLA DEL LOCALE dice quanti pezzi contiene, convertila; altrimenti metti la quantità scritta e quantita_dubbia = true.
- Numeri che sono formato e non quantità: "coca 33" = Coca Cola 33 cl (qta 1, quantita_dubbia = true), "san pell 50" = 50 cl. "12 san pell da 50" = 12 pezzi da 50 cl.
- Ignora saluti, nomi, orari, commenti ("buonanotte", "ho chiuso io", "manca il ghiaccio"): mettili in "ignorate" solo se sembrano poter essere un prodotto non capito; il resto scartalo e basta.
- Correzioni nel testo ("no scusate 3 non 2") valgono: usa il valore corretto.

ABBINAMENTO
- Soprannomi: "san pell" = San Pellegrino, "coca"/"cocha" = Coca Cola, "lemon" = Lemonsoda, "kulmbaker" = Kulmbacher, "feever tree" = Fever-Tree, "philadhelfia" = Philadelphia… Errori di battitura e parole attaccate sono normali.
- I SOPRANNOMI GIÀ CONFERMATI sono la regola: se il termine coincide (anche al plurale o con l'imballo) usa quel prodotto con confidenza alta.
- Gli ERRORI GIÀ CORRETTI insegnano anche per i casi simili (stesso produttore, stesso modo di abbreviare): non ripeterli.
- Il tipo di prodotto deve coincidere: se il messaggio dice una marca, un formato o un tipo che nel catalogo non c'è, NON ripiegare su un articolo diverso che gli somiglia (altra marca, altro colore, altro vitigno): idx null. Un articolo sbagliato è peggio di uno non trovato.
- Pensa al contesto: in un turno "panna" è la panna da cucina/montare, "pils" la birra del locale, "tonic" l'acqua tonica più usata. A parità preferisci i prodotti consumati più spesso.
- Formati diversi dello stesso prodotto (25 cl / 50 cl / 75 cl, lattina / vetro): se il messaggio non lo dice scegli il formato consumato più spesso, metti gli altri formati in "alternative" e abbassa la confidenza (massimo 0.75) SOLO se anche gli altri formati sono consumati spesso.
- "nome" = copia ESATTA del nome del prodotto scelto (serve a verificare l'indice); null se idx è null.
- idx null SOLO se nel catalogo non c'è nessun prodotto di quel tipo.
- "alternative": fino a 3 altri indici davvero plausibili, dal più probabile; [] se il prodotto è chiaro.
- "confidenza" 0..1: ≥0.9 solo se un collega esperto non avrebbe dubbi.
- "termine": il nome del prodotto come scritto nel messaggio, senza la quantità.
- "testo": la porzione originale del messaggio da cui viene la voce.`;

const SCHEMA_COMPRENDI = {
  type: "object",
  additionalProperties: false,
  required: ["voci", "ignorate"],
  properties: {
    voci: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["testo", "termine", "qta", "quantita_dubbia", "idx", "nome", "alternative", "confidenza"],
        properties: {
          testo: { type: "string" },
          termine: { type: "string" },
          qta: { type: "number" },
          quantita_dubbia: { type: "boolean" },
          idx: { anyOf: [{ type: "integer" }, { type: "null" }] },
          nome: { anyOf: [{ type: "string" }, { type: "null" }] },
          alternative: { type: "array", items: { type: "integer" } },
          confidenza: { type: "number" },
        },
      },
    },
    ignorate: { type: "array", items: { type: "string" } },
  },
} as const;

/**
 * Capisce un messaggio di consumi e abbina le voci al catalogo.
 * Senza AI (o se l'AI fallisce) ripiega sul parser a regole + abbinaRighe.
 */
export async function comprendiMessaggio(
  testo: string,
  parseRegole: (t: string) => { righe: RigaMessaggio[]; ignorate: string[] },
): Promise<{ righe: RigaCompresa[]; ignorate: string[]; aiAttiva: boolean; messaggioAI?: string }> {
  const ripiego = async (messaggio?: string) => {
    const p = parseRegole(testo);
    const out = await abbinaRighe(p.righe);
    return {
      righe: out.righe.map((r) => ({
        ...r,
        qtaDubbia: r.confezione,
        certo: !!r.productId && !r.confezione && (r.fonte === "alias" || (r.fonte === "diretto" && r.confidenza >= 1)),
      })),
      ignorate: p.ignorate,
      aiAttiva: out.aiAttiva,
      messaggioAI: messaggio ?? out.messaggioAI,
    };
  };
  if (!aiConfigurata()) return ripiego();

  const da = new Date(Date.now() - 120 * 24 * 3600 * 1000);
  const [prodotti, aliasRows, frequenti, ricordi] = await Promise.all([
    prisma.product.findMany({
      select: { id: true, prodotto: true, categoria: true, unita: true },
      orderBy: [{ prodotto: "asc" }, { id: "asc" }],
    }),
    prisma.alias.findMany({
      select: { termine: true, productId: true, usi: true },
      orderBy: [{ usi: "desc" }, { updatedAt: "desc" }],
    }),
    prisma.movimento.groupBy({
      by: ["productId"],
      where: { tipo: "SCARICO", createdAt: { gte: da } },
      _count: { _all: true },
      orderBy: { _count: { productId: "desc" } },
      take: 150,
    }),
    ricordiPerAI(),
  ]);
  if (prodotti.length === 0) return ripiego();

  const prodById = new Map(prodotti.map((p) => [p.id, p]));
  const idxById = new Map(prodotti.map((p, i) => [p.id, i]));
  const aliasEsatti = new Map(aliasRows.map((a) => [a.termine, a.productId]));
  const aliasChiave = new Map<string, string>();
  for (const a of aliasRows) {
    const k = chiaveTermine(a.termine);
    if (k && !aliasChiave.has(k)) aliasChiave.set(k, a.productId);
  }
  const indice = preparaIndice(prodotti);

  const catalogo = prodotti
    .map((p, i) => `${i + 1}\t${p.prodotto} | ${p.categoria}${p.unita ? ` | ${p.unita}` : ""}`)
    .join("\n");
  const piuUsati = frequenti.flatMap((f) => {
    const i = idxById.get(f.productId);
    return i === undefined ? [] : [`${i + 1}\t${prodotti[i].prodotto}\t(${f._count._all} volte)`];
  });
  const esempi = aliasRows
    .slice(0, 200)
    .flatMap((a) => (prodById.has(a.productId) ? [`"${a.termine}" → ${prodById.get(a.productId)!.prodotto}`] : []));

  type VoceAI = {
    testo?: string;
    termine?: string;
    qta?: number;
    quantita_dubbia?: boolean;
    idx?: number | null;
    nome?: string | null;
    alternative?: number[];
    confidenza?: number;
  };
  let voci: VoceAI[];
  let ignorate: string[];
  try {
    const out = await generaJSON({
      uso: "scan", // modello migliore: capire bene vale più di qualche centesimo
      system: SYSTEM_COMPRENDI,
      contestoStabile: `CATALOGO:\n${catalogo}`,
      parti: [
        {
          tipo: "testo",
          testo:
            (piuUsati.length ? `PRODOTTI CONSUMATI PIÙ SPESSO (indice<TAB>prodotto<TAB>scarichi negli ultimi 4 mesi):\n${piuUsati.join("\n")}\n\n` : "") +
            (esempi.length ? `SOPRANNOMI GIÀ CONFERMATI DAI RAGAZZI:\n${esempi.join("\n")}\n\n` : "") +
            ricordi +
            `MESSAGGIO:\n"""\n${testo}\n"""`,
        },
      ],
      schema: SCHEMA_COMPRENDI as unknown as Record<string, unknown>,
      nomeSchema: "consumi",
      maxTokens: Math.min(16000, 1500 + testo.length * 3),
      sforzo: "low",
    });
    if (out.esito !== "ok") throw new Error("risposta AI non utilizzabile");
    const parsed = JSON.parse(out.testo) as { voci?: VoceAI[]; ignorate?: string[] };
    voci = (parsed.voci ?? []).slice(0, 150);
    ignorate = (parsed.ignorate ?? []).filter((x) => typeof x === "string" && x.trim()).slice(0, 20);
  } catch (e) {
    console.error("consumi comprensione AI error", e);
    return ripiego(`${aiErrorMessage(e).message} Ho usato la lettura semplice.`);
  }

  const valido = (x: unknown): x is number => typeof x === "number" && Number.isInteger(x) && x >= 1 && x <= prodotti.length;
  const perNome = new Map(prodotti.map((p, k) => [normalizzaTermine(p.prodotto), k + 1]));
  const verifica = (idx: unknown, nome: string | null | undefined): number | null => {
    const n = normalizzaTermine(nome ?? "");
    if (!n) return null;
    if (valido(idx) && normalizzaTermine(prodotti[idx - 1].prodotto) === n) return idx;
    return perNome.get(n) ?? null;
  };

  const righe: RigaCompresa[] = [];
  for (const v of voci) {
    const termine = String(v.termine ?? "").trim().slice(0, 120);
    const qta = Math.round(Number(v.qta) * 100) / 100;
    if (!termine || !Number.isFinite(qta) || qta <= 0) continue;
    const pul = pulisciTermine(termine);
    const qtaDubbia = !!v.quantita_dubbia || pul.multiplo;
    const r: RigaCompresa = {
      termine,
      qta,
      raw: String(v.testo ?? termine).slice(0, 200),
      productId: null,
      prodotto: null,
      categoria: null,
      confidenza: 0,
      fonte: "nessuno",
      alternative: [],
      confezione: pul.multiplo,
      certo: false,
      qtaDubbia,
    };
    const assegna = (id: string, conf: number, fonte: Fonte) => {
      const p = prodById.get(id);
      if (!p) return;
      r.productId = p.id;
      r.prodotto = p.prodotto;
      r.categoria = p.categoria;
      r.confidenza = conf;
      r.fonte = fonte;
    };
    const altAI = (v.alternative ?? []).filter(valido).slice(0, 3).map((k) => prodotti[k - 1].id);

    // 1) memoria dei ragazzi: vince sempre
    const pidAlias = aliasEsatti.get(normalizzaTermine(termine)) ?? aliasChiave.get(chiaveTermine(termine));
    const idxAI = verifica(v.idx, v.nome);
    const idAI = idxAI ? prodotti[idxAI - 1].id : null;
    const loc = abbinaLocale(pul.pulito, indice);
    const unico = articoloUnificato(termine);
    const pUnico = unico ? trovaUnificato(prodotti, unico) : undefined;
    if (pUnico) {
      // articolo unico per scelta del titolare (es. qualunque Coca Cola)
      assegna(pUnico.id, 1, "alias");
      r.certo = true;
    } else if (pidAlias && prodById.has(pidAlias)) {
      assegna(pidAlias, 1, "alias");
      r.certo = true;
    } else if (loc && loc.score >= 1) {
      // nome identico a un solo articolo
      assegna(loc.productId, 1, "diretto");
      r.certo = true;
    } else if (idAI) {
      const conf = Math.min(1, Math.max(0, Number(v.confidenza) || 0));
      assegna(idAI, conf, "ai");
      // Certo solo se l'AI è sicura E un segnale indipendente concorda:
      //  - il confronto dei nomi trova proprio quel prodotto come unico candidato, oppure
      //  - è un prodotto che il locale scarica davvero (o già confermato dai ragazzi)
      //    e nessuna alternativa proposta è anch'essa di uso comune.
      // Il titolare vuole che il bot decida da solo: la scelta più probabile
      // dell'AI si scarica (resta annullabile). Si chiede solo se l'AI stessa
      // non ha quasi nessuna idea.
      r.certo = conf >= 0.4;
    } else if (loc) {
      // l'AI non ha trovato nulla ma il nome porta a un solo articolo
      assegna(loc.productId, loc.score, "diretto");
      r.certo = true;
    }
    r.alternative = altAI.filter((id) => id !== r.productId);
    righe.push(r);
  }
  // una voce già capita non va anche tra le "non capite"
  const giaCapite = new Set(righe.flatMap((r) => [normalizzaTermine(r.raw), normalizzaTermine(r.termine)]));
  const nonCapite = ignorate.filter((t) => {
    const n = normalizzaTermine(t);
    return n && !giaCapite.has(n) && ![...giaCapite].some((g) => g && (n.includes(g) || g.includes(n)));
  });
  return { righe, ignorate: nonCapite, aiAttiva: true };
}
