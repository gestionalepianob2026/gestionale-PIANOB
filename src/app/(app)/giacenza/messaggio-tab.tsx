"use client";

import { useMemo, useRef, useState } from "react";
import { fmtNum, type ProductDTO } from "@/lib/format";
import { ProductPicker } from "@/components/ProductPicker";
import { IconClose, IconSpinner, IconAlert, IconMessaggio } from "@/components/icons";
import { Stato, ui, type TonoStato } from "@/components/ui";

export type MessaggioTelegram = {
  id: string;
  mittente: string;
  gruppo: string;
  testo: string;
  annullato: boolean;
  createdAt: string;
  righe: { id: string; termine: string; qta: number; stato: string; prodotto: string | null }[];
};

const fmtGiorno = new Intl.DateTimeFormat("it-IT", { timeZone: "Europe/Rome", day: "numeric", month: "short" });
const fmtGiornoOra = new Intl.DateTimeFormat("it-IT", {
  timeZone: "Europe/Rome",
  day: "numeric",
  month: "long",
  hour: "2-digit",
  minute: "2-digit",
});
const conta = (m: MessaggioTelegram, stato: string) => m.righe.filter((r) => r.stato === stato).length;

type Fonte = "alias" | "diretto" | "ai" | "nessuno";
type RigaConsumo = {
  termine: string;
  qta: number;
  raw: string;
  productId: string | null;
  prodotto: string | null;
  categoria: string | null;
  confidenza: number;
  fonte: Fonte;
};

const ESEMPIO = `3 mango mara
2 pesca
5 panna
12 san pell
4 crodino
12 coca zero`;

