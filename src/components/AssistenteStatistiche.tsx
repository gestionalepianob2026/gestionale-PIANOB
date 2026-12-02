"use client";

import { useEffect, useRef, useState } from "react";
import { IconDownload, IconSpinner, IconChart, IconDoc } from "@/components/icons";

type Formato = "testo" | "numero" | "euro" | "percento" | "data" | "giorni" | "sino";
type Valore = string | number | null;
type Foglio = {
  nome: string;
  colonne: { key: string; label: string; formato: Formato }[];
  righe: Record<string, Valore>[];
  totali: Record<string, Valore> | null;
};
type Risposta = {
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
type Messaggio = { id: number; domanda: string; risposta?: Risposta; errore?: string };

const SUGGERIMENTI = [
  "Statistiche complete sulle bevande analcoliche",
  "Quali vini abbiamo consumato di più negli ultimi 3 mesi?",
  "Valore del magazzino per categoria e per fornitore",
  "Articoli sotto scorta o che finiscono entro una settimana",
  "Andamento di consumi e acquisti mese per mese",
  "Scorte ferme: cosa non si muove da tempo e quanto vale",
];

const FASI = ["Capisco la richiesta…", "Calcolo i numeri dal magazzino…", "Scrivo le osservazioni…", "Impagino l'Excel…"];

const nf = new Intl.NumberFormat("it-IT", { maximumFractionDigits: 2 });
const ef = new Intl.NumberFormat("it-IT", { style: "currency", currency: "EUR" });

function mostra(v: Valore, f: Formato): string {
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

function scaricaExcel(r: Risposta) {
  const bin = atob(r.excel);
  const buf = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) buf[i] = bin.charCodeAt(i);
  salva(new Blob([buf], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }), r.nomeFile);
}

