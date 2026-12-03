"use client";

import { useEffect, useState } from "react";
import {
  fmtEur,
  fmtNum,
  fmtQta,
  prezzoLordo,
  valoreRiga,
  isLow,
  type ProductDTO,
} from "@/lib/format";
import {
  IconClose,
  IconTrash,
  IconAlert,
  IconSpinner,
  IconChevron,
} from "@/components/icons";
import { ui } from "@/components/ui";

/** Valori già usati nel gestionale, proposti nei menu a tendina della scheda. */
export type Suggerimenti = {
  categorie: string[];
  tipologie: Record<string, string[]>; // per categoria
  fornitori: string[];
  unita: string[];
};

type Dettaglio = {
  creato: string;
  aggiornato: string;
  movimenti: {
    id: string;
    tipo: string;
    quantita: number;
    qtaPrima: number;
    qtaDopo: number;
    note: string | null;
    createdAt: string;
    utente: string | null;
  }[];
  totaleMovimenti: number;
  alias: { termine: string; usi: number }[];
  consumo30: number;
  caricato30: number;
  ultimoCarico: { createdAt: string; quantita: number; note: string | null } | null;
};

const IVA = [0, 4, 5, 10, 22];
const fmtData = new Intl.DateTimeFormat("it-IT", {
  day: "2-digit",
  month: "2-digit",
  year: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  timeZone: "Europe/Rome",
});
const fmtGiorno = new Intl.DateTimeFormat("it-IT", { day: "numeric", month: "long", year: "numeric", timeZone: "Europe/Rome" });

