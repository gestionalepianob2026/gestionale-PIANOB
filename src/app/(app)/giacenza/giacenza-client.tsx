"use client";

import { useMemo, useState } from "react";
import { fmtNum, fmtQta, isLow, nomeCategoria, type ProductDTO } from "@/lib/format";
import {
  IconSearch,
  IconClose,
  IconArrowUp,
  IconArrowDown,
  IconCheck,
  IconSpinner,
  } from "@/components/icons";
import { PageHeader, ui } from "@/components/ui";
import { MessaggioTab, type MessaggioTelegram } from "./messaggio-tab";
import { ScaricaLink } from "@/components/ScaricaLink";
import { CategoriaFiltro, matchCategoria } from "@/components/CategoriaFiltro";

type Tipo = "CARICO" | "SCARICO";
type Draft = { tipo: Tipo; value: number };
type Mode = "MANUALE" | "MESSAGGIO";

const LIMIT = 120;

function parseNum(s: string): number | undefined {
  const t = s.trim();
  if (!t) return undefined;
  const n = Number(t.replace(",", "."));
  return Number.isFinite(n) ? n : undefined;
}

function nuovaGiacenza(attuale: number, d: Draft): number {
  if (d.tipo === "CARICO") return attuale + d.value;
  return Math.max(0, attuale - d.value); // SCARICO
}