function scaricaCsv(r: Risposta, f: Foglio) {
  const cella = (v: Valore, fm: Formato) => {
    let s: string;
    if (v === null) s = "";
    else if (typeof v === "number") s = (fm === "percento" ? Math.round(v * 1000) / 10 : Math.round(v * 100) / 100).toString().replace(".", ",");
    else s = fm === "data" && /^\d{4}-\d{2}-\d{2}$/.test(v) ? v.split("-").reverse().join("/") : v;
    return /[";\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const righe = [
    f.colonne.map((c) => cella(c.label + (c.formato === "percento" ? " (%)" : c.formato === "euro" ? " (€)" : ""), "testo")).join(";"),
    ...f.righe.map((r) => f.colonne.map((c) => cella(r[c.key], c.formato)).join(";")),
    ...(f.totali ? [f.colonne.map((c) => cella(f.totali![c.key] ?? null, c.formato)).join(";")] : []),
  ];
  const nome = r.nomeFile.replace(/\.xlsx$/, `_${f.nome.replace(/\s+/g, "-")}.csv`);
  salva(new Blob(["﻿" + righe.join("\r\n")], { type: "text/csv;charset=utf-8" }), nome);
}

function salva(blob: Blob, nome: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = nome;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

export default function AssistenteStatistiche() {
  const [messaggi, setMessaggi] = useState<Messaggio[]>([]);
  const [testo, setTesto] = useState("");
  const [inCorso, setInCorso] = useState(false);
  const [fase, setFase] = useState(0);
  const fondo = useRef<HTMLDivElement>(null);
  const contatore = useRef(0);

  useEffect(() => {
    if (!inCorso) return;
    const t = setInterval(() => setFase((f) => Math.min(FASI.length - 1, f + 1)), 6000);
    return () => clearInterval(t);
  }, [inCorso]);

  useEffect(() => {
    fondo.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }, [messaggi, inCorso]);

  async function invia(domanda: string) {
    const d = domanda.trim();
    if (d.length < 3 || inCorso) return;
    const id = ++contatore.current;
    const precedenti = messaggi
      .filter((m) => m.risposta)
      .slice(-3)
      .map((m) => ({ domanda: m.domanda, piano: m.risposta!.piano }));
    setMessaggi((m) => [...m, { id, domanda: d }]);
    setTesto("");
    setFase(0);
    setInCorso(true);
    try {
      const res = await fetch("/api/statistiche/assistente", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ domanda: d, precedenti }),
      });
      const json = await res.json().catch(() => ({ error: "Risposta non valida dal server." }));
      setMessaggi((m) =>
        m.map((x) => (x.id === id ? (res.ok ? { ...x, risposta: json as Risposta } : { ...x, errore: json.error ?? "Errore: riprova." }) : x)),
      );
    } catch {
      setMessaggi((m) => m.map((x) => (x.id === id ? { ...x, errore: "Connessione assente: riprova." } : x)));
    } finally {
      setInCorso(false);
    }
  }

  return (
    <section className="overflow-hidden rounded-2xl border border-line bg-white shadow-[0_1px_2px_rgba(16,24,40,.04)]">
      <div className="flex flex-wrap items-start justify-between gap-3 border-b border-line bg-gradient-to-r from-brand/40 via-brand/10 to-white px-5 py-4">
        <div>
          <h2 className="flex items-center gap-2 text-[16px] font-semibold tracking-tight">
            <span className="grid h-7 w-7 place-items-center rounded-lg bg-ink text-[13px] text-brand">✦</span>
            Assistente statistiche
          </h2>
          <p className="mt-1 max-w-2xl text-[12.5px] leading-snug text-slate">
            Chiedi quello che vuoi sapere, con parole tue. Ti preparo un report Excel completo e impaginato, con i numeri
            calcolati direttamente dal magazzino (mai inventati) e le osservazioni più utili.
          </p>
        </div>
      </div>

      <div className="flex max-h-[720px] flex-col gap-5 overflow-y-auto px-5 py-5">
        {messaggi.length === 0 && (
          <div>
            <p className="text-[12px] font-semibold uppercase tracking-wide text-muted2">Prova con</p>
            <div className="mt-2 flex flex-wrap gap-2">
              {SUGGERIMENTI.map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => invia(s)}
                  className="rounded-full border border-line bg-line2/60 px-3 py-1.5 text-[12.5px] text-slate transition hover:border-ink/30 hover:bg-white hover:text-ink"
                >
                  {s}
                </button>
              ))}
            </div>
          </div>
        )}

        {messaggi.map((m) => (
          <div key={m.id} className="flex flex-col gap-3">
            <div className="ml-auto max-w-[85%] rounded-2xl rounded-br-md bg-ink px-4 py-2.5 text-[13.5px] text-white">{m.domanda}</div>
            {m.errore && (
              <div className="max-w-[85%] rounded-2xl rounded-bl-md border border-danger/30 bg-danger/5 px-4 py-2.5 text-[13px] text-danger">
                {m.errore}
              </div>
            )}
            {m.risposta && <Report r={m.risposta} />}
          </div>
        ))}

        {inCorso && (
          <div className="flex max-w-[85%] items-center gap-3 rounded-2xl rounded-bl-md border border-line bg-line2/50 px-4 py-3 text-[13px] text-slate">
            <IconSpinner width={16} height={16} className="animate-spin" />
            {FASI[fase]}
          </div>
        )}
        <div ref={fondo} />
      </div>

      <form
        onSubmit={(e) => {
          e.preventDefault();
          invia(testo);
        }}
        className="flex items-end gap-2 border-t border-line bg-line2/40 px-4 py-3"
      >
        <textarea
          value={testo}
          onChange={(e) => setTesto(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey) {
              e.preventDefault();
              invia(testo);
            }
          }}
          rows={1}
          placeholder={messaggi.length ? "Chiedi altro, o modifica il report (es. «ora solo per mese»)…" : "Es. fammi le statistiche sulle bevande analcoliche dell'ultimo mese"}
          className="max-h-40 min-h-[44px] flex-1 resize-y rounded-xl border border-line bg-white px-3.5 py-2.5 text-[14px] outline-none transition focus:border-ink/40"
          disabled={inCorso}
        />
        <button
          type="submit"
          disabled={inCorso || testo.trim().length < 3}
          className="h-[44px] rounded-xl bg-ink px-4 text-[13.5px] font-semibold text-brand transition hover:bg-ink/90 disabled:opacity-40"
        >
          Crea report
        </button>
      </form>
    </section>
  );
}

