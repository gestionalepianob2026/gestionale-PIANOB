// Export CSV "completo" delle statistiche: un unico file con tante sezioni
// (riepilogo, ogni articolo, categorie, fornitori, andamento per giorno/settimana/
// mese/ora, riordino, scorte ferme, ammanchi, utenti, bolle e loro righe, ogni
// movimento, bot Telegram, soprannomi, qualità dei dati).
//
// Formato pensato per Excel in italiano: separatore ";", virgola decimale,
// BOM UTF-8, righe CRLF. Ogni sezione inizia con "### TITOLO".

import { prisma } from "@/lib/prisma";
import { caricaFornitori, chiaveFornitore, risolviFornitore } from "@/lib/fornitori";
import { normalizzaTermine } from "@/lib/consumi";
import { PERIODI, calcolaStatistiche, dowRoma, giornoRoma, type PeriodoKey } from "@/lib/statistiche";

const TZ = "Europe/Rome";
const GIORNO = 86_400_000;
const GIORNI_SETT = ["lunedì", "martedì", "mercoledì", "giovedì", "venerdì", "sabato", "domenica"];
const MESI = ["gennaio", "febbraio", "marzo", "aprile", "maggio", "giugno", "luglio", "agosto", "settembre", "ottobre", "novembre", "dicembre"];

// --- formattazione -----------------------------------------------------------
type Cella = string | number | boolean | Date | null | undefined;

const fmtDataOraRoma = new Intl.DateTimeFormat("it-IT", {
  timeZone: TZ,
  day: "2-digit",
  month: "2-digit",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});
const fmtDataRoma = new Intl.DateTimeFormat("it-IT", { timeZone: TZ, day: "2-digit", month: "2-digit", year: "numeric" });
const fmtOra = new Intl.DateTimeFormat("en-GB", { timeZone: TZ, hour: "2-digit", hour12: false });

