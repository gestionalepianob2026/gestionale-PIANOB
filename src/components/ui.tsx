// Stile comune del gestionale (lo stesso dell'assistente statistiche):
// card bianche su fondo grigio chiaro, testata con sfumatura lime, riquadro
// nero con icona lime, pulsanti neri con testo lime.
// Solo presentazione: nessuna logica. Usabile da pagine server e client.

import type { ReactNode } from "react";

/** Classi riusabili (per elementi che non possono usare i componenti). */
export const ui = {
  card: "overflow-hidden rounded-2xl border border-line bg-white shadow-[0_1px_2px_rgba(16,24,40,.04)]",
  testata: "border-b border-line bg-gradient-to-r from-brand/40 via-brand/10 to-white",
  btnPrimario:
    "inline-flex items-center justify-center gap-2 rounded-xl bg-ink px-4 py-2.5 text-[13.5px] font-semibold text-brand transition hover:bg-ink/90 disabled:opacity-40",
  btnAccento:
    "inline-flex items-center justify-center gap-2 rounded-xl bg-brand px-4 py-2.5 text-[13.5px] font-semibold text-ink shadow-sm ring-1 ring-brand-dark transition hover:bg-brand-dark disabled:opacity-40",
  btnSecondario:
    "inline-flex items-center justify-center gap-2 rounded-xl border border-line bg-white px-3.5 py-2 text-[13px] font-semibold text-ink shadow-sm transition hover:border-ink/30 disabled:opacity-40",
  input:
    "w-full rounded-xl border border-line bg-white px-3.5 py-2.5 text-[14px] text-ink outline-none transition placeholder:text-muted2 focus:border-ink/40",
  chip: "rounded-full border border-line bg-line2/60 px-3 py-1.5 text-[12.5px] text-slate transition hover:border-ink/30 hover:bg-white hover:text-ink",
  chipAttivo: "rounded-full border border-ink bg-ink px-3 py-1.5 text-[12.5px] font-semibold text-brand",
  thead: "bg-brand/60 text-ink",
  zebra: "bg-line2/50",
  etichetta: "text-[11.5px] font-semibold uppercase tracking-wide text-muted2",
};

/** Riquadro nero con icona lime (il "marchio" delle testate). */
export function Tessera({ children, grande = false }: { children: ReactNode; grande?: boolean }) {
  return (
    <span
      className={`grid shrink-0 place-items-center bg-ink text-brand ${grande ? "size-10 rounded-xl" : "size-7 rounded-lg"}`}
    >
      {children}
    </span>
  );
}

/** Intestazione di pagina: card con fascia lime, icona, titolo, sottotitolo e azioni. */
export function PageHeader({
  icona,
  occhiello,
  titolo,
  sottotitolo,
  azioni,
  children,
}: {
  icona?: ReactNode;
  occhiello?: ReactNode;
  titolo: ReactNode;
  sottotitolo?: ReactNode;
  azioni?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <header className={ui.card}>
      <div className={`flex flex-wrap items-center justify-between gap-4 px-5 py-5 sm:px-6 ${children ? ui.testata : "bg-gradient-to-r from-brand/40 via-brand/10 to-white"}`}>
        <div className="flex min-w-0 items-center gap-3.5">
          {icona && <Tessera grande>{icona}</Tessera>}
          <div className="min-w-0">
            {occhiello && <p className="text-[12px] font-semibold capitalize text-slate/80">{occhiello}</p>}
            <h1 className="truncate text-[24px] font-semibold leading-tight tracking-tight text-ink sm:text-[28px]">{titolo}</h1>
            {sottotitolo && <p className="mt-0.5 text-[12.5px] leading-snug text-slate">{sottotitolo}</p>}
          </div>
        </div>
        {azioni && <div className="flex flex-wrap items-center gap-2">{azioni}</div>}
      </div>
      {children && <div className="px-5 py-4 sm:px-6">{children}</div>}
    </header>
  );
}

/** Card con testata a fascia lime (come la chat delle statistiche). */
export function Card({
  icona,
  titolo,
  sottotitolo,
  destra,
  children,
  className = "",
  corpo = "px-5 py-4",
}: {
  icona?: ReactNode;
  titolo?: ReactNode;
  sottotitolo?: ReactNode;
  destra?: ReactNode;
  children?: ReactNode;
  className?: string;
  corpo?: string;
}) {
  return (
    <section className={`${ui.card} ${className}`}>
      {(titolo || destra) && (
        <div className={`flex flex-wrap items-center justify-between gap-2 px-5 py-3.5 ${ui.testata}`}>
          <div className="min-w-0">
            <h2 className="flex items-center gap-2 text-[15px] font-semibold tracking-tight text-ink">
              {icona && <Tessera>{icona}</Tessera>}
              {titolo}
            </h2>
            {sottotitolo && <p className="mt-0.5 text-[12px] leading-snug text-slate/80">{sottotitolo}</p>}
          </div>
          {destra}
        </div>
      )}
      {children !== undefined && <div className={corpo}>{children}</div>}
    </section>
  );
}

/** Numero in evidenza (KPI). */
export function Kpi({
  label,
  value,
  hint,
  danger,
  extra,
}: {
  label: string;
  value: ReactNode;
  hint?: ReactNode;
  danger?: boolean;
  extra?: ReactNode;
}) {
  return (
    <div className={`${ui.card} relative p-4`}>
      <span className="absolute inset-x-0 top-0 h-1 bg-gradient-to-r from-brand via-brand/50 to-transparent" />
      <p className="truncate text-[10.5px] font-semibold tracking-wide text-muted2">{label}</p>
      <p
        className={`mt-1 truncate text-[clamp(16px,4.6vw,22px)] font-semibold leading-tight tracking-tight tabular-nums ${
          danger ? "text-danger" : "text-ink"
        }`}
      >
        {value}
      </p>
      {hint && <p className="mt-0.5 truncate text-[11.5px] text-muted2">{hint}</p>}
      {extra}
    </div>
  );
}
