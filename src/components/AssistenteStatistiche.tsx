"use client";

import { useEffect, useRef, useState } from "react";
import { IconArrowUp, IconDownload, IconSpinner, IconDoc } from "@/components/icons";
import { ui } from "@/components/ui";
import { csvReport, mostra, type Risposta } from "@/lib/report-statistiche";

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

function scaricaExcel(r: Risposta) {
  const bin = atob(r.excel);
  const buf = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) buf[i] = bin.charCodeAt(i);
  salva(new Blob([buf], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }), r.nomeFile);
}

function scaricaCsvCompleto(r: Risposta) {
  const { nome, testo } = csvReport(r);
  salva(new Blob([testo], { type: "text/csv;charset=utf-8" }), nome);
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
    <section className="flex min-w-0 flex-col gap-2.5">
      <h2 className={`px-5 font-normal ${ui.cap}`}>Chiedi ai tuoi dati</h2>
      <div className={`${ui.card} flex flex-col gap-4 p-5`}>
      <p className="text-[15px] leading-normal text-slate">
        Scrivi una domanda e ricevi un report Excel con i numeri calcolati dal magazzino.
      </p>

      {messaggi.length > 0 && (
      <div className="flex max-h-[720px] flex-col gap-5 overflow-y-auto">
        {messaggi.map((m) => (
          <div key={m.id} className="flex flex-col gap-3">
            <div className="ml-auto max-w-[85%] rounded-[20px] rounded-br-[6px] bg-accent px-4 py-2.5 text-[15px] text-white">{m.domanda}</div>
            {m.errore && (
              <div className="max-w-[85%] rounded-2xl rounded-bl-md bg-danger/8 px-4 py-2.5 text-[14px] text-danger">
                {m.errore}
              </div>
            )}
            {m.risposta && <Report r={m.risposta} />}
          </div>
        ))}

        {inCorso && (
          <div className="flex max-w-[85%] items-center gap-3 rounded-2xl rounded-bl-md bg-fondo px-4 py-3 text-[14px] text-slate">
            <IconSpinner width={16} height={16} className="animate-spin" />
            {FASI[fase]}
          </div>
        )}
        <div ref={fondo} />
      </div>
      )}

      <form
        onSubmit={(e) => {
          e.preventDefault();
          invia(testo);
        }}
        className="flex items-end gap-2 rounded-[24px] bg-fondo p-1 pl-4 shadow-[inset_0_0_0_1px_#e8e8ed] focus-within:shadow-[inset_0_0_0_2px_#0071e3]"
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
          aria-label="Domanda"
          placeholder={messaggi.length ? "Chiedi altro, o modifica il report…" : "Quali vini abbiamo consumato di più?"}
          className="field-sizing-content max-h-40 min-h-10 min-w-0 flex-1 resize-none bg-transparent py-[9px] text-[15px] leading-[22px] outline-none placeholder:text-muted"
          disabled={inCorso}
        />
        <button
          type="submit"
          aria-label="Crea report"
          title="Crea report"
          disabled={inCorso || testo.trim().length < 3}
          className="grid size-10 shrink-0 place-items-center rounded-full bg-accent text-white transition hover:bg-accent-hover disabled:opacity-40"
        >
          <IconArrowUp width={16} height={16} strokeWidth={2.2} />
        </button>
      </form>

      {messaggi.length === 0 && (
        <div className="flex flex-wrap gap-2">
          {SUGGERIMENTI.map((s) => (
            <button
              key={s}
              type="button"
              onClick={() => invia(s)}
              className="min-h-9 rounded-[18px] bg-fondo px-3.5 py-1.5 text-left text-[14px] transition hover:bg-line2"
            >
              {s}
            </button>
          ))}
        </div>
      )}
      </div>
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
    <div className="max-w-full overflow-hidden rounded-[18px] border border-line bg-white">
      <div className="flex flex-wrap items-start justify-between gap-3 px-4 pt-4">
        <div className="min-w-0">
          <p className="text-[13px] text-muted">{r.periodo}</p>
          <h3 className="mt-0.5 text-[17px] font-semibold tracking-tight text-ink">{r.titolo}</h3>
          <p className="text-[13px] text-muted">{r.sottotitolo}</p>
        </div>
        <div className="flex shrink-0 flex-wrap gap-2">
          <button
            type="button"
            onClick={() => scaricaExcel(r)}
            className={`${ui.btnPrimario} ${ui.btnPiccolo}`}
          >
            <IconDownload width={15} height={15} /> Scarica Excel
          </button>
          <button
            type="button"
            onClick={() => scaricaCsvCompleto(r)}
            title="Tutto il report in un unico CSV: intestazione, osservazioni e tutti i fogli con i totali"
            className={`${ui.btnSecondario} ${ui.btnPiccolo}`}
          >
            <IconDoc width={15} height={15} /> Scarica CSV
          </button>
        </div>
      </div>

      {r.avviso && (
        <p className="mx-4 mt-3 rounded-xl bg-warnbg px-3 py-2 text-[13px] text-warn">{r.avviso}</p>
      )}

      {r.osservazioni.length > 0 && (
        <ul className="mx-4 mt-3 flex flex-col gap-1.5 rounded-xl bg-fondo px-4 py-3">
          {r.osservazioni.map((o, i) => (
            <li key={i} className="flex gap-2 text-[13px] leading-snug text-slate">
              <span className="mt-[7px] h-1.5 w-1.5 shrink-0 rounded-full bg-accent" />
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
                className={`-mb-px whitespace-nowrap border-b-2 px-3 py-2 text-[13px] font-semibold transition ${
                  i === attivo ? "border-accent text-accent" : "border-transparent text-muted hover:text-ink"
                }`}
              >
                {x.nome} <span className="font-normal text-muted">· {x.righe.length}</span>
              </button>
            ))}
          </div>
          {f && (
            <>
              <div className="overflow-x-auto">
                <table className="w-full min-w-[560px] text-[13px]">
                  <thead>
                    <tr className="bg-[#f7f7f9]">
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
                      <tr key={i} className="border-b border-line2">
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
                        <td colSpan={f.colonne.length} className="px-3 py-4 text-center text-muted">
                          Nessun dato
                        </td>
                      </tr>
                    )}
                  </tbody>
                  {f.totali && (tutte || f.righe.length <= MAX) && (
                    <tfoot>
                      <tr className="border-t border-bordo bg-[#f7f7f9] font-semibold">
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
                  <button type="button" onClick={() => setTutte((t) => !t)} className="min-h-9 text-[14px] font-medium text-accent hover:underline">
                    {tutte ? "Mostra meno" : `Mostra tutte le ${f.righe.length} righe`}
                  </button>
                ) : (
                  <span />
                )}
                <span className="text-[13px] text-muted">Anteprima · il report completo è nell&apos;Excel e nel CSV</span>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
