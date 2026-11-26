// Lettura e normalizzazione dei documenti d'acquisto (bolle, DDT, fatture).
// Contiene: schema/prompt per l'AI, parser deterministico della fattura
// elettronica XML (FatturaPA, gratis e preciso), conversione dei fogli Excel in
// testo e i controlli di coerenza sui numeri estratti.
// L'abbinamento agli articoli del magazzino è in `abbina-bolla.ts`.

import { normalizzaTermine } from "@/lib/consumi";

// Il locale è il CLIENTE: mai come fornitore né come prodotto.
const CLIENTE = ["MORNINBAR", "MORNIN BAR", "PIANO B"];

export type RigaEstratta = {
  descrizione: string; // nome ripulito (per un eventuale articolo nuovo)
  testoOriginale: string | null; // descrizione come stampata (per riconoscerla la volta dopo)
  codice: string | null; // codice articolo del fornitore
  categoria: string; // macro-categoria del magazzino (CUCINA, VINI, ...)
  tipologia: string | null; // sottocategoria (Gin, Rosso, Salumi, ...)
  um: string | null;
  quantita: number;
  prezzoUnit: number; // netto IVA, per unità del documento
  ivaRate: number;
  pezziPerConfezione: number | null; // es. "CT 6x75cl" → 6
  fornitore: string | null;
  dubbia: boolean;
  nota: string | null;
};

export type DocumentoEstratto = {
  numero: string | null;
  fornitore: string | null;
  data: string | null; // YYYY-MM-DD
  tipoDocumento: string;
  totaleImponibile: number | null;
  righe: RigaEstratta[];
  avvisi: string[];
};

/** Categorie del magazzino: macro-categoria → sottocategorie in uso. */
export type Tassonomia = Map<string, string[]>;

// --- Schema JSON per l'output strutturato dell'AI ---------------------------

const nullable = (t: string) => ({ anyOf: [{ type: t }, { type: "null" }] });

export const BOLLA_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["numero", "fornitore", "data", "tipoDocumento", "totaleImponibile", "righe", "note"],
  properties: {
    numero: nullable("string"),
    fornitore: nullable("string"),
    data: nullable("string"),
    tipoDocumento: {
      type: "string",
      enum: ["ddt", "fattura", "scontrino", "buono_manuale", "altro"],
    },
    totaleImponibile: nullable("number"),
    note: nullable("string"),
    righe: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: [
          "codice",
          "testoOriginale",
          "descrizione",
          "categoria",
          "sottocategoria",
          "um",
          "quantita",
          "pezziPerConfezione",
          "prezzoUnit",
          "importoRiga",
          "ivaRate",
          "dubbia",
          "nota",
        ],
        properties: {
          codice: nullable("string"),
          testoOriginale: { type: "string" },
          descrizione: { type: "string" },
          categoria: { type: "string" },
          sottocategoria: nullable("string"),
          um: nullable("string"),
          quantita: { type: "number" },
          pezziPerConfezione: nullable("number"),
          prezzoUnit: nullable("number"),
          importoRiga: nullable("number"),
          ivaRate: nullable("number"),
          dubbia: { type: "boolean" },
          nota: nullable("string"),
        },
      },
    },
  },
} as const;