export function GiacenzaClient({
  initialProducts,
  telegram,
}: {
  initialProducts: ProductDTO[];
  telegram: MessaggioTelegram[];
}) {
  const [products, setProducts] = useState(initialProducts);
  const [mode, setMode] = useState<Mode>("MESSAGGIO");
  const [search, setSearch] = useState("");
  const [activeCat, setActiveCat] = useState<string | null>(null);
  const [activeSub, setActiveSub] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [qtyInput, setQtyInput] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // dati riletti dal server (tornando nell'app dopo un po')
  const [visti, setVisti] = useState(initialProducts);
  if (visti !== initialProducts) {
    setVisti(initialProducts);
    setProducts(initialProducts);
  }

  const byId = useMemo(
    () => new Map(products.map((p) => [p.id, p])),
    [products],
  );

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return products.filter((p) => {
      if (!matchCategoria(p, activeCat, activeSub)) return false;
      if (q) {
        const hay = `${p.prodotto} ${p.fornitore ?? ""} ${p.categoria}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [products, search, activeCat, activeSub]);

  const draftEntries = Object.entries(drafts);
  const nDraft = draftEntries.length;

  function showToast(msg: string) {
    setToast(msg);
    setTimeout(() => setToast(null), 4000);
  }

  function applyUpdates(upd: { id: string; quantita: number }[]) {
    const map = new Map(upd.map((x) => [x.id, x.quantita]));
    setProducts((prev) =>
      prev.map((p) => (map.has(p.id) ? { ...p, quantita: map.get(p.id)! } : p)),
    );
  }

  function setMovDraft(p: ProductDTO, tipo: "CARICO" | "SCARICO") {
    const v = parseNum(qtyInput[p.id] ?? "");
    if (v === undefined || v <= 0) return;
    setDrafts((d) => ({ ...d, [p.id]: { tipo, value: v } }));
    setQtyInput((q) => ({ ...q, [p.id]: "" }));
  }

  function removeDraft(id: string) {
    setDrafts((d) => {
      const next = { ...d };
      delete next[id];
      return next;
    });
    setQtyInput((q) => ({ ...q, [id]: "" }));
  }

  async function submit() {
    if (nDraft === 0) return;
    setSaving(true);
    setError(null);
    try {
      const movimenti = draftEntries.map(([productId, d]) => ({
        productId,
        tipo: d.tipo,
        quantita: d.value,
      }));
      const res = await fetch("/api/movimenti", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ movimenti }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Errore");
      applyUpdates(data.products);
      setDrafts({});
      setQtyInput({});
      showToast(
        `${data.count} ${data.count === 1 ? "movimento registrato" : "movimenti registrati"} · giacenze aggiornate`,
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : "Errore durante il salvataggio");
    } finally {
      setSaving(false);
    }
  }

  const modalita = (
    <div role="group" aria-label="Modalità" className="grid grid-cols-2 gap-0.5 rounded-[9px] bg-velo p-0.5">
      <button
        type="button"
        aria-pressed={mode === "MESSAGGIO"}
        onClick={() => setMode("MESSAGGIO")}
        className={mode === "MESSAGGIO" ? ui.segmentoAttivo : ui.segmento}
      >
        Da messaggio
      </button>
      <button
        type="button"
        aria-pressed={mode === "MANUALE"}
        onClick={() => setMode("MANUALE")}
        className={mode === "MANUALE" ? ui.segmentoAttivo : ui.segmento}
      >
        Manuale
      </button>
    </div>
  );

  return (
    <div className={`flex flex-col gap-6 ${mode === "MANUALE" && nDraft > 0 ? "max-lg:pb-16" : ""}`}>
      <PageHeader
        titolo="Consumi"
        sottotitolo="Togli i prodotti usati nel turno, oppure incolla il messaggio dei ragazzi e lo scarico si prepara da solo."
        azioni={
          // sul telefono lo stesso file si scarica dall'Inventario
          <ScaricaLink href="/api/products/export" className={`${ui.btnSecondario} max-md:!hidden`} icona>
            Esporta CSV
          </ScaricaLink>
        }
      />

      {mode === "MESSAGGIO" ? (
        <MessaggioTab
          modalita={modalita}
          telegram={telegram}
          products={products}
          onApplied={applyUpdates}
          onToast={showToast}
        />
      ) : (
        <div className="grid items-start gap-5 lg:grid-cols-[minmax(340px,400px)_minmax(0,1fr)]">
          <div className="flex min-w-0 flex-col gap-5 lg:sticky lg:top-[84px]">
            <section className={`${ui.card} flex flex-col gap-4 p-5`}>
              {modalita}
              <div className="relative">
                <IconSearch width={16} height={16} className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-muted2" />
                <input
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  aria-label="Cerca prodotto"
                  placeholder="Cerca prodotto, fornitore…"
                  className={`${ui.input} !pl-10 !pr-10`}
                />
                {search && (
                  <button
                    type="button"
                    aria-label="Cancella la ricerca"
                    onClick={() => setSearch("")}
                    className="absolute right-1.5 top-1/2 grid size-8 -translate-y-1/2 place-items-center text-muted2 hover:text-ink"
                  >
                    <IconClose width={15} height={15} />
                  </button>
                )}
              </div>
              <CategoriaFiltro
                products={products}
                cat={activeCat}
                sub={activeSub}
                onChange={(c, sc) => {
                  setActiveCat(c);
                  setActiveSub(sc);
                }}
              />
            </section>

            {error && <p className={ui.errore}>{error}</p>}

            {/* Modifiche in attesa di essere salvate */}
            {nDraft > 0 && (
              <section className={ui.card}>
                <div className="flex items-center justify-between px-5 pb-1 pt-4">
                  <h2 className="text-[17px] font-semibold">
                    {nDraft} {nDraft === 1 ? "modifica" : "modifiche"} da salvare
                  </h2>
                  <button
                    type="button"
                    onClick={() => {
                      setDrafts({});
                      setQtyInput({});
                    }}
                    className="min-h-9 text-[14px] text-accent hover:underline"
                  >
                    Svuota
                  </button>
                </div>
                <ul className="max-h-[320px] overflow-y-auto">
                  {draftEntries.map(([id, d]) => {
                    const p = byId.get(id);
                    if (!p) return null;
                    return (
                      <li key={id} className={`${ui.riga} px-5 py-2.5`}>
                        <span className="min-w-0">
                          <span className="block truncate text-[15px] font-medium">{p.prodotto}</span>
                          <span className="block text-[13px] tabular-nums text-muted">
                            <TipoLabel tipo={d.tipo} /> {fmtNum(d.value)} · {fmtNum(p.quantita)} →{" "}
                            <b className="font-semibold text-ink">{fmtNum(nuovaGiacenza(p.quantita, d))}</b>
                          </span>
                        </span>
                        <button
                          type="button"
                          aria-label={`Togli ${p.prodotto} dalle modifiche`}
                          onClick={() => removeDraft(id)}
                          className="grid size-9 shrink-0 place-items-center rounded-full text-muted2 transition hover:bg-velo hover:text-danger"
                        >
                          <IconClose width={15} height={15} />
                        </button>
                      </li>
                    );
                  })}
                </ul>
                <div className="hidden p-5 pt-3 lg:block">
                  <button type="button" onClick={submit} disabled={saving} className={`${ui.btnPrimario} w-full`}>
                    {saving && <IconSpinner width={17} height={17} />}
                    Salva giacenze
                  </button>
                </div>
              </section>
            )}
          </div>

          {/* Elenco prodotti */}
          <section aria-label="Prodotti" className={`${ui.card} min-w-0`}>
            {filtered.slice(0, LIMIT).map((p) => {
              const draft = drafts[p.id];
              return (
                <div
                  key={p.id}
                  className={`flex flex-wrap items-center gap-x-4 gap-y-2.5 border-b border-line2 px-5 py-3.5 last:border-0 ${draft ? "bg-accent-soft" : ""}`}
                >
                  <div className="min-w-0 flex-[1_1_220px]">
                    <p className="truncate text-[15px] font-medium" title={p.prodotto}>{p.prodotto}</p>
                    <p className="truncate text-[13px] text-muted">
                      {nomeCategoria(p.categoria)}
                      {p.fornitore ? ` · ${p.fornitore}` : ""}
                    </p>
                    <p className="mt-0.5 text-[13px] tabular-nums text-muted">
                      In magazzino{" "}
                      <b className={`font-semibold ${p.quantita <= 0 ? "text-danger" : isLow(p) ? "text-warn" : "text-ink"}`}>
                        {fmtQta(p.quantita, p.unita)}
                      </b>
                      {draft && (
                        <>
                          {" → "}
                          <b className="font-semibold text-accent">{fmtQta(nuovaGiacenza(p.quantita, draft), p.unita)}</b>
                        </>
                      )}
                    </p>
                  </div>
                  <div className="flex items-center gap-2 max-sm:w-full">
                    <input
                      type="number"
                      inputMode="decimal"
                      min={0}
                      step="any"
                      value={qtyInput[p.id] ?? ""}
                      onChange={(e) => setQtyInput((q) => ({ ...q, [p.id]: e.target.value }))}
                      onKeyDown={(e) => {
                        if (e.key === "Enter") setMovDraft(p, "SCARICO");
                      }}
                      aria-label={`Quantità per ${p.prodotto}`}
                      placeholder="0"
                      className={`${ui.input} !w-[76px] shrink-0 text-center font-semibold tabular-nums ${draft ? "!bg-white" : ""}`}
                    />
                    <button type="button" onClick={() => setMovDraft(p, "SCARICO")} className={`${ui.btnPericolo} max-sm:flex-1`}>
                      <IconArrowDown width={15} height={15} /> Togli
                    </button>
                    <button type="button" onClick={() => setMovDraft(p, "CARICO")} className={`${ui.btnSecondario} max-sm:flex-1`}>
                      <IconArrowUp width={15} height={15} /> Aggiungi
                    </button>
                  </div>
                </div>
              );
            })}
            {filtered.length === 0 && <p className="px-5 py-12 text-center text-[15px] text-muted">Nessun prodotto trovato.</p>}
            {filtered.length > LIMIT && (
              <p className="px-5 py-3.5 text-center text-[13px] text-muted">
                Mostrati i primi {LIMIT} di {filtered.length}. Cerca per nome per trovare gli altri.
              </p>
            )}
          </section>
        </div>
      )}

      {/* Barra di salvataggio su telefono */}
      {mode === "MANUALE" && nDraft > 0 && (
        <div className="fixed inset-x-0 bottom-[calc(var(--barra)+12px)] z-20 px-4 lg:hidden">
          <button type="button" onClick={submit} disabled={saving} className={`${ui.btnPrimario} !min-h-14 w-full shadow-[0_8px_24px_rgba(0,113,227,.35)]`}>
            {saving && <IconSpinner width={17} height={17} />}
            Salva giacenze ({nDraft})
          </button>
        </div>
      )}

      {/* Toast esito */}
      {toast && (
        <div className="fixed inset-x-0 bottom-[calc(var(--barra)+80px)] z-50 flex justify-center px-4 lg:bottom-6">
          <div className="flex items-center gap-2 rounded-full bg-ink px-5 py-3 text-[14px] font-medium text-white shadow-xl" role="status">
            <IconCheck width={16} height={16} />
            {toast}
          </div>
        </div>
      )}
    </div>
  );
}

function TipoLabel({ tipo }: { tipo: Tipo }) {
  const map = {
    CARICO: { t: "Aggiunto", c: "text-ok" },
    SCARICO: { t: "Tolto", c: "text-danger" },
  } as const;
  const { t, c } = map[tipo];
  return <span className={`font-semibold ${c}`}>{t}</span>;
}