function numero(n: number, dec = 2): string {
  if (!Number.isFinite(n)) return "";
  const r = Math.round(n * 10 ** dec) / 10 ** dec;
  return String(r).replace(".", ",");
}
function cella(v: Cella): string {
  if (v === null || v === undefined) return "";
  let s: string;
  if (typeof v === "number") s = numero(v, 4);
  else if (typeof v === "boolean") s = v ? "sì" : "no";
  else if (v instanceof Date) s = fmtDataOraRoma.format(v).replace(",", "");
  else s = v;
  // niente formule involontarie in Excel (=, +, -, @ all'inizio di un testo)
  if (typeof v === "string" && /^[=+\-@]/.test(s)) s = `'${s}`;
  return /[;"\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
const soloData = (d: Date | null | undefined) => (d ? fmtDataRoma.format(d) : "");
const oraRoma = (d: Date) => Number(fmtOra.format(d)) % 24;
const pct = (a: number, b: number) => (b > 0 ? (a / b) * 100 : null);
const variazione = (ora: number, prima: number) => (prima > 0 ? ((ora - prima) / prima) * 100 : null);

class Csv {
  private righe: string[] = [];
  sezione(titolo: string, descrizione: string, intestazioni: string[], dati: Cella[][]) {
    this.righe.push(cella(`### ${titolo}`));
    if (descrizione) this.righe.push(cella(descrizione));
    this.righe.push(intestazioni.map(cella).join(";"));
    if (dati.length === 0) this.righe.push(cella("(nessun dato)"));
    for (const r of dati) this.righe.push(r.map((v) => (typeof v === "number" ? numero(v) : cella(v))).join(";"));
    this.righe.push("");
  }
  testo() {
    return "﻿" + this.righe.join("\r\n");
  }
}

// --- origine di un movimento (dalle note) -----------------------------------
function origine(tipo: string, note: string | null): string {
  const n = note ?? "";
  if (/^Bolla/i.test(n)) return "Bolla";
  if (/^Telegram/i.test(n)) return "Bot Telegram";
  if (/^Da messaggio consumi/i.test(n)) return "Messaggio consumi (web)";
  if (/^Modifica manuale/i.test(n)) return "Modifica scheda articolo";
  if (tipo === "RETTIFICA") return "Conteggio inventario";
  return "Manuale";
}

type Acc = {
  caricoPz: number;
  caricoEur: number;
  nCarichi: number;
  consumoPz: number;
  consumoEur: number;
  nScarichi: number;
  consumoPrecPz: number;
  consumoPrecEur: number;
  rettMenoPz: number;
  rettMenoEur: number;
  rettPiuPz: number;
  rettPiuEur: number;
  telegramPz: number;
  consumo60: number;
  nMovimenti: number;
  primo: Date | null;
  ultimoCarico: Date | null;
  ultimoScarico: Date | null;
};
const nuovoAcc = (): Acc => ({
  caricoPz: 0,
  caricoEur: 0,
  nCarichi: 0,
  consumoPz: 0,
  consumoEur: 0,
  nScarichi: 0,
  consumoPrecPz: 0,
  consumoPrecEur: 0,
  rettMenoPz: 0,
  rettMenoEur: 0,
  rettPiuPz: 0,
  rettPiuEur: 0,
  telegramPz: 0,
  consumo60: 0,
  nMovimenti: 0,
  primo: null,
  ultimoCarico: null,
  ultimoScarico: null,
});

export async function generaCsvStatistiche(periodo: PeriodoKey, autore: string): Promise<{ nome: string; testo: string }> {
  const now = new Date();
  const cfg = PERIODI.find((p) => p.key === periodo) ?? PERIODI[1];

  // dati: per "Tutto" lo storico completo, altrimenti periodo + precedente + 120 gg
  const daQuando = cfg.giorni === null ? null : new Date(now.getTime() - Math.max(cfg.giorni * 2, 120) * GIORNO);
  const [products, movimenti, bolle, utenti, alias, memorie, fornitori, tgMessaggi, tgChat] = await Promise.all([
    prisma.product.findMany({ orderBy: [{ categoria: "asc" }, { prodotto: "asc" }] }),
    prisma.movimento.findMany({
      where: daQuando ? { createdAt: { gte: daQuando } } : undefined,
      orderBy: { createdAt: "asc" },
      include: { user: { select: { name: true } } },
    }),
    prisma.bolla.findMany({ orderBy: { createdAt: "asc" }, include: { user: { select: { name: true } }, _count: { select: { products: true } } } }),
    prisma.user.findMany({ select: { id: true, name: true, email: true, role: true, createdAt: true } }),
    prisma.alias.findMany({ include: { product: { select: { prodotto: true } } }, orderBy: { usi: "desc" } }),
    prisma.abbinamentoBolla.groupBy({ by: ["productId"], _count: { _all: true } }),
    caricaFornitori(prisma),
    prisma.telegramMessaggio.findMany({
      where: daQuando ? { createdAt: { gte: daQuando } } : undefined,
      include: { righe: true },
      orderBy: { createdAt: "asc" },
    }),
    prisma.telegramChat.findMany(),
  ]);

  const s = calcolaStatistiche({ products, movimenti, bolle, fornitori, periodo, now });
  const giorni = s.periodo.giorni;
  const inizio = new Date(now.getTime() - giorni * GIORNO);
  const inizioPrec = new Date(inizio.getTime() - giorni * GIORNO);
  const t60 = now.getTime() - 60 * GIORNO;
  const nelPeriodo = (d: Date) => d.getTime() >= inizio.getTime();
  const nelPrec = (d: Date) => cfg.giorni !== null && d.getTime() >= inizioPrec.getTime() && d.getTime() < inizio.getTime();
  const prodById = new Map(products.map((p) => [p.id, p]));
  const fornitoreDi = (f: string | null) => risolviFornitore(fornitori, f) ?? "Senza fornitore";

  // --- accumuli per articolo e per tempo ------------------------------------
  const acc = new Map<string, Acc>();
  const perGiorno = new Map<string, { consPz: number; consEur: number; carPz: number; carEur: number; rettEur: number; nMov: number; nScarichi: number }>();
  const perOra = Array.from({ length: 24 }, () => ({ pz: 0, eur: 0, n: 0 }));
  const perDow = Array.from({ length: 7 }, () => ({ pz: 0, eur: 0, n: 0, giorniConDati: new Set<string>() }));
  const perUtente = new Map<string, { nome: string; scarichi: number; scarichiPz: number; scarichiEur: number; carichi: number; carichiPz: number; rettifiche: number; rettEur: number; ultimo: Date | null }>();
  const perOrigine = new Map<string, { n: number; pz: number; eur: number }>();
  const movimentiPeriodo: typeof movimenti = [];

  for (const m of movimenti) {
    const p = prodById.get(m.productId);
    if (!p) continue;
    const a = acc.get(p.id) ?? nuovoAcc();
    acc.set(p.id, a);
    const prezzo = p.prezzoUnit || 0;
    const uscita = m.tipo === "SCARICO" ? m.quantita : Math.max(0, m.qtaPrima - m.qtaDopo);
    const entrata = m.tipo === "CARICO" ? m.quantita : m.tipo === "RETTIFICA" ? Math.max(0, m.qtaDopo - m.qtaPrima) : 0;
    a.nMovimenti++;
    if (!a.primo || m.createdAt < a.primo) a.primo = m.createdAt;
    if (m.tipo === "CARICO" && (!a.ultimoCarico || m.createdAt > a.ultimoCarico)) a.ultimoCarico = m.createdAt;
    if (m.tipo === "SCARICO") {
      if (!a.ultimoScarico || m.createdAt > a.ultimoScarico) a.ultimoScarico = m.createdAt;
      if (m.createdAt.getTime() >= t60) a.consumo60 += uscita;
    }
    if (nelPrec(m.createdAt) && m.tipo === "SCARICO") {
      a.consumoPrecPz += uscita;
      a.consumoPrecEur += uscita * prezzo;
    }
    if (!nelPeriodo(m.createdAt)) continue;

    movimentiPeriodo.push(m);
    const g = giornoRoma(m.createdAt);
    const gg = perGiorno.get(g) ?? { consPz: 0, consEur: 0, carPz: 0, carEur: 0, rettEur: 0, nMov: 0, nScarichi: 0 };
    perGiorno.set(g, gg);
    gg.nMov++;
    const o = origine(m.tipo, m.note);
    const po = perOrigine.get(`${m.tipo}|${o}`) ?? { n: 0, pz: 0, eur: 0 };
    perOrigine.set(`${m.tipo}|${o}`, po);
    po.n++;
    po.pz += m.quantita;
    po.eur += m.quantita * prezzo;

    const u = perUtente.get(m.userId ?? "—") ?? {
      nome: m.user?.name ?? (o === "Bot Telegram" ? "Bot Telegram" : "—"),
      scarichi: 0,
      scarichiPz: 0,
      scarichiEur: 0,
      carichi: 0,
      carichiPz: 0,
      rettifiche: 0,
      rettEur: 0,
      ultimo: null,
    };
    perUtente.set(m.userId ?? "—", u);
    if (!u.ultimo || m.createdAt > u.ultimo) u.ultimo = m.createdAt;

    if (m.tipo === "SCARICO") {
      a.consumoPz += uscita;
      a.consumoEur += uscita * prezzo;
      a.nScarichi++;
      if (o === "Bot Telegram") a.telegramPz += uscita;
      gg.consPz += uscita;
      gg.consEur += uscita * prezzo;
      gg.nScarichi++;
      const h = oraRoma(m.createdAt);
      perOra[h].pz += uscita;
      perOra[h].eur += uscita * prezzo;
      perOra[h].n++;
      const d = dowRoma(m.createdAt);
      perDow[d].pz += uscita;
      perDow[d].eur += uscita * prezzo;
      perDow[d].n++;
      u.scarichi++;
      u.scarichiPz += uscita;
      u.scarichiEur += uscita * prezzo;
    } else if (m.tipo === "CARICO") {
      a.caricoPz += entrata;
      a.caricoEur += entrata * prezzo;
      a.nCarichi++;
      gg.carPz += entrata;
      gg.carEur += entrata * prezzo;
      u.carichi++;
      u.carichiPz += entrata;
    } else {
      u.rettifiche++;
      if (uscita > 0) {
        a.rettMenoPz += uscita;
        a.rettMenoEur += uscita * prezzo;
        gg.rettEur -= uscita * prezzo;
        u.rettEur -= uscita * prezzo;
      } else if (entrata > 0) {
        a.rettPiuPz += entrata;
        a.rettPiuEur += entrata * prezzo;
        gg.rettEur += entrata * prezzo;
        u.rettEur += entrata * prezzo;
      }
    }
  }

  // bolle nel periodo, per giorno
  const bolleGiorno = new Map<string, { n: number; eur: number }>();
  const bollePeriodo = bolle.filter((b) => nelPeriodo(b.data ?? b.createdAt));
  for (const b of bollePeriodo) {
    const g = giornoRoma(b.data ?? b.createdAt);
    const x = bolleGiorno.get(g) ?? { n: 0, eur: 0 };
    x.n++;
    x.eur += b.totale;
    bolleGiorno.set(g, x);
  }

  // --- metriche derivate per articolo ----------------------------------------
  const valoreTot = products.reduce((t, p) => t + p.prezzoUnit * p.quantita, 0);
  const consumoTot = [...acc.values()].reduce((t, a) => t + a.consumoEur, 0);
  // classe ABC sul valore consumato: A = primo 80%, B = fino al 95%, C = resto
  const abc = new Map<string, string>();
  const rank = new Map<string, number>();
  {
    const ord = products
      .map((p) => ({ id: p.id, eur: acc.get(p.id)?.consumoEur ?? 0, pz: acc.get(p.id)?.consumoPz ?? 0 }))
      .filter((x) => x.pz > 0)
      .sort((a, b) => b.eur - a.eur || b.pz - a.pz);
    let cum = 0;
    ord.forEach((x, i) => {
      cum += x.eur;
      const q = consumoTot > 0 ? cum / consumoTot : 1;
      abc.set(x.id, q <= 0.8 ? "A" : q <= 0.95 ? "B" : "C");
      rank.set(x.id, i + 1);
    });
  }
  const aliasPer = new Map<string, string[]>();
  for (const a of alias) aliasPer.set(a.productId, [...(aliasPer.get(a.productId) ?? []), a.termine]);
  const memoriePer = new Map(memorie.map((m) => [m.productId, m._count._all]));
  const limiteFermo = now.getTime() - 90 * GIORNO;

  type Derivate = {
    perGiorno60: number;
    copertura: number | null;
    esaurimento: Date | null;
    daOrdinare: number;
    costoOrdine: number;
    fermo: boolean;
    giorniDaScarico: number | null;
    stato: string;
  };
  const der = new Map<string, Derivate>();
  for (const p of products) {
    const a = acc.get(p.id) ?? nuovoAcc();
    const perG = a.consumo60 / 60;
    const copertura = perG > 0 ? p.quantita / perG : null;
    const sotto = p.quantita <= p.sogliaMin;
    let daOrd = 0;
    if (perG > 0 && (sotto || (copertura ?? 99) < 10)) {
      const target = Math.max(p.sogliaMin, Math.ceil(perG * 14));
      daOrd = Math.max(1, Math.ceil(target - p.quantita));
    }
    const fermo =
      p.quantita > 0 &&
      p.prezzoUnit > 0 &&
      p.createdAt.getTime() < limiteFermo &&
      (!a.ultimoScarico || a.ultimoScarico.getTime() < limiteFermo);
    der.set(p.id, {
      perGiorno60: perG,
      copertura,
      esaurimento: copertura !== null ? new Date(now.getTime() + copertura * GIORNO) : null,
      daOrdinare: daOrd,
      costoOrdine: daOrd * p.prezzoUnit,
      fermo,
      giorniDaScarico: a.ultimoScarico ? Math.floor((now.getTime() - a.ultimoScarico.getTime()) / GIORNO) : null,
      stato: p.quantita <= 0 ? "FINITO" : sotto && p.sogliaMin > 0 ? "SOTTO SOGLIA" : "OK",
    });
  }

  const csv = new Csv();
  const etichettaPeriodo = cfg.giorni === null ? `tutto lo storico (${giorni} giorni)` : `ultimi ${giorni} giorni`;

  // 0. INFO -----------------------------------------------------------------
  csv.sezione("INFORMAZIONI SUL FILE", "", ["Voce", "Valore"], [
    ["Locale", "PIANO B"],
    ["Generato il", now],
    ["Generato da", autore],
    ["Periodo", etichettaPeriodo],
    ["Dal", soloData(inizio)],
    ["Al", soloData(now)],
    ["Periodo di confronto", cfg.giorni === null ? "—" : `${soloData(inizioPrec)} – ${soloData(inizio)}`],
    ["Valori", "a costo netto (IVA esclusa) col prezzo attuale dell'articolo, salvo dove indicato"],
    ["Consumo", "uscite registrate come SCARICO (turni, messaggi, bot Telegram)"],
    ["Ammanco / eccedenza", "differenza trovata al conteggio (RETTIFICA)"],
    ["Acquisti", "totale delle bolle caricate, IVA inclusa come in fattura"],
    ["Articoli", products.length],
    ["Movimenti nel periodo", movimentiPeriodo.length],
    ["Bolle nel periodo", bollePeriodo.length],
  ]);

  // 1. KPI -----------------------------------------------------------------
  const k = s.kpi;
  const ammPiu = [...acc.values()].reduce((t, a) => t + a.rettPiuEur, 0);
  const caricatoEur = [...acc.values()].reduce((t, a) => t + a.caricoEur, 0);
  const sottoSoglia = products.filter((p) => p.sogliaMin > 0 && p.quantita <= p.sogliaMin).length;
  const finiti = products.filter((p) => p.quantita <= 0).length;
  const consPrecPz = [...acc.values()].reduce((t, a) => t + a.consumoPrecPz, 0);
  const giorniAttivi = [...perGiorno.values()].filter((g) => g.consPz > 0).length;
  const fermiTot = products.filter((p) => der.get(p.id)!.fermo).reduce((t, p) => t + p.prezzoUnit * p.quantita, 0);
  csv.sezione("RIEPILOGO", "Indicatori principali del periodo e confronto con il periodo precedente di uguale durata", ["Indicatore", "Valore", "Periodo precedente", "Variazione %", "Note"], [
    ["Valore magazzino (netto) €", k.valoreMagazzino, null, null, "giacenza × prezzo netto"],
    ["Valore magazzino (IVA incl.) €", k.valoreMagazzinoLordo, null, null, ""],
    ["Articoli in anagrafica", k.nArticoli, null, null, ""],
    ["Articoli con giacenza > 0", products.filter((p) => p.quantita > 0).length, null, null, ""],
    ["Articoli finiti (giacenza 0)", finiti, null, null, ""],
    ["Articoli sotto soglia minima", sottoSoglia, null, null, "solo articoli con soglia > 0"],
    ["Pezzi totali in giacenza", products.reduce((t, p) => t + p.quantita, 0), null, null, "somma di unità diverse (bt, kg, pz…)"],
    ["Consumo €", k.consumoValore, k.consumoValorePrec, k.consumoValorePrec !== null ? variazione(k.consumoValore, k.consumoValorePrec) : null, ""],
    ["Consumo pezzi", k.consumoPezzi, cfg.giorni === null ? null : consPrecPz, cfg.giorni === null ? null : variazione(k.consumoPezzi, consPrecPz), ""],
    ["Consumo medio al giorno €", k.consumoValore / giorni, null, null, "sul totale dei giorni del periodo"],
    ["Consumo medio per giorno di apertura €", giorniAttivi > 0 ? k.consumoValore / giorniAttivi : null, null, null, `${giorniAttivi} giorni con almeno uno scarico`],
    ["Articoli diversi consumati", [...acc.values()].filter((a) => a.consumoPz > 0).length, null, null, ""],
    ["Acquisti da bolle (IVA incl.) €", k.acquisti, k.acquistiPrec, k.acquistiPrec !== null ? variazione(k.acquisti, k.acquistiPrec) : null, ""],
    ["Bolle caricate", k.nBolle, null, null, ""],
    ["Spesa media per bolla €", k.nBolle > 0 ? k.acquisti / k.nBolle : null, null, null, ""],
    ["Merce caricata a costo netto €", caricatoEur, null, null, "carichi × prezzo netto attuale"],
    ["Rapporto acquisti / consumo", k.consumoValore > 0 ? k.acquisti / k.consumoValore : null, null, null, ">1: stai comprando più di quanto consumi"],
    ["Copertura magazzino (giorni)", k.coperturaGiorni, null, null, "valore magazzino ÷ consumo medio giornaliero"],
    ["Rotazione nel periodo", k.valoreMagazzino > 0 ? k.consumoValore / k.valoreMagazzino : null, null, null, "consumo ÷ valore magazzino"],
    ["Ammanchi al conteggio €", k.ammancoValore, null, null, "merce mancante rispetto al sistema"],
    ["Ammanchi al conteggio pezzi", k.ammancoPezzi, null, null, ""],
    ["Eccedenze al conteggio €", ammPiu, null, null, "merce in più rispetto al sistema"],
    ["Ammanchi in % sul consumo", pct(k.ammancoValore, k.consumoValore), null, null, ""],
    ["Capitale fermo (90+ giorni senza scarichi) €", fermiTot, null, null, ""],
    ["Quota valore nei 10 articoli più costosi %", s.concentrazioneTop10, null, null, ""],
    ["Articoli da ordinare", products.filter((p) => der.get(p.id)!.daOrdinare > 0).length, null, null, ""],
    ["Costo stimato ordini €", products.reduce((t, p) => t + der.get(p.id)!.costoOrdine, 0), null, null, "IVA esclusa"],
    ["Articoli senza prezzo", s.qualita.senzaPrezzo, null, null, "falsano i valori"],
    ["Articoli senza fornitore", s.qualita.senzaFornitore, null, null, ""],
    ["Soprannomi imparati", alias.length, null, null, "bot e messaggi consumi"],
    ["Abbinamenti bolle memorizzati", memorie.reduce((t, m) => t + m._count._all, 0), null, null, ""],
    ["Gruppi Telegram attivi", tgChat.length, null, null, ""],
  ]);

  // 2. ARTICOLI --------------------------------------------------------------
  csv.sezione(
    "ARTICOLI",
    `Ogni articolo con giacenza, valore e movimenti del periodo (${etichettaPeriodo})`,
    [
      "ID", "Articolo", "Categoria", "Sottocategoria", "Zona", "Fornitore", "Unità", "Giacenza", "Soglia minima", "Stato scorta",
      "Prezzo netto €", "IVA %", "Prezzo IVA incl. €", "Valore netto €", "Valore IVA incl. €", "Quota valore magazzino %",
      "Caricato pz", "Caricato €", "N. carichi", "Consumato pz", "Consumato €", "N. scarichi", "Quota consumo %",
      "Consumato pz periodo prec.", "Consumato € periodo prec.", "Variazione consumo %",
      "Di cui da Telegram pz", "Ammanco pz", "Ammanco €", "Eccedenza pz", "Eccedenza €",
      "Consumo medio/giorno (periodo)", "Consumo medio/giorno (60 gg)", "Copertura giorni", "Esaurimento stimato",
      "Da ordinare pz", "Costo ordine €", "Classe ABC", "Posizione classifica consumo", "Rotazione",
      "Primo movimento", "Ultimo carico", "Ultimo scarico", "Giorni dall'ultimo scarico", "Scorta ferma 90+ gg",
      "N. movimenti", "Soprannomi", "Memorie bolle", "Creato il", "Ultima modifica",
    ],
    products.map((p) => {
      const a = acc.get(p.id) ?? nuovoAcc();
      const d = der.get(p.id)!;
      const valore = p.prezzoUnit * p.quantita;
      return [
        p.id, p.prodotto, p.categoria, p.tipologia, p.zona, fornitoreDi(p.fornitore), p.unita ?? "pz", p.quantita, p.sogliaMin, d.stato,
        p.prezzoUnit, p.ivaRate, p.prezzoUnit * (1 + p.ivaRate / 100), valore, valore * (1 + p.ivaRate / 100), pct(valore, valoreTot),
        a.caricoPz, a.caricoEur, a.nCarichi, a.consumoPz, a.consumoEur, a.nScarichi, pct(a.consumoEur, consumoTot),
        cfg.giorni === null ? null : a.consumoPrecPz, cfg.giorni === null ? null : a.consumoPrecEur, cfg.giorni === null ? null : variazione(a.consumoPz, a.consumoPrecPz),
        a.telegramPz, a.rettMenoPz, a.rettMenoEur, a.rettPiuPz, a.rettPiuEur,
        a.consumoPz / giorni, d.perGiorno60, d.copertura, soloData(d.esaurimento),
        d.daOrdinare, d.costoOrdine, abc.get(p.id) ?? "—", rank.get(p.id) ?? null, valore > 0 ? a.consumoEur / valore : null,
        a.primo, a.ultimoCarico, a.ultimoScarico, d.giorniDaScarico, d.fermo,
        a.nMovimenti, (aliasPer.get(p.id) ?? []).join(", "), memoriePer.get(p.id) ?? 0, p.createdAt, p.updatedAt,
      ];
    }),
  );

  // 3-4. CATEGORIE e SOTTOCATEGORIE -----------------------------------------
  const raggruppa = (chiave: (p: (typeof products)[number]) => string) => {
    const m = new Map<string, { n: number; conGiac: number; giac: number; val: number; valL: number; consPz: number; consEur: number; consPrec: number; carEur: number; amm: number; ord: number; fermi: number; consumati: number }>();
    for (const p of products) {
      const k2 = chiave(p);
      const a = acc.get(p.id) ?? nuovoAcc();
      const d = der.get(p.id)!;
      const x = m.get(k2) ?? { n: 0, conGiac: 0, giac: 0, val: 0, valL: 0, consPz: 0, consEur: 0, consPrec: 0, carEur: 0, amm: 0, ord: 0, fermi: 0, consumati: 0 };
      m.set(k2, x);
      x.n++;
      if (p.quantita > 0) x.conGiac++;
      x.giac += p.quantita;
      x.val += p.prezzoUnit * p.quantita;
      x.valL += p.prezzoUnit * p.quantita * (1 + p.ivaRate / 100);
      x.consPz += a.consumoPz;
      x.consEur += a.consumoEur;
      x.consPrec += a.consumoPrecEur;
      x.carEur += a.caricoEur;
      x.amm += a.rettMenoEur;
      x.ord += d.costoOrdine;
      if (d.fermo) x.fermi += p.prezzoUnit * p.quantita;
      if (a.consumoPz > 0) x.consumati++;
    }
    return [...m.entries()].sort((a, b) => b[1].val - a[1].val);
  };
  const intestGruppo = [
    "Articoli", "Con giacenza", "Consumati nel periodo", "Pezzi in giacenza", "Valore netto €", "Valore IVA incl. €", "Quota valore %",
    "Consumo pz", "Consumo €", "Quota consumo %", "Consumo € periodo prec.", "Variazione %", "Caricato €", "Ammanchi €",
    "Copertura giorni", "Costo ordini suggeriti €", "Capitale fermo €",
  ];
  const rigaGruppo = (x: ReturnType<typeof raggruppa>[number][1]): Cella[] => [
    x.n, x.conGiac, x.consumati, x.giac, x.val, x.valL, pct(x.val, valoreTot),
    x.consPz, x.consEur, pct(x.consEur, consumoTot), cfg.giorni === null ? null : x.consPrec, cfg.giorni === null ? null : variazione(x.consEur, x.consPrec), x.carEur, x.amm,
    x.consEur > 0 ? x.val / (x.consEur / giorni) : null, x.ord, x.fermi,
  ];
  csv.sezione("CATEGORIE", "", ["Categoria", ...intestGruppo], raggruppa((p) => p.categoria).map(([c, x]) => [c, ...rigaGruppo(x)]));
  csv.sezione(
    "SOTTOCATEGORIE",
    "",
    ["Categoria", "Sottocategoria", ...intestGruppo],
    raggruppa((p) => `${p.categoria}\u0000${p.tipologia ?? "(nessuna)"}`)
      .sort((a, b) => a[0].localeCompare(b[0], "it"))
      .map(([c, x]) => [...c.split("\u0000"), ...rigaGruppo(x)]),
  );

  // 5. FORNITORI -------------------------------------------------------------
  {
    const m = new Map<string, { nome: string; art: number; val: number; consEur: number; ord: number; nOrd: number; bolleP: number; spesaP: number; bolleTot: number; spesaTot: number; prima: Date | null; ultima: Date | null }>();
    const get = (nome: string) => {
      const k2 = chiaveFornitore(nome) || "—";
      const x = m.get(k2) ?? { nome, art: 0, val: 0, consEur: 0, ord: 0, nOrd: 0, bolleP: 0, spesaP: 0, bolleTot: 0, spesaTot: 0, prima: null, ultima: null };
      m.set(k2, x);
      return x;
    };
    for (const p of products) {
      const x = get(fornitoreDi(p.fornitore));
      const d = der.get(p.id)!;
      x.art++;
      x.val += p.prezzoUnit * p.quantita;
      x.consEur += acc.get(p.id)?.consumoEur ?? 0;
      x.ord += d.costoOrdine;
      if (d.daOrdinare > 0) x.nOrd++;
    }
    for (const b of bolle) {
      const x = get(fornitoreDi(b.fornitore));
      const d = b.data ?? b.createdAt;
      x.bolleTot++;
      x.spesaTot += b.totale;
      if (nelPeriodo(d)) {
        x.bolleP++;
        x.spesaP += b.totale;
      }
      if (!x.prima || d < x.prima) x.prima = d;
      if (!x.ultima || d > x.ultima) x.ultima = d;
    }
    const spesaTotP = [...m.values()].reduce((t, x) => t + x.spesaP, 0);
    csv.sezione(
      "FORNITORI",
      "Articoli, valore in magazzino, consumo e acquisti per fornitore (nomi scritti in modo diverso uniti)",
      ["Fornitore", "Articoli", "Valore magazzino netto €", "Quota valore %", "Consumo € (periodo)", "Bolle nel periodo", "Spesa nel periodo IVA incl. €", "Quota spesa %", "Spesa media per bolla €", "Bolle totali", "Spesa totale storica €", "Prima bolla", "Ultima bolla", "Giorni dall'ultima bolla", "Articoli da ordinare", "Costo ordini suggeriti €"],
      [...m.values()]
        .sort((a, b) => b.spesaP - a.spesaP || b.val - a.val)
        .map((x) => [
          x.nome, x.art, x.val, pct(x.val, valoreTot), x.consEur, x.bolleP, x.spesaP, pct(x.spesaP, spesaTotP), x.bolleP > 0 ? x.spesaP / x.bolleP : null,
          x.bolleTot, x.spesaTot, soloData(x.prima), soloData(x.ultima), x.ultima ? Math.floor((now.getTime() - x.ultima.getTime()) / GIORNO) : null, x.nOrd, x.ord,
        ]),
    );
  }

  // 6-8. ANDAMENTO -----------------------------------------------------------
  const giorniLista: string[] = [];
  for (let t = inizio.getTime(); t <= now.getTime() + 1; t += GIORNO) {
    const g = giornoRoma(new Date(t));
    if (giorniLista[giorniLista.length - 1] !== g) giorniLista.push(g);
  }
  const vuoto = { consPz: 0, consEur: 0, carPz: 0, carEur: 0, rettEur: 0, nMov: 0, nScarichi: 0 };
  const fmtG = (g: string) => g.split("-").reverse().join("/");
  const dowDi = (g: string) => (new Date(`${g}T12:00:00Z`).getUTCDay() + 6) % 7;
  csv.sezione(
    "ANDAMENTO GIORNALIERO",
    "Un giorno per riga, anche i giorni senza movimenti",
    ["Data", "Giorno", "Consumo pz", "Consumo €", "N. scarichi", "Caricato pz", "Caricato €", "Bolle", "Acquisti bolle IVA incl. €", "Rettifiche saldo €", "N. movimenti", "Consumo cumulato €"],
    (() => {
      let cum = 0;
      return giorniLista.map((g) => {
        const x = perGiorno.get(g) ?? vuoto;
        const b = bolleGiorno.get(g);
        cum += x.consEur;
        return [fmtG(g), GIORNI_SETT[dowDi(g)], x.consPz, x.consEur, x.nScarichi, x.carPz, x.carEur, b?.n ?? 0, b?.eur ?? 0, x.rettEur, x.nMov, cum];
      });
    })(),
  );
  const aggrega = (chiave: (g: string) => string) => {
    const m = new Map<string, { giorni: number; attivi: number; consPz: number; consEur: number; carEur: number; bolle: number; acq: number; rett: number }>();
    for (const g of giorniLista) {
      const k2 = chiave(g);
      const x = perGiorno.get(g) ?? vuoto;
      const b = bolleGiorno.get(g);
      const y = m.get(k2) ?? { giorni: 0, attivi: 0, consPz: 0, consEur: 0, carEur: 0, bolle: 0, acq: 0, rett: 0 };
      m.set(k2, y);
      y.giorni++;
      if (x.consPz > 0) y.attivi++;
      y.consPz += x.consPz;
      y.consEur += x.consEur;
      y.carEur += x.carEur;
      y.bolle += b?.n ?? 0;
      y.acq += b?.eur ?? 0;
      y.rett += x.rettEur;
    }
    return [...m.entries()];
  };
  const intestAggr = ["Giorni", "Giorni con consumi", "Consumo pz", "Consumo €", "Consumo medio/giorno €", "Caricato €", "Bolle", "Acquisti IVA incl. €", "Rettifiche saldo €"];
  const rigaAggr = (y: ReturnType<typeof aggrega>[number][1]): Cella[] => [y.giorni, y.attivi, y.consPz, y.consEur, y.consEur / y.giorni, y.carEur, y.bolle, y.acq, y.rett];
  csv.sezione(
    "ANDAMENTO SETTIMANALE",
    "Settimane da lunedì a domenica",
    ["Settimana dal", ...intestAggr],
    aggrega((g) => {
      const d = new Date(`${g}T12:00:00Z`);
      d.setUTCDate(d.getUTCDate() - dowDi(g));
      return d.toISOString().slice(0, 10);
    }).map(([k2, y]) => [fmtG(k2), ...rigaAggr(y)]),
  );
  csv.sezione(
    "ANDAMENTO MENSILE",
    "",
    ["Mese", ...intestAggr],
    aggrega((g) => g.slice(0, 7)).map(([k2, y]) => [`${MESI[Number(k2.slice(5)) - 1]} ${k2.slice(0, 4)}`, ...rigaAggr(y)]),
  );

  // 9-10. GIORNO DELLA SETTIMANA e FASCIA ORARIA -----------------------------
  const contaDow = new Array(7).fill(0) as number[];
  for (const g of giorniLista) contaDow[dowDi(g)]++;
  const consPzTot = perDow.reduce((t, x) => t + x.pz, 0);
  csv.sezione(
    "CONSUMO PER GIORNO DELLA SETTIMANA",
    "",
    ["Giorno", "Consumo pz", "Consumo €", "N. scarichi", "Quota pezzi %", "Giorni nel periodo", "Media per giorno €"],
    perDow.map((x, i) => [GIORNI_SETT[i], x.pz, x.eur, x.n, pct(x.pz, consPzTot), contaDow[i], contaDow[i] ? x.eur / contaDow[i] : null]),
  );
  csv.sezione(
    "CONSUMO PER FASCIA ORARIA",
    "Ora in cui lo scarico è stato registrato (ora italiana)",
    ["Fascia", "Consumo pz", "Consumo €", "N. scarichi", "Quota pezzi %"],
    perOra.map((x, h) => [`${String(h).padStart(2, "0")}:00-${String(h).padStart(2, "0")}:59`, x.pz, x.eur, x.n, pct(x.pz, consPzTot)]),
  );

  // 11. CLASSIFICHE ----------------------------------------------------------
  const conAcc = products.map((p) => ({ p, a: acc.get(p.id) ?? nuovoAcc() }));
  csv.sezione(
    "TOP 50 PIÙ CONSUMATI (PEZZI)",
    "",
    ["Pos.", "Articolo", "Categoria", "Consumo pz", "Consumo €", "Periodo prec. pz", "Variazione %", "Giacenza", "Copertura giorni"],
    conAcc
      .filter((x) => x.a.consumoPz > 0)
      .sort((a, b) => b.a.consumoPz - a.a.consumoPz)
      .slice(0, 50)
      .map((x, i) => [i + 1, x.p.prodotto, x.p.categoria, x.a.consumoPz, x.a.consumoEur, cfg.giorni === null ? null : x.a.consumoPrecPz, cfg.giorni === null ? null : variazione(x.a.consumoPz, x.a.consumoPrecPz), x.p.quantita, der.get(x.p.id)!.copertura]),
  );
  csv.sezione(
    "TOP 50 PER VALORE CONSUMATO",
    "",
    ["Pos.", "Articolo", "Categoria", "Consumo €", "Quota %", "Quota cumulata %", "Classe ABC", "Consumo pz"],
    (() => {
      let cum = 0;
      return conAcc
        .filter((x) => x.a.consumoEur > 0)
        .sort((a, b) => b.a.consumoEur - a.a.consumoEur)
        .slice(0, 50)
        .map((x, i) => {
          cum += x.a.consumoEur;
          return [i + 1, x.p.prodotto, x.p.categoria, x.a.consumoEur, pct(x.a.consumoEur, consumoTot), pct(cum, consumoTot), abc.get(x.p.id) ?? "", x.a.consumoPz];
        });
    })(),
  );
  csv.sezione(
    "CRESCITA E CALO DEI CONSUMI",
    cfg.giorni === null ? "Non disponibile per «Tutto» (manca un periodo di confronto)" : "Articoli con la variazione più forte rispetto al periodo precedente (almeno 3 pezzi in uno dei due periodi)",
    ["Articolo", "Categoria", "Periodo pz", "Periodo prec. pz", "Differenza pz", "Variazione %", "Tendenza"],
    cfg.giorni === null
      ? []
      : conAcc
          .filter((x) => Math.max(x.a.consumoPz, x.a.consumoPrecPz) >= 3)
          .map((x) => ({ ...x, diff: x.a.consumoPz - x.a.consumoPrecPz }))
          .sort((a, b) => Math.abs(b.diff) - Math.abs(a.diff))
          .slice(0, 60)
          .map((x) => [x.p.prodotto, x.p.categoria, x.a.consumoPz, x.a.consumoPrecPz, x.diff, variazione(x.a.consumoPz, x.a.consumoPrecPz), x.diff > 0 ? (x.a.consumoPrecPz === 0 ? "NUOVO" : "IN CRESCITA") : x.a.consumoPz === 0 ? "FERMO" : "IN CALO"]),
  );
  csv.sezione(
    "TOP 50 PER VALORE IN MAGAZZINO",
    "",
    ["Pos.", "Articolo", "Categoria", "Giacenza", "Unità", "Prezzo netto €", "Valore netto €", "Quota %", "Consumo pz (periodo)"],
    conAcc
      .filter((x) => x.p.quantita * x.p.prezzoUnit > 0)
      .sort((a, b) => b.p.quantita * b.p.prezzoUnit - a.p.quantita * a.p.prezzoUnit)
      .slice(0, 50)
      .map((x, i) => [i + 1, x.p.prodotto, x.p.categoria, x.p.quantita, x.p.unita ?? "pz", x.p.prezzoUnit, x.p.quantita * x.p.prezzoUnit, pct(x.p.quantita * x.p.prezzoUnit, valoreTot), x.a.consumoPz]),
  );

  // 12-15. RIORDINO, ESAURIMENTO, SCORTE FERME, AMMANCHI ---------------------
  csv.sezione(
    "DA ORDINARE",
    "Articoli venduti negli ultimi 60 giorni sotto soglia o che finiscono entro 10 giorni. Quantità: porta a soglia e copre ~14 giorni.",
    ["Fornitore", "Articolo", "Categoria", "Giacenza", "Unità", "Soglia", "Consumo/giorno", "Copertura giorni", "Esaurimento stimato", "Da ordinare", "Prezzo netto €", "Costo €", "Costo IVA incl. €"],
    products
      .filter((p) => der.get(p.id)!.daOrdinare > 0)
      .map((p) => ({ p, d: der.get(p.id)! }))
      .sort((a, b) => fornitoreDi(a.p.fornitore).localeCompare(fornitoreDi(b.p.fornitore), "it") || (a.d.copertura ?? 0) - (b.d.copertura ?? 0))
      .map(({ p, d }) => [fornitoreDi(p.fornitore), p.prodotto, p.categoria, p.quantita, p.unita ?? "pz", p.sogliaMin, d.perGiorno60, d.copertura, soloData(d.esaurimento), d.daOrdinare, p.prezzoUnit, d.costoOrdine, d.costoOrdine * (1 + p.ivaRate / 100)]),
  );
  csv.sezione(
    "FINITI E SOTTO SOGLIA",
    "",
    ["Articolo", "Categoria", "Fornitore", "Giacenza", "Soglia", "Stato", "Ultimo scarico", "Consumo/giorno (60 gg)"],
    products
      .filter((p) => der.get(p.id)!.stato !== "OK")
      .map((p) => [p.prodotto, p.categoria, fornitoreDi(p.fornitore), p.quantita, p.sogliaMin, der.get(p.id)!.stato, acc.get(p.id)?.ultimoScarico ?? null, der.get(p.id)!.perGiorno60]),
  );
  csv.sezione(
    "SCORTE FERME",
    "Merce in giacenza con valore, nessuno scarico da 90 giorni o più",
    ["Articolo", "Categoria", "Fornitore", "Giacenza", "Unità", "Valore netto €", "Ultimo scarico", "Giorni fermo", "Creato il"],
    products
      .filter((p) => der.get(p.id)!.fermo)
      .sort((a, b) => b.prezzoUnit * b.quantita - a.prezzoUnit * a.quantita)
      .map((p) => [p.prodotto, p.categoria, fornitoreDi(p.fornitore), p.quantita, p.unita ?? "pz", p.prezzoUnit * p.quantita, acc.get(p.id)?.ultimoScarico ?? "mai (nello storico caricato)", der.get(p.id)!.giorniDaScarico, p.createdAt]),
  );
  csv.sezione(
    "AMMANCHI ED ECCEDENZE AL CONTEGGIO",
    "Differenze tra conteggio fisico e giacenza a sistema, per articolo",
    ["Articolo", "Categoria", "Ammanco pz", "Ammanco €", "Eccedenza pz", "Eccedenza €", "Saldo €", "Ammanco su consumo %"],
    conAcc
      .filter((x) => x.a.rettMenoPz > 0 || x.a.rettPiuPz > 0)
      .sort((a, b) => b.a.rettMenoEur - a.a.rettMenoEur)
      .map((x) => [x.p.prodotto, x.p.categoria, x.a.rettMenoPz, x.a.rettMenoEur, x.a.rettPiuPz, x.a.rettPiuEur, x.a.rettPiuEur - x.a.rettMenoEur, pct(x.a.rettMenoPz, x.a.consumoPz)]),
  );

  // 16. ORIGINE MOVIMENTI e UTENTI -------------------------------------------
  csv.sezione(
    "MOVIMENTI PER ORIGINE",
    "Da dove arrivano carichi, scarichi e rettifiche",
    ["Tipo", "Origine", "N. movimenti", "Quantità pz", "Valore netto €"],
    [...perOrigine.entries()].sort((a, b) => b[1].n - a[1].n).map(([k2, x]) => [...k2.split("|"), x.n, x.pz, x.eur]),
  );
  {
    const bollePer = new Map<string, { n: number; eur: number }>();
    for (const b of bollePeriodo) {
      const x = bollePer.get(b.userId ?? "—") ?? { n: 0, eur: 0 };
      x.n++;
      x.eur += b.totale;
      bollePer.set(b.userId ?? "—", x);
    }
    const nomi = new Map(utenti.map((u) => [u.id, u]));
    const ids = new Set([...perUtente.keys(), ...bollePer.keys(), ...utenti.map((u) => u.id)]);
    csv.sezione(
      "UTENTI",
      "Attività di ogni utente nel periodo («—» = bot Telegram o utente eliminato)",
      ["Utente", "Email", "Ruolo", "Scarichi", "Pezzi scaricati", "Valore scaricato €", "Carichi", "Pezzi caricati", "Rettifiche", "Saldo rettifiche €", "Bolle caricate", "Valore bolle €", "Ultima attività", "Iscritto il"],
      [...ids].map((id) => {
        const u = perUtente.get(id);
        const anag = nomi.get(id);
        const b = bollePer.get(id);
        return [anag?.name ?? u?.nome ?? "—", anag?.email ?? "", anag?.role ?? "", u?.scarichi ?? 0, u?.scarichiPz ?? 0, u?.scarichiEur ?? 0, u?.carichi ?? 0, u?.carichiPz ?? 0, u?.rettifiche ?? 0, u?.rettEur ?? 0, b?.n ?? 0, b?.eur ?? 0, u?.ultimo ?? null, anag?.createdAt ?? null];
      }),
    );
  }

  // 17-18. BOLLE e RIGHE -----------------------------------------------------
  type RigaRaw = { prodotto?: string; testoOriginale?: string | null; codice?: string | null; categoria?: string; quantita?: number; fattore?: number; prezzoUnit?: number; ivaRate?: number; productId?: string | null };
  const righeDi = (raw: string | null): RigaRaw[] => {
    try {
      const v = JSON.parse(raw ?? "{}");
      return Array.isArray(v?.righe) ? v.righe : [];
    } catch {
      return [];
    }
  };
  csv.sezione(
    "BOLLE",
    "Documenti del periodo (per data del documento, come nelle statistiche)",
    ["Data documento", "Caricata il", "Numero", "Fornitore", "Righe", "Articoli nuovi creati", "Totale IVA incl. €", "Caricata da"],
    bollePeriodo.map((b) => [soloData(b.data), b.createdAt, b.numero, fornitoreDi(b.fornitore), righeDi(b.rawJson).length, b._count.products, b.totale, b.user?.name ?? ""]),
  );
  csv.sezione(
    "RIGHE DELLE BOLLE",
    "Ogni riga di ogni bolla del periodo, com'era sul documento e come è stata caricata",
    ["Data documento", "Numero", "Fornitore", "Prodotto", "Testo sul documento", "Codice", "Categoria", "Quantità documento", "Pezzi per unità", "Pezzi caricati", "Prezzo unità doc. €", "Costo per pezzo €", "IVA %", "Importo netto €", "Importo IVA incl. €", "Articolo in magazzino"],
    bollePeriodo.flatMap((b) =>
      righeDi(b.rawJson).map((r) => {
        const q = Number(r.quantita) || 0;
        const f = Number(r.fattore) || 1;
        const pr = Number(r.prezzoUnit) || 0;
        const iva = Number(r.ivaRate) || 0;
        return [soloData(b.data ?? b.createdAt), b.numero, fornitoreDi(b.fornitore), r.prodotto ?? "", r.testoOriginale ?? "", r.codice ?? "", r.categoria ?? "", q, f, q * f, pr, f ? pr / f : pr, iva, q * pr, q * pr * (1 + iva / 100), r.productId ? (prodById.get(r.productId)?.prodotto ?? "(eliminato)") : "nuovo"];
      }),
    ),
  );

  // 19. MOVIMENTI ------------------------------------------------------------
  csv.sezione(
    "MOVIMENTI",
    "Ogni singolo movimento di magazzino del periodo",
    ["Data e ora", "Giorno", "Articolo", "Categoria", "Tipo", "Origine", "Quantità", "Unità", "Giacenza prima", "Giacenza dopo", "Differenza", "Valore netto €", "Utente", "Note"],
    movimentiPeriodo.map((m) => {
      const p = prodById.get(m.productId)!;
      return [m.createdAt, GIORNI_SETT[dowRoma(m.createdAt)], p.prodotto, p.categoria, m.tipo, origine(m.tipo, m.note), m.quantita, p.unita ?? "pz", m.qtaPrima, m.qtaDopo, m.qtaDopo - m.qtaPrima, m.quantita * p.prezzoUnit, m.user?.name ?? "", m.note];
    }),
  );

  // 20. TELEGRAM -------------------------------------------------------------
  {
    const titoli = new Map(tgChat.map((c) => [c.chatId, c.titolo ?? c.chatId]));
    const msgP = tgMessaggi.filter((m) => nelPeriodo(m.createdAt));
    const perMitt = new Map<string, { msg: number; righe: number; appl: number; attesa: number; salt: number; ann: number; pz: number; ultimo: Date | null }>();
    const nonRiconosciuti = new Map<string, { n: number; pz: number; ultimo: Date }>();
    for (const m of msgP) {
      const k2 = `${m.mittente ?? "?"}\u0000${titoli.get(m.chatId) ?? "gruppo non più attivo"}`;
      const x = perMitt.get(k2) ?? { msg: 0, righe: 0, appl: 0, attesa: 0, salt: 0, ann: 0, pz: 0, ultimo: null };
      perMitt.set(k2, x);
      x.msg++;
      if (!x.ultimo || m.createdAt > x.ultimo) x.ultimo = m.createdAt;
      for (const r of m.righe) {
        x.righe++;
        if (r.stato === "APPLICATA") {
          x.appl++;
          x.pz += r.qta;
        } else if (r.stato === "IN_ATTESA") x.attesa++;
        else if (r.stato === "SALTATA") x.salt++;
        else if (r.stato === "ANNULLATA") x.ann++;
        if (r.stato === "SALTATA" || r.stato === "IN_ATTESA") {
          const t = normalizzaTermine(r.termine) || r.termine;
          const y = nonRiconosciuti.get(t) ?? { n: 0, pz: 0, ultimo: m.createdAt };
          y.n++;
          y.pz += r.qta;
          if (m.createdAt > y.ultimo) y.ultimo = m.createdAt;
          nonRiconosciuti.set(t, y);
        }
      }
    }
    csv.sezione(
      "BOT TELEGRAM PER PERSONA",
      "Messaggi di consumi ricevuti nel periodo",
      ["Mittente", "Gruppo", "Messaggi", "Righe", "Scaricate", "In attesa", "Saltate", "Annullate", "Pezzi scaricati", "% scaricate in automatico o con un tocco", "Ultimo messaggio"],
      [...perMitt.entries()].sort((a, b) => b[1].msg - a[1].msg).map(([k2, x]) => [...k2.split("\u0000"), x.msg, x.righe, x.appl, x.attesa, x.salt, x.ann, x.pz, pct(x.appl, x.righe), x.ultimo]),
    );
    csv.sezione(
      "PAROLE NON RICONOSCIUTE DAL BOT",
      "Cosa scrivono i ragazzi che il bot non sa abbinare: aggiungi il soprannome o correggi il nome dell'articolo",
      ["Parola scritta", "Volte", "Pezzi", "Ultima volta"],
      [...nonRiconosciuti.entries()].sort((a, b) => b[1].n - a[1].n).map(([t, y]) => [t, y.n, y.pz, y.ultimo]),
    );
    csv.sezione("GRUPPI TELEGRAM ATTIVI", "", ["Gruppo", "ID chat", "Collegato il", "Messaggi nel periodo"], tgChat.map((c) => [c.titolo ?? "", c.chatId, c.createdAt, msgP.filter((m) => m.chatId === c.chatId).length]));
  }

  // 21. SOPRANNOMI -----------------------------------------------------------
  csv.sezione(
    "SOPRANNOMI IMPARATI",
    "Parole che il bot e la pagina consumi collegano a un articolo",
    ["Soprannome", "Articolo", "Usi", "Imparato il", "Ultimo uso"],
    alias.map((a) => [a.termine, a.product.prodotto, a.usi, a.createdAt, a.updatedAt]),
  );

  // 22. QUALITÀ DATI ---------------------------------------------------------
  {
    const perNome = new Map<string, typeof products>();
    for (const p of products) {
      const k2 = normalizzaTermine(p.prodotto);
      perNome.set(k2, [...(perNome.get(k2) ?? []), p]);
    }
    const problemi: Cella[][] = [];
    for (const p of products) {
      const lista: string[] = [];
      if (p.prezzoUnit <= 0) lista.push("senza prezzo");
      if (!p.fornitore?.trim()) lista.push("senza fornitore");
      if (!p.tipologia) lista.push("senza sottocategoria");
      if ((perNome.get(normalizzaTermine(p.prodotto))?.length ?? 0) > 1) lista.push("nome doppio");
      if (p.sogliaMin <= 0 && (acc.get(p.id)?.consumo60 ?? 0) > 0) lista.push("venduto ma senza soglia minima");
      if (p.quantita > 0 && p.prezzoUnit > 0 && p.prezzoUnit * p.quantita > 2000) lista.push("valore in giacenza molto alto: verifica");
      for (const l of lista) problemi.push([l, p.prodotto, p.categoria, fornitoreDi(p.fornitore), p.quantita, p.prezzoUnit, p.id]);
    }
    problemi.sort((a, b) => String(a[0]).localeCompare(String(b[0]), "it"));
    csv.sezione("QUALITÀ DEI DATI", "Articoli da sistemare perché le statistiche siano precise", ["Problema", "Articolo", "Categoria", "Fornitore", "Giacenza", "Prezzo netto €", "ID"], problemi);
  }

  const nome = `piano-b-statistiche-${cfg.key === "tutto" ? "tutto" : `${cfg.giorni}gg`}-${giornoRoma(now)}.csv`;
  return { nome, testo: csv.testo() };
}