// Prompt STATICO (identico a ogni richiesta → sfrutta il prompt caching).
// Le parti variabili (categorie del magazzino) vanno nel messaggio utente.
export const SYSTEM_BOLLA = `Sei un assistente esperto nella lettura di documenti commerciali italiani ricevuti da un bar/ristorante: bolle di consegna, DDT, fatture, scontrini, buoni di consegna SCRITTI A MANO, fogli Excel/CSV dei fornitori. Estrai i dati nello schema richiesto.

REGOLE GENERALI
- Non inventare mai righe, quantità o prezzi. Se un valore non è leggibile usa null (per i numeri opzionali) e metti dubbia=true con una nota breve su cosa non si legge.
- Usa il punto come separatore decimale. Le quantità possono avere decimali (es. 2,5 kg → 2.5). Attenzione al separatore delle migliaia: "1.250,00" = 1250.
- Se ricevi più immagini/pagine sono lo STESSO documento: unisci le righe in un unico elenco senza duplicarle (le righe ripetute in fondo a una pagina e all'inizio della successiva sono la stessa riga). Se una fattura raggruppa più DDT, le righe uguali di DDT diversi sono righe distinte: tienile tutte.
- Le foto sono spesso ruotate (90°/180°/270°), storte, ombreggiate o con riflessi: leggi comunque il testo in qualsiasi orientamento.
- Estrai TUTTE le righe di merce, anche se sono tante: non riassumere e non fermarti a metà.

CHI È IL FORNITORE
- È il MITTENTE / "Cedente/prestatore": ragione sociale in intestazione, logo o timbro. Il DESTINATARIO ("Cessionario/committente", "Spett.le", "A:", "Destinazione merce") è il bar e NON è il fornitore: ignora ${CLIENTE.map((c) => `"${c}"`).join(", ")} e i relativi indirizzi (Altamura, Piazza Duomo, Viale Regina Margherita). Mai creare righe da questi dati.
- Riporta la ragione sociale completa come stampata (es. "Monitillo Drinks Center S.r.l."). Se il documento non riporta un fornitore (tipico dei buoni a mano) usa null.

TIPI DI DOCUMENTO
1. DDT / fattura stampata: colonne tipiche Codice | Descrizione | Lotto | U.M. (PZ, CT, CF, BT, BAL, KG, LT, NR) | Quantità | Prezzo | Sconti | Importo | Cod.IVA.
2. Buono di consegna SCRITTO A MANO (tipoDocumento="buono_manuale"): righe tipo "6 KG olive verdi 6x6,00 = 36,00", formato quantità × prezzo = totale, di solito SENZA IVA e senza fornitore stampato. Ambiguità frequenti nella grafia a mano: 1/7, 4/9, 0/6, 5/S, virgola/punto, "x" usata come moltiplicazione. Ricontrolla sempre che quantità × prezzo = importo: se i tre numeri sono coerenti sei quasi certo della lettura; se non lo sono, scegli la lettura che li rende coerenti, oppure segna dubbia=true.
3. Fattura elettronica PDF (fattureincloud, ecc.): blocchi "Cedente/prestatore" e "Cessionario/committente".
4. Foglio Excel/CSV di listino o conferma d'ordine: ogni riga con prodotto e quantità è una riga; ignora intestazioni, righe vuote e totali.

CAMPI DI OGNI RIGA
- codice = codice articolo del fornitore (colonna Codice/Cod.Art.), esattamente come stampato; null se assente. Non è il lotto né il codice IVA.
- testoOriginale = la descrizione ESATTAMENTE come stampata (stesse abbreviazioni, maiuscole, formati), senza codice e senza lotto. Serve a riconoscere l'articolo alla prossima bolla.
- descrizione = nome dell'articolo ripulito e leggibile, come lo scriverebbe un barista nel magazzino: marca/produttore + prodotto + variante + formato, abbreviazioni sciolte quando sei sicuro (es. "COCA COLA ZERO VETRO CL.33 X24" → "Coca Cola Zero vetro 33 cl"; "J.SELOSSE ROSE'CHAMPAGNE GRAND CRU L0,75" → "Jacques Selosse Rosé Champagne Grand Cru 0,75 L"). Mantieni l'annata dei vini.
- quantita = numero di unità acquistate nell'unità di misura della riga (es. 4 cartoni → 4; 12 bottiglie → 12). In "um" l'unità scritta (PZ, CT, KG, BT, LT...). NON convertire i colli in pezzi.
- pezziPerConfezione = quanti pezzi contiene UNA unità della riga, se il documento lo dice chiaramente (es. um CT e descrizione "6x75cl" → 6; "X24" su un cartone → 24; colonna "Pezzi/Colli"). Se l'unità è già il pezzo o non è indicato: null.
- prezzoUnit = prezzo unitario NETTO (imponibile, senza IVA) PER LA STESSA UNITÀ della quantità. Se c'è uno sconto % o in valore sul prezzo, applicalo per ottenere il netto effettivo; ignora gli "sconti merce" (omaggi).
- importoRiga = importo netto della riga così come stampato (colonna Importo/Totale), se presente. Serve a verificare prezzo e quantità: riportalo sempre quando c'è.
- Se manca il prezzo unitario ma ci sono importo e quantità: prezzoUnit = importoRiga / quantita.
- ivaRate = aliquota della riga (0, 4, 5, 10 o 22). Spesso la riga ha solo un CODICE IVA da mettere in corrispondenza con la tabella riepilogo in fondo: usa l'aliquota %. Se non determinabile, stima: alcolici, bevande, detersivi, carta e plastica 22; alimentari trasformati, surgelati, salumi, latticini, pane, caffè 10; ortofrutta fresca, latte fresco, olio 4; se il documento è un buono a mano senza IVA stima dalla merce.
- categoria / sottocategoria: scegli dall'elenco CATEGORIE DEL MAGAZZINO nel messaggio (macro-categoria esattamente come scritta, sottocategoria tra quelle elencate per quella macro). Solo se nessuna sottocategoria va bene, proponine una nuova breve.
- totaleImponibile (documento) = imponibile totale (somma delle righe prima dell'IVA) se stampato, altrimenti null. Serve a controllare di non aver perso righe.

DA ESCLUDERE SEMPRE (non sono articoli)
- Accisa, imposte, bolli, contributo CONAI/ambientale, cauzioni/vuoti, spese di trasporto/incasso/imballo addebitate, arrotondamenti, sconti/abbuoni separati, resi e note di credito (righe con importo negativo).
- Sotto-intestazioni tipo "DDT n. … del …", totali, imponibili, riepiloghi IVA, IBAN, condizioni di pagamento e di vendita.

CAMPO "note" (a livello documento): usalo solo per segnalare problemi concreti (pagina tagliata, parte illeggibile, documento che sembra una nota di credito, più documenti diversi nella stessa foto). Altrimenti null.`;