export function MessaggioTab({
  modalita,
  telegram,
  products,
  onApplied,
  onToast,
}: {
  /** selettore "Da messaggio / Manuale", in cima alla colonna sinistra */
  modalita: React.ReactNode;
  telegram: MessaggioTelegram[];
  products: ProductDTO[];
  onApplied: (upd: { id: string; quantita: number }[]) => void;
  onToast: (msg: string) => void;
}) {
  const [testo, setTesto] = useState("");
  const [analyzing, setAnalyzing] = useState(false);
  const [applying, setApplying] = useState(false);
  const [righe, setRighe] = useState<RigaConsumo[] | null>(null);
  const [ignorate, setIgnorate] = useState<string[]>([]);
  const [info, setInfo] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pickerFor, setPickerFor] = useState<number | null>(null);

  const [msgId, setMsgId] = useState<string | null>(telegram[0]?.id ?? null);
  const destra = useRef<HTMLDivElement>(null);
  const messaggio = telegram.find((m) => m.id === msgId) ?? null;

  // su telefono la colonna destra è sotto: ci si arriva da soli
  function mostraDestra() {
    setTimeout(() => {
      if (window.matchMedia("(max-width: 1023px)").matches)
        destra.current?.scrollIntoView({ behavior: "smooth", block: "start" });
    }, 50);
  }

  const byId = useMemo(
    () => new Map(products.map((p) => [p.id, p])),
    [products],
  );

  async function analizza(daAnalizzare = testo) {
    if (!daAnalizzare.trim()) return;
    setAnalyzing(true);
    setError(null);
    setInfo(null);
    try {
      const res = await fetch("/api/consumi/parse", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ testo: daAnalizzare }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Errore");
      setRighe(data.righe as RigaConsumo[]);
      setIgnorate(data.ignorate ?? []);
      setInfo(data.messaggioAI ?? null);
      mostraDestra();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Errore durante l'analisi");
    } finally {
      setAnalyzing(false);
    }
  }

  function setQta(i: number, v: string) {
    const n = Number(v.replace(",", "."));
    setRighe((rs) =>
      rs
        ? rs.map((r, idx) =>
            idx === i ? { ...r, qta: Number.isFinite(n) ? n : 0 } : r,
          )
        : rs,
    );
  }

  function assegna(i: number, p: ProductDTO) {
    const termine = righe?.[i]?.termine;
    // Memorizza SUBITO l'abbinamento (non solo allo scarico): la prossima volta
    // lo stesso soprannome verrà riconosciuto da solo.
    if (termine) {
      fetch("/api/consumi/alias", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ termine, productId: p.id }),
      })
        .then((res) => {
          if (!res.ok) throw new Error();
          setRighe((rs) =>
            rs
              ? rs.map((r) =>
                  r.termine === termine && r.productId === p.id
                    ? { ...r, fonte: "alias" }
                    : r,
                )
              : rs,
          );
          onToast(`Memorizzato: «${termine}» = ${p.prodotto}`);
        })
        .catch(() =>
          setInfo(
            "Non sono riuscito a memorizzare l'abbinamento: verrà riprovato quando confermi lo scarico.",
          ),
        );
    }
    setRighe((rs) =>
      rs
        ? rs.map((r, idx) =>
            idx === i
              ? {
                  ...r,
                  productId: p.id,
                  prodotto: p.prodotto,
                  categoria: p.categoria,
                  fonte: "nessuno",
                  confidenza: 1,
                }
              : r,
          )
        : rs,
    );
    setPickerFor(null);
  }

  function pulisci() {
    setTesto("");
    setRighe(null);
    setIgnorate([]);
    setInfo(null);
    setError(null);
  }

  /** Porta le righe saltate dal bot nel riquadro a sinistra e le analizza. */
  function rivedi(m: MessaggioTelegram) {
    const saltate = m.righe
      .filter((r) => r.stato === "SALTATA")
      .map((r) => `${String(r.qta).replace(".", ",")} ${r.termine}`)
      .join("\n");
    setTesto(saltate);
    void analizza(saltate);
  }

  function rimuovi(i: number) {
    setRighe((rs) => (rs ? rs.filter((_, idx) => idx !== i) : rs));
  }

  const pronte = righe?.filter((r) => r.productId && r.qta > 0) ?? [];
  const daAbbinare = righe?.filter((r) => !r.productId).length ?? 0;

  async function applica() {
    if (pronte.length === 0) return;
    setApplying(true);
    setError(null);
    try {
      const res = await fetch("/api/consumi/applica", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          righe: pronte.map((r) => ({
            productId: r.productId,
            qta: r.qta,
            // Non impara alias da suggerimenti AI poco sicuri (evita di
            // memorizzare per sempre un abbinamento sbagliato).
            termine:
              r.fonte === "ai" && r.confidenza < 0.7 ? undefined : r.termine,
          })),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Errore");
      onApplied(data.products);
      onToast(
        `${data.count} prodotti scaricati${data.aliasSalvati ? ` · ${data.aliasSalvati} soprannomi memorizzati` : ""}`,
      );
      setRighe(null);
      setIgnorate([]);
      setTesto("");
      setInfo(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Errore durante il salvataggio");
    } finally {
      setApplying(false);
    }
  }

  return (
    <div className="grid items-start gap-5 lg:grid-cols-[minmax(340px,1fr)_minmax(0,2fr)]">
      {/* Colonna sinistra: messaggio da incollare + messaggi del gruppo */}
      <section className={`${ui.card} flex min-w-0 flex-col gap-4 p-5`}>
        {modalita}
        <label htmlFor="msg" className="text-[14px] leading-[1.45] text-slate">
          Incolla il messaggio, un prodotto per riga (es. <strong className="font-semibold">12 san pell</strong>). L&apos;AI
          riconosce i soprannomi: tu controlli e confermi.
        </label>
        <textarea
          id="msg"
          value={testo}
          onChange={(e) => setTesto(e.target.value)}
          rows={7}
          placeholder={ESEMPIO}
          className={`${ui.input} resize-y !px-4 !py-3.5 !text-[16px] leading-[1.55]`}
        />
        <div className="flex items-center gap-2">
          <button type="button" onClick={() => void analizza()} disabled={analyzing || !testo.trim()} className={ui.btnPrimario}>
            {analyzing && <IconSpinner width={17} height={17} />}
            {analyzing ? "Analisi in corso…" : "Analizza messaggio"}
          </button>
          {testo && !analyzing && (
            <button type="button" onClick={pulisci} className="min-h-11 px-3 text-[14px] font-medium text-accent hover:underline">
              Pulisci
            </button>
          )}
        </div>
        {error && <p className={ui.errore}>{error}</p>}

        {telegram.length > 0 && (
          <div className="-mx-1 flex flex-col gap-1 border-t border-line2 pt-3">
            <h2 className={`px-3 pb-1 pt-1 font-normal ${ui.cap}`}>Dal gruppo Telegram</h2>
            <div className="flex max-h-[420px] flex-col gap-1 overflow-y-auto px-px">
              {telegram.map((m) => {
                const on = !righe && m.id === msgId;
                const saltate = conta(m, "SALTATA");
                const attesa = conta(m, "IN_ATTESA");
                return (
                  <button
                    key={m.id}
                    type="button"
                    aria-current={on ? "true" : undefined}
                    onClick={() => {
                      setMsgId(m.id);
                      setRighe(null);
                      setIgnorate([]);
                      setInfo(null);
                      mostraDestra();
                    }}
                    className={`grid w-full shrink-0 grid-cols-[36px_minmax(0,1fr)_auto] items-start gap-3 rounded-xl px-3 py-3 text-left text-[14px] transition ${
                      on ? "bg-accent text-white" : "hover:bg-fondo"
                    }`}
                  >
                    <span className={`grid size-9 place-items-center rounded-full ${on ? "bg-white/20" : "bg-accent-soft text-accent"}`}>
                      <IconMessaggio width={17} height={17} />
                    </span>
                    <span className="min-w-0">
                      <span className="block truncate font-semibold">{m.mittente}</span>
                      <span className={`mt-0.5 block text-[13px] leading-[1.4] ${on ? "text-white/85" : "text-muted"}`}>
                        {m.annullato
                          ? "annullato"
                          : [
                              `${conta(m, "APPLICATA")} scaricate`,
                              attesa > 0 && `${attesa} in attesa`,
                              saltate > 0 && `${saltate} saltate`,
                            ]
                              .filter(Boolean)
                              .join(" · ")}
                      </span>
                    </span>
                    <span className={`whitespace-nowrap text-[12px] ${on ? "text-white/85" : "text-muted"}`}>
                      {fmtGiorno.format(new Date(m.createdAt))}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </section>

      {/* Colonna destra: righe riconosciute, oppure il messaggio scelto */}
      <div ref={destra} className="flex min-w-0 scroll-mt-20 flex-col gap-4">
        {info && (
          <p className={`flex items-start gap-2 ${ui.avviso}`}>
            <IconAlert width={16} height={16} className="mt-0.5 shrink-0" />
            {info}
          </p>
        )}

        {righe ? (
          <section className={ui.card} aria-label="Righe riconosciute">
            <div className="flex flex-wrap items-center justify-between gap-2 px-5 pb-3 pt-5 sm:px-6">
              <h2 className="text-[22px] font-semibold tracking-[-0.01em]">
                {righe.length} {righe.length === 1 ? "riga riconosciuta" : "righe riconosciute"}
              </h2>
              {daAbbinare > 0 && (
                <span className="rounded-full bg-warnbg px-3 py-1 text-[13px] font-semibold text-warn">{daAbbinare} da abbinare</span>
              )}
            </div>
            <div className="border-t border-line2">
              {righe.map((r, i) => {
                const prod = r.productId ? byId.get(r.productId) : null;
                const nuova = prod ? Math.max(0, prod.quantita - r.qta) : null;
                return (
                  <div
                    key={i}
                    className={`flex flex-wrap items-center gap-x-3 gap-y-2 border-b border-line2 px-5 py-3 sm:px-6 ${r.productId ? "" : "bg-warnbg/60"}`}
                  >
                    <input
                      type="number"
                      inputMode="decimal"
                      min={0}
                      step="any"
                      value={r.qta}
                      onChange={(e) => setQta(i, e.target.value)}
                      aria-label={`Quantità per ${r.termine}`}
                      className={`${ui.input} !w-[72px] shrink-0 !px-2 text-center font-semibold tabular-nums ${r.productId ? "" : "!bg-white"}`}
                    />
                    <div className="min-w-0 flex-[1_1_180px]">
                      <p className={`truncate text-[15px] font-medium ${r.prodotto ? "" : "text-warn"}`}>
                        {r.prodotto ?? "Nessun prodotto abbinato"}
                      </p>
                      <p className="truncate text-[13px] text-muted">
                        «{r.termine}»
                        {nuova !== null && (
                          <span className="tabular-nums">
                            {" "}
                            · {fmtNum(prod!.quantita)} → {fmtNum(nuova)}
                          </span>
                        )}
                      </p>
                    </div>
                    <span className="text-[13px]">
                      <FonteBadge fonte={r.fonte} conf={r.confidenza} matched={!!r.productId} />
                    </span>
                    <div className="ml-auto flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        onClick={() => setPickerFor(i)}
                        className={`${r.productId ? ui.btnSecondario : ui.btnPrimario} ${ui.btnPiccolo}`}
                      >
                        {r.productId ? "Cambia" : "Scegli"}
                      </button>
                      <button
                        type="button"
                        aria-label={`Rimuovi ${r.termine}`}
                        onClick={() => rimuovi(i)}
                        className="grid size-9 place-items-center rounded-full text-muted2 transition hover:bg-velo hover:text-danger"
                      >
                        <IconClose width={15} height={15} />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
            {ignorate.length > 0 && (
              <details className="border-b border-line2 px-5 py-3 sm:px-6">
                <summary className="text-[14px] text-muted">{ignorate.length} righe ignorate (senza quantità)</summary>
                <ul className="mt-2 flex flex-col gap-0.5 text-[13px] text-muted">
                  {ignorate.map((l, i) => (
                    <li key={i} className="truncate">
                      {l}
                    </li>
                  ))}
                </ul>
              </details>
            )}
            <div className="flex flex-wrap items-center gap-2.5 px-5 py-5 sm:px-6">
              <button type="button" onClick={applica} disabled={applying || pronte.length === 0} className={ui.btnPrimario}>
                {applying && <IconSpinner width={18} height={18} />}
                Sottrai dal magazzino ({pronte.length})
              </button>
              <button type="button" onClick={pulisci} disabled={applying} className={ui.btnSecondario}>
                Annulla
              </button>
            </div>
          </section>
        ) : messaggio ? (
          <DettaglioMessaggio key={messaggio.id} m={messaggio} occupato={analyzing} onRivedi={() => rivedi(messaggio)} />
        ) : (
          <section className={`${ui.card} hidden flex-col items-center gap-3 px-8 py-20 text-center lg:flex`}>
            <span className="grid size-[52px] place-items-center rounded-full bg-accent-soft text-accent">
              <IconMessaggio width={24} height={24} />
            </span>
            <p className="max-w-sm text-[15px] leading-normal text-muted">
              Incolla un messaggio e premi «Analizza messaggio»: qui trovi le righe riconosciute da controllare prima dello scarico.
            </p>
          </section>
        )}
      </div>

      {pickerFor !== null && (
        <ProductPicker
          products={products}
          termine={righe?.[pickerFor]?.termine ?? ""}
          onPick={(p) => assegna(pickerFor, p)}
          onClose={() => setPickerFor(null)}
        />
      )}
    </div>
  );
}

function DettaglioMessaggio({
  m,
  occupato,
  onRivedi,
}: {
  m: MessaggioTelegram;
  occupato: boolean;
  onRivedi: () => void;
}) {
  const [vediRighe, setVediRighe] = useState(false);
  const scaricate = m.righe.filter((r) => r.stato === "APPLICATA");
  const saltate = m.righe.filter((r) => r.stato === "SALTATA");
  const attesa = m.righe.filter((r) => r.stato === "IN_ATTESA");
  const badge = m.annullato
    ? { t: "Annullato", c: "bg-velo text-muted" }
    : attesa.length > 0
      ? { t: "In attesa di scelta", c: "bg-warnbg text-warn" }
      : saltate.length > 0
        ? { t: "Da controllare", c: "bg-warnbg text-warn" }
        : { t: "Completato", c: "bg-okbg text-ok" };

  return (
    <section className={`${ui.card} flex flex-col gap-6 p-5 sm:px-9 sm:py-8`} aria-label="Dettaglio messaggio">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex min-w-0 items-center gap-3.5">
          <span className="grid size-[52px] shrink-0 place-items-center rounded-full bg-gradient-to-b from-[#a1a1a6] to-[#6e6e73] text-[20px] font-semibold text-white">
            {m.mittente.charAt(0).toUpperCase()}
          </span>
          <div className="min-w-0">
            <h2 className="text-[22px] font-semibold leading-tight tracking-[-0.01em] sm:text-[24px]">{m.mittente}</h2>
            <p className="mt-1 text-[14px] text-muted">
              Telegram · {m.gruppo} · {fmtGiornoOra.format(new Date(m.createdAt))}
            </p>
          </div>
        </div>
        <span className={`rounded-full px-3 py-1 text-[13px] font-semibold ${badge.c}`}>{badge.t}</span>
      </div>

      <div className="flex flex-col items-start gap-2">
        <h3 className={`font-normal ${ui.cap}`}>Messaggio</h3>
        <p className="max-h-64 max-w-[420px] overflow-y-auto whitespace-pre-line rounded-[20px] rounded-bl-[6px] bg-[#e9e9eb] px-4 py-3 text-[16px] leading-[1.45] [overflow-wrap:anywhere]">
          {m.testo}
        </p>
      </div>

      <div className="grid max-w-[520px] grid-cols-2 gap-3">
        <Conteggio n={scaricate.length} testo="righe scaricate" colore="text-ok" />
        <Conteggio n={saltate.length} testo="righe saltate, non abbinate" colore={saltate.length ? "text-warn" : "text-ink"} />
      </div>

      {attesa.length > 0 && !m.annullato && (
        <p className="max-w-[520px] text-[15px] leading-normal text-slate">
          {attesa.length === 1 ? "Una riga aspetta" : `${attesa.length} righe aspettano`} una scelta con i pulsanti nel gruppo Telegram.
        </p>
      )}
      {saltate.length > 0 && !m.annullato && (
        <p className="max-w-[520px] text-[15px] leading-normal text-slate">
          Le righe saltate non hanno toccato il magazzino. Rivedile per abbinarle e scaricarle con la data di oggi. Fallo una volta
          sola: in questo elenco resteranno segnate come saltate.
        </p>
      )}

      <div className="flex flex-wrap gap-2.5">
        {saltate.length > 0 && !m.annullato && (
          <button type="button" onClick={onRivedi} disabled={occupato} className={ui.btnPrimario}>
            {occupato && <IconSpinner width={17} height={17} />}
            {saltate.length === 1 ? "Rivedi la riga saltata" : `Rivedi le ${saltate.length} righe`}
          </button>
        )}
        {m.righe.length > 0 && (
          <button type="button" aria-expanded={vediRighe} onClick={() => setVediRighe((v) => !v)} className={ui.btnSecondario}>
            {vediRighe ? "Nascondi le righe" : "Vedi tutte le righe"}
          </button>
        )}
      </div>

      {vediRighe && (
        <ul className="rounded-[14px] bg-fondo">
          {m.righe.map((r) => {
            const st = STATI_RIGA[r.stato];
            return (
              <li key={r.id} className="flex items-center justify-between gap-4 border-b border-line px-4 py-2.5 last:border-0">
                <span className="min-w-0">
                  <span className="block truncate text-[15px] font-medium">
                    <span className="tabular-nums">{fmtNum(r.qta)}</span> × {r.prodotto ?? r.termine}
                  </span>
                  {r.prodotto && <span className="block truncate text-[13px] text-muted">«{r.termine}»</span>}
                </span>
                <span className="shrink-0 text-[13px]">
                  {st ? <Stato tono={st.tono}>{st.testo}</Stato> : <span className="text-muted">Annullata</span>}
                </span>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

const STATI_RIGA: Record<string, { tono: TonoStato; testo: string } | undefined> = {
  APPLICATA: { tono: "ok", testo: "Scaricata" },
  CARICATA: { tono: "ok", testo: "Caricata" },
  CONTATA: { tono: "ok", testo: "Contata" },
  IN_ATTESA: { tono: "warn", testo: "In attesa" },
  SALTATA: { tono: "warn", testo: "Saltata" },
};

function Conteggio({ n, testo, colore }: { n: number; testo: string; colore: string }) {
  return (
    <div className="flex flex-col gap-1 rounded-[14px] bg-fondo p-[18px]">
      <span className={`text-[30px] font-semibold leading-none tabular-nums ${colore}`}>{n}</span>
      <span className="text-[14px] text-muted">{testo}</span>
    </div>
  );
}

function FonteBadge({ fonte, conf, matched }: { fonte: Fonte; conf: number; matched: boolean }) {
  if (!matched) return <Stato tono="warn">Da abbinare</Stato>;
  if (fonte === "alias") return <Stato tono="ok">Memorizzato</Stato>;
  if (fonte === "diretto") return <Stato tono="ok">Riconosciuto</Stato>;
  if (fonte === "nessuno") return <Stato tono="ok">Scelto da te</Stato>;
  return <Stato tono={conf >= 0.8 ? "ok" : conf >= 0.5 ? "warn" : "danger"}>AI {Math.round(conf * 100)}%</Stato>;
}