export function ProductDrawer({
  product,
  suggerimenti,
  onClose,
  onUpdated,
  onDeleted,
  canDelete,
}: {
  product: ProductDTO;
  suggerimenti: Suggerimenti;
  onClose: () => void;
  onUpdated: (p: ProductDTO) => void;
  onDeleted: (id: string) => void;
  canDelete: boolean;
}) {
  const [form, setForm] = useState<ProductDTO>(product);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [dettaglio, setDettaglio] = useState<Dettaglio | null>(null);
  const [erroreDettaglio, setErroreDettaglio] = useState(false);

  useEffect(() => {
    let vivo = true;
    fetch(`/api/products/${product.id}`)
      .then((r) => (r.ok ? r.json() : Promise.reject()))
      .then((d) => vivo && setDettaglio(d))
      .catch(() => vivo && setErroreDettaglio(true));
    return () => {
      vivo = false;
    };
  }, [product.id]);

  // Esc chiude la scheda
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", k);
    return () => window.removeEventListener("keydown", k);
  }, [onClose]);

  const low = isLow(form);
  const dirty = JSON.stringify(form) !== JSON.stringify(product);
  const unita = form.unita?.trim() || "pz";
  const qtaCambiata = form.quantita !== product.quantita;

  function set<K extends keyof ProductDTO>(k: K, v: ProductDTO[K]) {
    setForm((f) => ({ ...f, [k]: v }));
  }
  function bumpQty(delta: number) {
    setForm((f) => ({ ...f, quantita: Math.max(0, Math.round((f.quantita + delta) * 1000) / 1000) }));
  }

  async function save() {
    setSaving(true);
    setError(null);
    try {
      // Si inviano solo i campi cambiati: la pagina può essere aperta da tempo e
      // nel frattempo un collega (o il bot Telegram) può aver scaricato merce.
      // Rimandare la giacenza vecchia la sovrascriverebbe, perdendo quegli scarichi.
      const modifiche: Partial<ProductDTO> = {};
      for (const k of Object.keys(form) as (keyof ProductDTO)[]) {
        if (k !== "id" && form[k] !== product[k]) Object.assign(modifiche, { [k]: form[k] });
      }
      const res = await fetch(`/api/products/${product.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(modifiche),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Errore");
      onUpdated({ ...form, ...data.product });
      onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Errore durante il salvataggio");
    } finally {
      setSaving(false);
    }
  }

  async function remove() {
    if (!confirm(`Eliminare “${product.prodotto}”? Verrà cancellato anche il suo storico movimenti.`)) return;
    setDeleting(true);
    try {
      const res = await fetch(`/api/products/${product.id}`, { method: "DELETE" });
      if (!res.ok) {
        const d = await res.json().catch(() => ({}));
        throw new Error(d.error ?? "Impossibile eliminare l'articolo");
      }
      onDeleted(product.id);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Impossibile eliminare l'articolo");
      setDeleting(false);
    }
  }

  const categorie = Array.from(new Set([...suggerimenti.categorie, form.categoria].filter(Boolean)));
  const tipologie = suggerimenti.tipologie[form.categoria] ?? [];

  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      <div className="absolute inset-0 bg-ink/30 backdrop-blur-[2px]" onClick={onClose} />
      <div className="relative flex h-full w-full max-w-[860px] flex-col overflow-y-auto bg-line2/40 shadow-2xl sm:border-l sm:border-line">
        {/* Testata */}
        <div className="sticky top-0 z-10 bg-white">
          <div className={`flex items-start justify-between gap-3 px-5 py-4 sm:px-7 ${ui.testata}`}>
            <div className="min-w-0">
              <span className="text-[11.5px] font-semibold uppercase tracking-wide text-slate/80">
                {form.categoria}
                {form.tipologia ? ` › ${form.tipologia}` : ""}
                {form.zona ? ` · ${form.zona}` : ""}
              </span>
              <h2 className="mt-0.5 text-[20px] font-semibold leading-tight tracking-tight sm:text-[22px]">
                {form.prodotto}
              </h2>
              <div className="mt-2 flex flex-wrap gap-1.5">
                {low ? (
                  <span className="inline-flex items-center gap-1.5 rounded-full bg-danger/10 px-2.5 py-1 text-[11.5px] font-semibold text-danger">
                    <IconAlert width={13} height={13} /> SOTTO SCORTA
                  </span>
                ) : (
                  <span className="rounded-full bg-ink px-2.5 py-1 text-[11.5px] font-semibold text-brand">
                    {fmtQta(form.quantita, form.unita)} in magazzino
                  </span>
                )}
                {form.fornitore && (
                  <span className="rounded-full border border-line bg-white px-2.5 py-1 text-[11.5px] font-medium text-slate">
                    {form.fornitore}
                  </span>
                )}
              </div>
            </div>
            <button
              onClick={onClose}
              aria-label="Chiudi"
              className="grid size-10 shrink-0 place-items-center rounded-xl bg-ink text-brand transition hover:bg-ink/90"
            >
              <IconClose width={18} height={18} />
            </button>
          </div>
        </div>

        <div className="flex flex-col gap-5 px-5 py-5 sm:px-7">
          {/* Giacenza */}
          <section className={`${ui.card} relative p-5`}>
            <span className="absolute inset-x-0 top-0 h-1 bg-gradient-to-r from-brand via-brand/50 to-transparent" />
            <div className="flex flex-wrap items-end justify-between gap-2">
              <div>
                <p className="text-[15px] font-semibold">Giacenza</p>
                <p className="text-[12.5px] text-muted2">
                  Ogni modifica lascia un movimento di rettifica nello storico
                </p>
              </div>
              {qtaCambiata && (
                <span className="rounded-lg bg-brand/50 px-2 py-1 text-[12px] font-semibold tabular-nums">
                  {fmtNum(product.quantita)} → {fmtNum(form.quantita)} {unita}
                </span>
              )}
            </div>
            <div className="mt-4 flex flex-wrap items-center gap-2">
              {[-12, -6, -1].map((d) => (
                <BtnQta key={d} onClick={() => bumpQty(d)}>{d}</BtnQta>
              ))}
              <div className="flex items-baseline gap-2 px-1">
                <input
                  type="number"
                  inputMode="decimal"
                  step="any"
                  min={0}
                  value={form.quantita}
                  onChange={(e) => set("quantita", Math.max(0, Number(e.target.value)))}
                  className="w-28 rounded-xl border border-line bg-white py-2.5 text-center text-[26px] font-semibold tabular-nums outline-none transition focus:border-ink/40"
                />
                <span className="text-[14px] font-medium text-muted2">{unita}</span>
              </div>
              {[1, 6, 12].map((d) => (
                <BtnQta key={d} onClick={() => bumpQty(d)}>+{d}</BtnQta>
              ))}
            </div>
          </section>

          {/* Numeri */}
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Box label="Prezzo netto" value={fmtEur(form.prezzoUnit)} sotto={`per ${unita}`} />
            <Box label="Prezzo IVA incl." value={fmtEur(prezzoLordo(form.prezzoUnit, form.ivaRate))} sotto={`IVA ${form.ivaRate}%`} />
            <Box label="Valore in magazzino" value={fmtEur(valoreRiga(form.prezzoUnit, form.ivaRate, form.quantita))} sotto="IVA inclusa" />
            <Box
              label="Consumo 30 giorni"
              value={dettaglio ? fmtQta(dettaglio.consumo30, form.unita) : "…"}
              sotto={dettaglio ? `caricati ${fmtQta(dettaglio.caricato30, form.unita)}` : ""}
            />
          </div>

          <div className="grid gap-5 lg:grid-cols-2">
            {/* Dati articolo */}
            <section className={`${ui.card} flex flex-col gap-3.5 p-5`}>
              <p className="text-[15px] font-semibold">Dati articolo</p>
              <Field label="Nome prodotto">
                <input value={form.prodotto} onChange={(e) => set("prodotto", e.target.value)} className={inputCls} />
              </Field>
              <div className="grid grid-cols-2 gap-3">
                <Field label="Categoria">
                  <select value={form.categoria} onChange={(e) => set("categoria", e.target.value)} className={inputCls}>
                    {categorie.map((c) => (
                      <option key={c} value={c}>{c}</option>
                    ))}
                  </select>
                </Field>
                <Field label="Sottocategoria">
                  <ComboBox
                    value={form.tipologia ?? ""}
                    onChange={(v) => set("tipologia", v || null)}
                    opzioni={tipologie}
                    placeholder="Rosso, Gin…"
                  />
                </Field>
              </div>
              <Field label="Fornitore">
                <ComboBox
                  value={form.fornitore ?? ""}
                  onChange={(v) => set("fornitore", v || null)}
                  opzioni={suggerimenti.fornitori}
                  placeholder="Scrivi o scegli"
                />
              </Field>
              <div className="grid grid-cols-2 gap-3">
                <Field label="Unità di misura">
                  <ComboBox
                    value={form.unita ?? ""}
                    onChange={(v) => set("unita", v || null)}
                    opzioni={suggerimenti.unita}
                    placeholder="pz"
                  />
                </Field>
                <Field label="Zona / regione">
                  <input
                    value={form.zona ?? ""}
                    onChange={(e) => set("zona", e.target.value || null)}
                    className={inputCls}
                    placeholder="Sicilia…"
                  />
                </Field>
              </div>
            </section>

            {/* Prezzi e scorte */}
            <section className={`${ui.card} flex flex-col gap-3.5 p-5`}>
              <p className="text-[15px] font-semibold">Prezzi e scorta minima</p>
              <div className="grid grid-cols-2 gap-3">
                <Field label={`Prezzo netto € / ${unita}`}>
                  <input
                    type="number"
                    inputMode="decimal"
                    step="0.01"
                    min={0}
                    value={form.prezzoUnit}
                    onChange={(e) => set("prezzoUnit", Number(e.target.value))}
                    className={inputCls}
                  />
                </Field>
                <Field label="IVA">
                  <select value={form.ivaRate} onChange={(e) => set("ivaRate", Number(e.target.value))} className={inputCls}>
                    {Array.from(new Set([...IVA, form.ivaRate])).map((v) => (
                      <option key={v} value={v}>{v}%</option>
                    ))}
                  </select>
                </Field>
              </div>
              <Field label={`Soglia minima (${unita})`}>
                <input
                  type="number"
                  inputMode="decimal"
                  step="any"
                  min={0}
                  value={form.sogliaMin}
                  onChange={(e) => set("sogliaMin", Number(e.target.value))}
                  className={inputCls}
                />
              </Field>
              <p className="text-[12px] text-muted2">
                Sotto questa quantità l&apos;articolo compare tra quelli da riordinare. 0 = nessun avviso.
              </p>
              {dettaglio && (
                <div className="mt-auto grid grid-cols-2 gap-2 border-t border-line pt-3 text-[12.5px]">
                  <Info label="Ultimo carico">
                    {dettaglio.ultimoCarico
                      ? `${fmtGiorno.format(new Date(dettaglio.ultimoCarico.createdAt))} · ${fmtQta(dettaglio.ultimoCarico.quantita, form.unita)}`
                      : "—"}
                  </Info>
                  <Info label="Creato il">{fmtGiorno.format(new Date(dettaglio.creato))}</Info>
                </div>
              )}
            </section>
          </div>

          {/* Soprannomi del bot */}
          {dettaglio && dettaglio.alias.length > 0 && (
            <section className={`${ui.card} p-5`}>
              <p className="text-[15px] font-semibold">Come lo chiamano i ragazzi</p>
              <p className="text-[12.5px] text-muted2">Soprannomi che il bot dei consumi riconosce da solo</p>
              <div className="mt-3 flex flex-wrap gap-1.5">
                {dettaglio.alias.map((a) => (
                  <span key={a.termine} className="rounded-full border border-line bg-line2/60 px-3 py-1 text-[12.5px]">
                    «{a.termine}» <span className="text-muted2">· {a.usi}×</span>
                  </span>
                ))}
              </div>
            </section>
          )}

          {/* Storico */}
          <section className={`${ui.card}`}>
            <div className="flex items-baseline justify-between gap-2 px-5 pt-5">
              <p className="text-[15px] font-semibold">Ultimi movimenti</p>
              {dettaglio && (
                <span className="text-[12px] text-muted2">
                  {dettaglio.totaleMovimenti > dettaglio.movimenti.length
                    ? `ultimi ${dettaglio.movimenti.length} di ${dettaglio.totaleMovimenti}`
                    : `${dettaglio.totaleMovimenti} in tutto`}
                </span>
              )}
            </div>
            <div className="mt-3">
              {!dettaglio && !erroreDettaglio && (
                <p className="flex items-center gap-2 px-5 pb-5 text-[13px] text-muted2">
                  <IconSpinner width={16} height={16} /> Carico lo storico…
                </p>
              )}
              {erroreDettaglio && <p className="px-5 pb-5 text-[13px] text-danger">Storico non disponibile.</p>}
              {dettaglio && dettaglio.movimenti.length === 0 && (
                <p className="px-5 pb-5 text-[13px] text-muted2">Nessun movimento registrato.</p>
              )}
              {dettaglio && dettaglio.movimenti.length > 0 && (
                <ul className="divide-y divide-line border-t border-line">
                  {dettaglio.movimenti.map((m) => {
                    const piu = m.qtaDopo >= m.qtaPrima;
                    return (
                      <li key={m.id} className="flex items-start gap-3 px-5 py-2.5">
                        <span
                          className={`mt-0.5 w-[78px] shrink-0 rounded-md px-1.5 py-0.5 text-center text-[10.5px] font-bold uppercase tracking-wide ${
                            m.tipo === "CARICO" ? "bg-brand/60 text-ink" : m.tipo === "SCARICO" ? "bg-ink text-brand" : "bg-line2 text-slate"
                          }`}
                        >
                          {m.tipo}
                        </span>
                        <div className="min-w-0 flex-1">
                          <p className="text-[13px] font-semibold tabular-nums">
                            {piu ? "+" : "−"}
                            {fmtNum(m.quantita)} {unita}
                            <span className="ml-2 font-normal text-muted2">
                              {fmtNum(m.qtaPrima)} → {fmtNum(m.qtaDopo)}
                            </span>
                          </p>
                          {m.note && <p className="truncate text-[12px] text-slate">{m.note}</p>}
                        </div>
                        <div className="shrink-0 text-right text-[11.5px] text-muted2">
                          <p className="tabular-nums">{fmtData.format(new Date(m.createdAt))}</p>
                          {m.utente && <p>{m.utente}</p>}
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          </section>

          {error && (
            <p className="rounded-xl border border-danger/20 bg-danger/10 px-3 py-2 text-[13px] font-medium text-danger">
              {error}
            </p>
          )}

          {canDelete && (
            <button
              onClick={remove}
              disabled={deleting}
              className="flex items-center justify-center gap-2 rounded-xl border border-danger/25 bg-white py-2.5 text-[13px] font-semibold text-danger transition hover:bg-danger/5 disabled:opacity-60"
            >
              <IconTrash width={16} height={16} /> Elimina articolo
            </button>
          )}
        </div>

        {/* Salva */}
        <div className="sticky bottom-0 mt-auto flex gap-3 border-t border-line bg-white px-5 py-4 sm:px-7">
          {dirty && (
            <button onClick={() => setForm(product)} className={`${ui.btnSecondario} py-3.5`}>
              Annulla
            </button>
          )}
          <button
            onClick={save}
            disabled={!dirty || saving}
            className={`${ui.btnPrimario} flex-1 py-3.5 text-[15px] disabled:cursor-not-allowed`}
          >
            {saving && <IconSpinner width={18} height={18} />}
            {dirty ? "Salva modifiche" : "Nessuna modifica"}
          </button>
        </div>
      </div>
    </div>
  );
}

const inputCls = `${ui.input} px-3 text-[14px]`;

/**
 * Campo di testo con menu a tendina: si può scrivere liberamente oppure
 * scegliere uno dei valori già usati nel gestionale (filtrati mentre si scrive).
 */
function ComboBox({
  value,
  onChange,
  opzioni,
  placeholder,
}: {
  value: string;
  onChange: (v: string) => void;
  opzioni: string[];
  placeholder?: string;
}) {
  const [aperto, setAperto] = useState(false);
  const [filtra, setFiltra] = useState(false);
  const q = value.trim().toLowerCase();
  const visibili = (filtra && q ? opzioni.filter((o) => o.toLowerCase().includes(q)) : opzioni).slice(0, 80);

  return (
    <div className="relative">
      <input
        value={value}
        placeholder={placeholder}
        onChange={(e) => {
          onChange(e.target.value);
          setFiltra(true);
          setAperto(true);
        }}
        onFocus={() => {
          setFiltra(false);
          setAperto(true);
        }}
        onBlur={() => setTimeout(() => setAperto(false), 150)}
        onKeyDown={(e) => e.key === "Escape" && (e.stopPropagation(), setAperto(false))}
        className={`${inputCls} pr-9`}
      />
      <button
        type="button"
        tabIndex={-1}
        aria-label="Mostra le opzioni"
        onMouseDown={(e) => {
          e.preventDefault();
          setFiltra(false);
          setAperto((a) => !a);
        }}
        className="absolute inset-y-0 right-0 grid w-9 place-items-center text-muted2 hover:text-ink"
      >
        <IconChevron width={16} height={16} className={`transition ${aperto ? "-rotate-90" : "rotate-90"}`} />
      </button>
      {aperto && visibili.length > 0 && (
        <ul className="absolute left-0 right-0 top-full z-20 mt-1 max-h-56 overflow-y-auto rounded-xl border border-line bg-white py-1 shadow-lg">
          {visibili.map((o) => (
            <li key={o}>
              <button
                type="button"
                onMouseDown={(e) => {
                  e.preventDefault();
                  onChange(o);
                  setAperto(false);
                }}
                className={`block w-full px-3 py-2 text-left text-[13.5px] hover:bg-brand/30 ${
                  o === value ? "font-semibold" : ""
                }`}
              >
                {o}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function BtnQta({ children, onClick }: { children: React.ReactNode; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className="h-11 min-w-11 rounded-xl bg-ink px-2.5 text-[14px] font-semibold tabular-nums text-brand transition hover:bg-ink/90"
    >
      {children}
    </button>
  );
}

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="flex flex-col gap-1.5">
      <span className={ui.etichetta}>{label}</span>
      {children}
    </label>
  );
}

function Info({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <p className={ui.etichetta}>{label}</p>
      <p className="mt-0.5 font-medium">{children}</p>
    </div>
  );
}

function Box({ label, value, sotto }: { label: string; value: string; sotto?: string }) {
  return (
    <div className="rounded-xl border border-line bg-white p-3.5 shadow-[0_1px_2px_rgba(16,24,40,.04)]">
      <p className="text-[11.5px] font-medium text-muted2">{label}</p>
      <p className="mt-0.5 text-[17px] font-semibold tabular-nums">{value}</p>
      {sotto && <p className="text-[11.5px] text-muted2">{sotto}</p>}
    </div>
  );
}