/** Testo con le categorie del magazzino, da mettere nel messaggio per l'AI. */
export function descriviTassonomia(t: Tassonomia): string {
  if (t.size === 0) return "";
  const righe = [...t.entries()].map(([macro, subs]) => `- ${macro}: ${subs.length ? subs.join(", ") : "(nessuna sottocategoria)"}`);
  return `CATEGORIE DEL MAGAZZINO (macro-categoria: sottocategorie):\n${righe.join("\n")}`;
}

// --- Normalizzazione e controlli di coerenza --------------------------------

const ESCLUDI =
  /^(accisa|conai|contributo|cauzione|vuoti?\b|spese\b|trasporto|spedizione|bollo|arrotondament|sconto\b|abbuono|totale\b|imponibile|iva\b|ddt\b|rif\.?\s*amm|reso\b|resi\b|nota di credito)/i;

const IVA_VALIDE = [0, 4, 5, 10, 22];

export function num(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  let s = String(v).replace(/[\s€]/g, "");
  // "1.250,50" → 1250.50 ; "1,5" → 1.5 ; "1.5" → 1.5
  if (s.includes(",") && s.includes(".")) s = s.replace(/\./g, "").replace(",", ".");
  else s = s.replace(",", ".");
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

function txt(v: unknown, max = 200): string | null {
  if (v === null || v === undefined) return null;
  const s = String(v).replace(/\s+/g, " ").trim().slice(0, max);
  return s || null;
}

/**
 * Categoria "probabile" dalla descrizione, per i documenti letti senza AI.
 * Restituisce macro-categoria e sottocategoria del magazzino.
 */
export function indovinaCategoria(desc: string): { categoria: string; tipologia: string | null } {
  const d = desc.toLowerCase();
  const regole: [RegExp, string, string | null][] = [
    [/\b(birra|lager|ipa|pils|weiss|stout|ale)\b/, "ALCOLICI", "Birra"],
    [/\bgin\b/, "ALCOLICI", "Gin"],
    [/\brum\b|\bron\b/, "ALCOLICI", "Rum"],
    [/\b(whisky|whiskey|bourbon|scotch)\b/, "ALCOLICI", "Whisky"],
    [/\bvodka\b/, "ALCOLICI", "Vodka"],
    [/\b(tequila|mezcal|sotol)\b/, "ALCOLICI", "Tequila e Mezcal"],
    [/\b(cognac|brandy|armagnac|calvados)\b/, "ALCOLICI", "Cognac e Brandy"],
    [/\bgrappa\b/, "ALCOLICI", "Grappa"],
    [/\bamaro\b/, "ALCOLICI", "Amari"],
    [/\b(liquore|limoncello|amaretto|sambuca|chartreuse|maraschino)\b/, "ALCOLICI", "Liquori"],
    [/\b(vermouth|vermut|aperol|campari|bitter|spritz|aperitivo)\b/, "ALCOLICI", "Aperitivi"],
    [/\b(champagne)\b/, "VINI", "Champagne"],
    [/\b(prosecco|spumante|franciacorta|metodo classico|trento doc|brut|extra brut|pas dose|cremant)\b/, "VINI", "Bollicine"],
    [/\b(rosato|ros[eé]|cerasuolo)(?![a-z])/, "VINI", "Rosato"],
    [/\b(vino bianco|bianco|chardonnay|sauvignon|fiano|greco|falanghina|riesling|vermentino|chablis|sancerre)\b/, "VINI", "Bianco"],
    [/\b(vino|rosso|primitivo|negroamaro|merlot|nebbiolo|barolo|barbaresco|sangiovese|chianti|aglianico|pinot noir|bourgogne)\b/, "VINI", "Rosso"],
    [/\b(tonica|tonic|ginger|soda|mixer)\b/, "BEVANDE", "Toniche e mixer"],
    [/\b(acqua|naturale|frizzante)\b/, "BEVANDE", "Acqua"],
    [/\b(succo|succhi|nettare|spremuta)\b/, "BEVANDE", "Succhi"],
    [/\b(coca|cola|fanta|sprite|aranciata|limonata|chinotto|bibita|lemonsoda|redbull|red bull|schweppes)\b/, "BEVANDE", "Bibite gassate"],
    [/\b(sciroppo|topping)\b/, "BEVANDE", "Sciroppi e topping"],
    [/\b(caff[eè]|espresso|cialde|capsule)(?![a-z])/, "CAFFETTERIA", "Caffe"],
    [/\b(zucchero|dolcificante|stevia)\b/, "CAFFETTERIA", "Zucchero e dolcificanti"],
    [/\b(latte|panna)\b/, "CAFFETTERIA", "Latte e panna"],
    [/\b(t[eè]|tisana|infuso)(?![a-z])/, "CAFFETTERIA", "The e tisane"],
    [/\b(olive|sottaceti|capperi)\b/, "STRUZZICHERIA", "Olive e sottaceti"],
    [/\b(arachidi|mandorle|pistacchi|anacardi|noccioline|frutta secca)\b/, "STRUZZICHERIA", "Frutta secca"],
    [/\b(patatine|chips|tarallini|taralli|snack|crackers)\b/, "STRUZZICHERIA", "Snack"],
    [/\b(detersiv|sgrassat|igienizz|candeggina|sapone|brillantante|anticalcare)/, "CARTOPLASTICA", "Detersivi e pulizia"],
    [/\b(tovagli|carta|rotolo|bobina|asciugamani)/, "CARTOPLASTICA", "Carta e tovaglioli"],
    [/\b(sacchett|sacchi|buste|shopper)/, "CARTOPLASTICA", "Sacchetti e buste"],
    [/\b(guanti|cuffie)\b/, "CARTOPLASTICA", "Guanti e monouso"],
    [/\b(pellicola|alluminio)\b/, "CARTOPLASTICA", "Alluminio e pellicole"],
    [/\b(cannucce|posate|forchett|cucchiai|palette)/, "CARTOPLASTICA", "Cannucce e posate"],
    [/\b(bicchier|calic|coppette)/, "CARTOPLASTICA", "Bicchieri e calici"],
    [/\b(vaschett|contenitor|asporto|coperchi)/, "CARTOPLASTICA", "Contenitori e asporto"],
    [/\b(prosciutto|salame|mortadella|speck|bresaola|capocollo|salumi|pancetta|guanciale)\b/, "CUCINA", "Salumi"],
    [/\b(mozzarella|burrata|stracciatella|formaggio|parmigiano|grana|pecorino|ricotta|fior di latte|provola|scamorza|burro)\b/, "CUCINA", "Latticini e formaggi"],
    [/\b(surgelat|congelat)/, "CUCINA", "Surgelati"],
    [/\b(pane|panini|cornetti|croissant|focaccia|friselle)\b/, "CUCINA", "Pane e prodotti da forno"],
    [/\b(pomodor|limoni?|arance|insalata|rucola|zucchine|melanzane|patate|cipoll|aglio|frutta|verdura|basilico|menta|lime|fragole)\b/, "CUCINA", "Ortofrutta"],
    [/\b(olio|aceto)\b/, "CUCINA", "Olio e aceto"],
    [/\b(pasta|riso|farro|orzo)\b/, "CUCINA", "Pasta e cereali"],
    [/\b(uova|uovo)\b/, "CUCINA", "Uova"],
  ];
  for (const [re, cat, sub] of regole) if (re.test(d)) return { categoria: cat, tipologia: sub };
  return { categoria: "CUCINA", tipologia: null };
}

function ivaDefault(categoria: string, tipologia: string | null): number {
  if (/^cucina$/i.test(categoria)) return tipologia && /ortofrutta|olio/i.test(tipologia) ? 4 : 10;
  if (/^(caffetteria|struzzicheria)$/i.test(categoria)) return 10;
  return 22;
}

/**
 * Riporta categoria/sottocategoria a quelle del magazzino: stessa macro con
 * grafia canonica; se l'AI ha messo una sottocategoria al posto della macro
 * (es. "Gin") la ricolloca (ALCOLICI / Gin); altrimenti indovina dalla descrizione.
 */
export function allineaCategoria(
  categoria: string | null,
  sottocategoria: string | null,
  descrizione: string,
  tassonomia: Tassonomia,
): { categoria: string; tipologia: string | null } {
  const macroPer = new Map([...tassonomia.keys()].map((m) => [normalizzaTermine(m), m]));
  const subPer = new Map<string, { macro: string; sub: string }>();
  for (const [m, subs] of tassonomia) for (const s of subs) subPer.set(normalizzaTermine(s), { macro: m, sub: s });

  const c = normalizzaTermine(categoria ?? "");
  const s = normalizzaTermine(sottocategoria ?? "");
  const pulisciSub = (x: string | null) => (x ? x.charAt(0).toUpperCase() + x.slice(1) : null);

  const macro = macroPer.get(c);
  if (macro) {
    const sub = (tassonomia.get(macro) ?? []).find((x) => normalizzaTermine(x) === s);
    return { categoria: macro, tipologia: sub ?? (s ? pulisciSub(txt(sottocategoria, 40)) : null) };
  }
  const comeSub = subPer.get(c) ?? subPer.get(s);
  if (comeSub) return { categoria: comeSub.macro, tipologia: comeSub.sub };

  const ipotesi = indovinaCategoria(descrizione);
  // magazzino vuoto o con categorie diverse: usa comunque l'ipotesi
  return {
    categoria: macroPer.get(normalizzaTermine(ipotesi.categoria)) ?? ipotesi.categoria,
    tipologia: ipotesi.tipologia,
  };
}

type RigaGrezza = {
  codice?: unknown;
  testoOriginale?: unknown;
  descrizione?: unknown;
  categoria?: unknown;
  sottocategoria?: unknown;
  um?: unknown;
  quantita?: unknown;
  pezziPerConfezione?: unknown;
  prezzoUnit?: unknown;
  importoRiga?: unknown;
  ivaRate?: unknown;
  fornitore?: unknown;
  dubbia?: unknown;
  nota?: unknown;
};

type DocGrezzo = {
  numero?: unknown;
  fornitore?: unknown;
  data?: unknown;
  tipoDocumento?: unknown;
  totaleImponibile?: unknown;
  note?: unknown;
  righe?: unknown;
};

/**
 * Pulisce l'output (dell'AI o dei parser deterministici): scarta righe non
 * valide, recupera i prezzi mancanti, verifica quantità × prezzo = importo e la
 * somma delle righe contro l'imponibile, e produce gli avvisi per l'utente.
 */
export function normalizzaDocumento(
  grezzo: DocGrezzo,
  tassonomia: Tassonomia = new Map(),
): DocumentoEstratto {
  const avvisi: string[] = [];
  const fornitoreDoc = txt(grezzo.fornitore, 120);
  const clienteRe = new RegExp(CLIENTE.map((c) => c.replace(/\s/g, "\\s*")).join("|"), "i");
  const fornitore = fornitoreDoc && !clienteRe.test(fornitoreDoc) ? fornitoreDoc : null;
  if (fornitoreDoc && !fornitore)
    avvisi.push("Il fornitore letto era il nome del locale: l'ho lasciato vuoto.");

  // data (accetta anche 05/11/2026)
  let data: string | null = null;
  const dRaw = txt(grezzo.data, 30);
  if (dRaw) {
    const iso = dRaw.match(/^(\d{4})-(\d{2})-(\d{2})/);
    const it = dRaw.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})/);
    const ymd = iso
      ? `${iso[1]}-${iso[2]}-${iso[3]}`
      : it
        ? `${it[3].length === 2 ? `20${it[3]}` : it[3]}-${it[2].padStart(2, "0")}-${it[1].padStart(2, "0")}`
        : null;
    const d = ymd ? new Date(`${ymd}T12:00:00Z`) : null;
    if (ymd && d && !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === ymd) {
      const adesso = Date.now();
      if (d.getTime() > adesso + 2 * 86400_000)
        avvisi.push(`La data letta (${ymd}) è nel futuro: controllala.`);
      else if (d.getTime() < adesso - 2 * 365 * 86400_000)
        avvisi.push(`La data letta (${ymd}) è vecchia di oltre 2 anni: controllala.`);
      data = ymd;
    }
  }

  const righe: RigaEstratta[] = [];
  const viste = new Set<string>();
  let scartate = 0;
  const lista = Array.isArray(grezzo.righe) ? (grezzo.righe as RigaGrezza[]) : [];

  for (const r of lista.slice(0, 300)) {
    const testoOriginale = txt(r.testoOriginale, 200);
    const descrizione = txt(r.descrizione, 160) ?? (testoOriginale ? testoOriginale.slice(0, 160) : null);
    const quantita = num(r.quantita);
    if (!descrizione || quantita === null || quantita <= 0) {
      if (descrizione) scartate++;
      continue;
    }
    if (ESCLUDI.test(descrizione) || (testoOriginale && ESCLUDI.test(testoOriginale))) continue;
    if (clienteRe.test(descrizione)) continue;

    let dubbia = r.dubbia === true;
    const note: string[] = [];
    const notaAI = txt(r.nota, 160);
    if (notaAI) note.push(notaAI);

    let prezzo = num(r.prezzoUnit);
    const importo = num(r.importoRiga);
    if (importo !== null && importo < 0) continue; // resi / note di credito

    if ((prezzo === null || prezzo <= 0) && importo !== null && importo > 0) {
      prezzo = importo / quantita;
    } else if (prezzo !== null && prezzo > 0 && importo !== null && importo > 0) {
      const atteso = prezzo * quantita;
      const scarto = Math.abs(atteso - importo);
      if (scarto > Math.max(0.06, importo * 0.03)) {
        // Con uno sconto riga l'importo stampato è il netto reale: più affidabile.
        prezzo = importo / quantita;
        dubbia = true;
        note.push("Quantità × prezzo non tornava con l'importo: prezzo ricalcolato dall'importo, controlla.");
      }
    }
    if (prezzo === null || prezzo < 0) {
      prezzo = 0;
      dubbia = true;
      note.push("Prezzo non leggibile.");
    }
    if (prezzo > 5000 || quantita > 5000) {
      dubbia = true;
      note.push("Valore insolitamente alto: controlla.");
    }

    const { categoria, tipologia } = allineaCategoria(
      txt(r.categoria, 40),
      txt(r.sottocategoria, 40),
      descrizione,
      tassonomia,
    );
    let iva = num(r.ivaRate);
    if (iva === null || !IVA_VALIDE.includes(iva)) iva = ivaDefault(categoria, tipologia);

    const pz = num(r.pezziPerConfezione);

    // riga identica già vista (stessa descrizione, quantità e prezzo) → probabile doppione
    const chiave = `${normalizzaTermine(testoOriginale ?? descrizione)}|${quantita}|${prezzo.toFixed(2)}`;
    if (viste.has(chiave)) {
      dubbia = true;
      note.push("Riga identica a un'altra: forse è un doppione (o un altro DDT nella stessa fattura).");
    }
    viste.add(chiave);

    righe.push({
      descrizione,
      testoOriginale,
      codice: txt(r.codice, 40),
      categoria,
      tipologia,
      um: txt(r.um, 12)?.toUpperCase() ?? null,
      quantita: Math.round(quantita * 1000) / 1000,
      prezzoUnit: Math.round(prezzo * 10000) / 10000,
      ivaRate: iva,
      pezziPerConfezione: pz !== null && pz >= 2 && pz <= 500 ? Math.round(pz) : null,
      fornitore: txt(r.fornitore, 120) ?? fornitore,
      dubbia,
      nota: note.length ? note.join(" ").slice(0, 240) : null,
    });
  }

  if (scartate > 0)
    avvisi.push(`${scartate} righe scartate perché senza quantità valida.`);

  // Controllo: la somma delle righe deve tornare con l'imponibile del documento.
  const imponibile = num(grezzo.totaleImponibile);
  const noteDoc = txt(grezzo.note, 300);
  // se l'AI ha già spiegato la differenza (accise, spese escluse) non ripeto l'avviso generico
  const spiegato = !!noteDoc && /imponibile|accis|spese|trasporto|incasso/i.test(noteDoc);
  if (imponibile !== null && imponibile > 0 && righe.length > 0 && !spiegato) {
    const somma = righe.reduce((s, r) => s + r.quantita * r.prezzoUnit, 0);
    if (Math.abs(somma - imponibile) > Math.max(0.5, imponibile * 0.03))
      avvisi.push(
        `La somma delle righe (${somma.toFixed(2)} €) non corrisponde all'imponibile del documento (${imponibile.toFixed(2)} €): controlla se manca qualche riga o c'è un prezzo sbagliato.`,
      );
  }

  if (noteDoc) avvisi.push(noteDoc);
  if (righe.length === 0 && avvisi.length === 0)
    avvisi.push("Non ho trovato righe di prodotto in questo documento.");

  return {
    numero: txt(grezzo.numero, 40),
    fornitore,
    data,
    tipoDocumento: txt(grezzo.tipoDocumento, 20) ?? "altro",
    totaleImponibile: imponibile,
    righe,
    avvisi,
  };
}

