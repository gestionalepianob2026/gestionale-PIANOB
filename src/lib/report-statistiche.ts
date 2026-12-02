// Report dell'assistente statistiche lato pagina: tipi, valori scritti
// all'italiana e CSV completo. Modulo senza dipendenze (gira nel browser).

export type Formato = "testo" | "numero" | "euro" | "percento" | "data" | "giorni" | "sino";
export type Valore = string | number | null;
export type Foglio = {
  nome: string;
  colonne: { key: string; label: string; formato: Formato }[];
  righe: Record<string, Valore>[];
  totali: Record<string, Valore> | null;
};
export type Risposta = {
  titolo: string;
  sottotitolo: string;
  periodo: string;
  osservazioni: string[];
  avviso: string | null;
  fogli: Foglio[];
  piano: unknown;
  excel: string;
  nomeFile: string;
};

const nf = new Intl.NumberFormat("it-IT", { maximumFractionDigits: 2, useGrouping: "always" });
const ef = new Intl.NumberFormat("it-IT", { style: "currency", currency: "EUR", useGrouping: "always" });

/** Valore come si legge: 1.234,56 €, 12,5%, 13/11/2026, 18 gg. */
export function mostra(v: Valore, f: Formato): string {
  if (v === null || v === undefined || v === "") return "–";
  if (typeof v === "string") {
    if (f === "data" && /^\d{4}-\d{2}-\d{2}$/.test(v)) return v.split("-").reverse().join("/");
    return v;
  }
  if (f === "euro") return ef.format(v);
  if (f === "percento") return `${nf.format(Math.round(v * 1000) / 10)}%`;
  if (f === "giorni") return `${nf.format(Math.round(v))} gg`;
  return nf.format(Math.round(v * 100) / 100);
}

/**
 * CSV completo in un solo file: intestazione, osservazioni, indice e tutti i
 * fogli uno sotto l'altro con i totali, valori già scritti all'italiana.
 * Separatore ";" e BOM: si apre bene in Excel italiano, Numbers e Fogli Google.
 */
export function csvReport(r: Risposta, adesso = new Date()): { nome: string; testo: string } {
  const q = (s: string) => (/[";\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
  const riga = (celle: string[]) => celle.map(q).join(";");
  const linea = (n: number) => riga(Array.from({ length: Math.max(1, n) }, () => "────────────"));
  const cella = (v: Valore | undefined, f: Formato) => (v === null || v === undefined ? "" : mostra(v, f));
  const creato = adesso.toLocaleString("it-IT", { timeZone: "Europe/Rome", dateStyle: "long", timeStyle: "short" });

  const out: string[] = [
    riga(["PIANO B — REPORT STATISTICHE"]),
    riga([r.titolo.toUpperCase()]),
    riga([r.sottotitolo]),
    "",
    riga(["Periodo", r.periodo]),
    riga(["Creato il", creato]),
    riga(["Valori", "a costo d'acquisto, IVA esclusa; giacenze e valori di magazzino ad oggi"]),
  ];
  if (r.avviso) out.push(riga(["Nota", r.avviso]));
  if (r.osservazioni.length) {
    out.push("", riga(["COSA DICONO I NUMERI"]));
    r.osservazioni.forEach((o, i) => out.push(riga([`${i + 1}.`, o])));
  }
  out.push("", riga(["CONTENUTO"]));
  r.fogli.forEach((f, i) => out.push(riga([`${i + 1}.`, `${f.nome} (${f.righe.length} righe)`])));

  for (const [i, f] of r.fogli.entries()) {
    const n = f.colonne.length;
    out.push("", "", riga([`${i + 1}. ${f.nome.toUpperCase()}`]), linea(n), riga(f.colonne.map((c) => c.label)), linea(n));
    for (const x of f.righe) out.push(riga(f.colonne.map((c) => cella(x[c.key], c.formato))));
    if (f.totali) out.push(linea(n), riga(f.colonne.map((c) => cella(f.totali![c.key], c.formato))));
  }
  out.push("", riga([`Generato dal gestionale PIANO B · ${creato}`]));
  return { nome: r.nomeFile.replace(/\.xlsx$/, ".csv"), testo: "﻿" + out.join("\r\n") };
}