function Report({ r }: { r: Risposta }) {
  const [attivo, setAttivo] = useState(0);
  const [tutte, setTutte] = useState(false);
  const f = r.fogli[attivo];
  const MAX = 12;
  const righe = f ? (tutte ? f.righe : f.righe.slice(0, MAX)) : [];

  return (
    <div className="max-w-full rounded-2xl rounded-bl-md border border-line bg-white shadow-sm">
      <div className="flex flex-wrap items-start justify-between gap-3 px-4 pt-4">
        <div className="min-w-0">
          <p className="flex items-center gap-1.5 text-[11.5px] font-semibold uppercase tracking-wide text-muted2">
            <IconChart width={13} height={13} /> {r.periodo}
          </p>
          <h3 className="mt-0.5 text-[17px] font-semibold tracking-tight text-ink">{r.titolo}</h3>
          <p className="text-[12.5px] text-muted">{r.sottotitolo}</p>
        </div>
        <button
          type="button"
          onClick={() => scaricaExcel(r)}
          className="flex shrink-0 items-center gap-2 rounded-xl bg-brand px-3.5 py-2 text-[13px] font-semibold text-ink shadow-sm ring-1 ring-brand-dark transition hover:bg-brand-dark"
        >
          <IconDownload width={15} height={15} /> Scarica Excel
        </button>
      </div>

      {r.avviso && (
        <p className="mx-4 mt-3 rounded-xl bg-warnbg px-3 py-2 text-[12.5px] text-warn">{r.avviso}</p>
      )}

      {r.osservazioni.length > 0 && (
        <ul className="mx-4 mt-3 flex flex-col gap-1.5 rounded-xl bg-tint px-4 py-3">
          {r.osservazioni.map((o, i) => (
            <li key={i} className="flex gap-2 text-[13px] leading-snug text-slate">
              <span className="mt-[7px] h-1.5 w-1.5 shrink-0 rounded-full bg-brand-dark" />
              {o}
            </li>
          ))}
        </ul>
      )}

      {r.fogli.length > 0 && (
        <div className="mt-4">
          <div className="flex gap-1 overflow-x-auto border-b border-line px-4">
            {r.fogli.map((x, i) => (
              <button
                key={x.nome}
                type="button"
                onClick={() => {
                  setAttivo(i);
                  setTutte(false);
                }}
                className={`-mb-px whitespace-nowrap border-b-2 px-3 py-2 text-[12.5px] font-semibold transition ${
                  i === attivo ? "border-ink text-ink" : "border-transparent text-muted hover:text-ink"
                }`}
              >
                {x.nome} <span className="font-normal text-muted2">· {x.righe.length}</span>
              </button>
            ))}
          </div>
          {f && (
            <>
              <div className="overflow-x-auto">
                <table className="w-full min-w-[560px] text-[12.5px]">
                  <thead>
                    <tr className="bg-brand/60">
                      {f.colonne.map((c) => (
                        <th
                          key={c.key}
                          className={`whitespace-nowrap px-3 py-2 font-semibold text-ink ${c.formato === "testo" ? "text-left" : "text-right"}`}
                        >
                          {c.label}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {righe.map((riga, i) => (
                      <tr key={i} className={i % 2 ? "bg-line2/50" : ""}>
                        {f.colonne.map((c, k) => (
                          <td
                            key={c.key}
                            className={`px-3 py-1.5 ${c.formato === "testo" ? "text-left" : "text-right tabular-nums"} ${
                              k === 0 ? "font-medium text-ink" : "text-slate"
                            } ${c.formato === "sino" && riga[c.key] === "Sì" ? "font-semibold text-danger" : ""}`}
                          >
                            {mostra(riga[c.key], c.formato)}
                          </td>
                        ))}
                      </tr>
                    ))}
                    {f.righe.length === 0 && (
                      <tr>
                        <td colSpan={f.colonne.length} className="px-3 py-4 text-center text-muted2">
                          Nessun dato
                        </td>
                      </tr>
                    )}
                  </tbody>
                  {f.totali && (tutte || f.righe.length <= MAX) && (
                    <tfoot>
                      <tr className="border-t-2 border-ink bg-tint font-semibold">
                        {f.colonne.map((c) => (
                          <td key={c.key} className={`px-3 py-2 ${c.formato === "testo" ? "text-left" : "text-right tabular-nums"}`}>
                            {f.totali![c.key] === undefined ? "" : mostra(f.totali![c.key], c.formato)}
                          </td>
                        ))}
                      </tr>
                    </tfoot>
                  )}
                </table>
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
                {f.righe.length > MAX ? (
                  <button type="button" onClick={() => setTutte((t) => !t)} className="text-[12.5px] font-semibold text-ink underline-offset-2 hover:underline">
                    {tutte ? "Mostra meno" : `Mostra tutte le ${f.righe.length} righe`}
                  </button>
                ) : (
                  <span />
                )}
                <button
                  type="button"
                  onClick={() => scaricaCsv(r, f)}
                  className="flex items-center gap-1.5 rounded-lg border border-line px-2.5 py-1.5 text-[12px] font-semibold text-slate transition hover:border-ink/30 hover:text-ink"
                >
                  <IconDoc width={13} height={13} /> CSV di questo foglio
                </button>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