// --- Fattura elettronica XML (FatturaPA) ------------------------------------
// Formato strutturato: si legge senza AI (gratis, istantaneo, preciso al centesimo).

function decodeXml(s: string): string {
  return s
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
    .replace(/&amp;/g, "&");
}

function tag(blocco: string, nome: string): string | null {
  const m = blocco.match(new RegExp(`<${nome}(?:\\s[^>]*)?>([\\s\\S]*?)</${nome}>`));
  return m ? decodeXml(m[1].trim()) : null;
}

/** Ritorna null se il testo non è una fattura elettronica leggibile. */
export function leggiFatturaXml(testo: string, tassonomia: Tassonomia = new Map()): DocumentoEstratto | null {
  // Supporta anche i .p7m (firmati): l'XML è incorporato in chiaro.
  const m = testo.match(/<([\w.-]+:)?FatturaElettronica[\s\S]*<\/([\w.-]+:)?FatturaElettronica>/);
  if (!m) return null;
  const xml = m[0].replace(/<(\/?)[\w.-]+:/g, "<$1");

  const cedente = (xml.match(/<CedentePrestatore>([\s\S]*?)<\/CedentePrestatore>/) ?? [])[1] ?? "";
  let fornitore = tag(cedente, "Denominazione");
  if (!fornitore) {
    const nome = tag(cedente, "Nome");
    const cognome = tag(cedente, "Cognome");
    fornitore = [nome, cognome].filter(Boolean).join(" ") || null;
  }

  const generali = (xml.match(/<DatiGeneraliDocumento>([\s\S]*?)<\/DatiGeneraliDocumento>/) ?? [])[1] ?? "";
  const tipo = tag(generali, "TipoDocumento");
  if (tipo === "TD04" || tipo === "TD05") {
    return {
      numero: tag(generali, "Numero"),
      fornitore,
      data: tag(generali, "Data"),
      tipoDocumento: "altro",
      totaleImponibile: null,
      righe: [],
      avvisi: ["Questa è una NOTA DI CREDITO/DEBITO: non carica merce in magazzino."],
    };
  }

  const righe: RigaGrezza[] = [];
  const linee = xml.match(/<DettaglioLinee>[\s\S]*?<\/DettaglioLinee>/g) ?? [];
  for (const l of linee) {
    const descrizione = tag(l, "Descrizione");
    const q = num(tag(l, "Quantita"));
    const unitario = num(tag(l, "PrezzoUnitario"));
    const totale = num(tag(l, "PrezzoTotale"));
    const iva = num(tag(l, "AliquotaIVA"));
    const quantita = q !== null && q > 0 ? q : totale !== null && totale > 0 ? 1 : null;
    if (!descrizione || quantita === null) continue;
    // Codice articolo del fornitore: <CodiceArticolo><CodiceValore>
    const codArt = (l.match(/<CodiceArticolo>([\s\S]*?)<\/CodiceArticolo>/) ?? [])[1];
    const ipotesi = indovinaCategoria(descrizione);
    righe.push({
      codice: codArt ? tag(codArt, "CodiceValore") : null,
      testoOriginale: descrizione,
      descrizione,
      um: tag(l, "UnitaMisura"),
      quantita,
      // Nell'XML il PrezzoTotale è già al netto degli sconti di riga: il netto
      // unitario effettivo è totale / quantità (lo sconto non è un'anomalia).
      // PrezzoTotale = 0 con prezzo unitario > 0: merce in omaggio, non a prezzo pieno.
      prezzoUnit: totale !== null && totale > 0 ? totale / quantita : totale === 0 ? 0 : unitario,
      // importo negativo (riga di sconto/abbuono) → normalizzaDocumento la scarta
      importoRiga: totale !== null && totale !== 0 ? totale : null,
      ivaRate: iva,
      categoria: ipotesi.categoria,
      sottocategoria: ipotesi.tipologia,
      dubbia: false,
      nota: null,
    });
  }

  // imponibile totale dal riepilogo IVA
  let imponibile = 0;
  for (const r of xml.match(/<DatiRiepilogo>[\s\S]*?<\/DatiRiepilogo>/g) ?? [])
    imponibile += num(tag(r, "ImponibileImporto")) ?? 0;

  return normalizzaDocumento(
    {
      numero: tag(generali, "Numero"),
      fornitore,
      data: tag(generali, "Data"),
      tipoDocumento: "fattura",
      totaleImponibile: imponibile > 0 ? imponibile : null,
      righe,
      note: null,
    },
    tassonomia,
  );
}

// --- Fogli Excel / CSV → testo per l'AI --------------------------------------

/** Converte un foglio (matrice di celle) in righe TSV compatte. */
export function foglioATesto(nome: string, dati: unknown[][]): string {
  const righe: string[] = [];
  for (const riga of dati.slice(0, 600)) {
    const celle = riga.slice(0, 40).map((c) => {
      if (c === null || c === undefined) return "";
      if (c instanceof Date) return c.toISOString().slice(0, 10);
      return String(c).replace(/[\t\r\n]+/g, " ").trim();
    });
    if (celle.every((c) => !c)) continue;
    // toglie le celle vuote in coda
    while (celle.length && !celle[celle.length - 1]) celle.pop();
    righe.push(celle.join("\t"));
  }
  return `### Foglio "${nome}"\n${righe.join("\n")}`;
}
