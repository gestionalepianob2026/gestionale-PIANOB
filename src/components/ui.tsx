// Sistema grafico del gestionale, ripreso da grafica/PIANO-B-gestionale.html:
// fondo grigio chiarissimo, card bianche arrotondate con ombra leggera, blu per
// le azioni, pulsanti a pillola, liste a righe sottili, pallini di stato.
// Solo presentazione: nessuna logica. Usabile da pagine server e client.

import Link from "next/link";
import type { ReactNode } from "react";

/** Classi riusabili (per elementi che non possono usare i componenti). */
export const ui = {
  card: "overflow-hidden rounded-[18px] bg-white shadow-card",
  testata: "border-b border-line2 bg-white",
  btnPrimario:
    "inline-flex min-h-11 items-center justify-center gap-1.5 whitespace-nowrap rounded-full bg-accent px-[18px] text-[14px] font-medium text-white transition hover:bg-accent-hover disabled:opacity-40",
  btnSecondario:
    "inline-flex min-h-11 items-center justify-center gap-1.5 whitespace-nowrap rounded-full bg-velo px-[18px] text-[14px] font-medium text-accent transition hover:bg-velo2 disabled:opacity-40",
  btnPericolo:
    "inline-flex min-h-11 items-center justify-center gap-1.5 whitespace-nowrap rounded-full bg-velo px-[18px] text-[14px] font-medium text-danger transition hover:bg-velo2 disabled:opacity-40",
  btnPiccolo: "!min-h-9 !px-3.5 !text-[13.5px]",
  input:
    "w-full rounded-xl border-0 bg-fondo px-3.5 py-2.5 text-[16px] text-ink outline-none lg:text-[15px] transition placeholder:text-muted2 focus:ring-2 focus:ring-accent/60",
  cerca:
    "min-h-11 w-full rounded-full border-0 bg-white pl-[38px] pr-10 text-[16px] text-ink lg:text-[14px] shadow-[0_0_0_1px_#e8e8ed] outline-none transition placeholder:text-muted2 focus:shadow-[0_0_0_2px_#0071e3]",
  etichetta: "text-[13px] text-muted",
  cap: "text-[13px] uppercase tracking-[.02em] text-muted",
  segmenti: "striscia flex max-w-full gap-0.5 rounded-[9px] bg-velo p-0.5",
  segmento: "grid min-h-9 lg:min-h-8 place-items-center whitespace-nowrap rounded-[7px] px-3.5 text-[13px] font-medium text-ink transition",
  segmentoAttivo:
    "grid min-h-9 lg:min-h-8 place-items-center whitespace-nowrap rounded-[7px] bg-white px-3.5 text-[13px] font-semibold text-ink shadow-seg",
  riga: "flex items-center justify-between gap-4 border-b border-line2 last:border-0",
  errore: "rounded-xl bg-danger/8 px-4 py-3 text-[14px] font-medium text-danger",
  successo: "rounded-xl bg-okbg px-4 py-3 text-[14px] font-medium text-ok",
  avviso: "rounded-xl bg-warnbg px-4 py-3 text-[14px] text-warn",
};

/** Riquadro azzurro con icona. */
export function Tessera({ children, grande = false }: { children: ReactNode; grande?: boolean }) {
  return (
    <span
      className={`grid shrink-0 place-items-center bg-accent-soft text-accent ${grande ? "size-11 rounded-xl" : "size-9 rounded-full"}`}
    >
      {children}
    </span>
  );
}

/** Intestazione di pagina: titolo grande, sottotitolo grigio, pulsanti a destra. */
export function PageHeader({
  occhiello,
  titolo,
  sottotitolo,
  azioni,
  compatto = false,
}: {
  occhiello?: ReactNode;
  titolo: ReactNode;
  sottotitolo?: ReactNode;
  azioni?: ReactNode;
  compatto?: boolean;
}) {
  return (
    <header className="flex flex-wrap items-end justify-between gap-4">
      <div className="flex min-w-0 max-w-[680px] flex-col max-sm:flex-[1_1_200px] gap-1.5 sm:gap-2">
        {occhiello && <p className="text-[15px] text-muted first-letter:uppercase">{occhiello}</p>}
        <h1
          className={`font-semibold leading-[1.08] tracking-[-0.025em] text-ink ${
            compatto ? "text-[30px] sm:text-[34px]" : "text-[32px] sm:text-[40px]"
          }`}
        >
          {titolo}
        </h1>
        {sottotitolo && (
          <p className={`leading-[1.45] text-muted ${compatto ? "text-[15px]" : "text-[15px] sm:text-[17px]"}`}>{sottotitolo}</p>
        )}
      </div>
      {azioni && <div className="flex max-w-full flex-wrap items-center gap-2.5">{azioni}</div>}
    </header>
  );
}

/** Card con titolo e nota o azione a destra. */
export function Card({
  titolo,
  sottotitolo,
  destra,
  children,
  className = "",
  corpo = "px-5 pb-5 sm:px-6",
}: {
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
        <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2 px-5 pb-3 pt-5 sm:px-6">
          <div className="min-w-0 flex-[1_1_240px]">
            <h2 className="text-[19px] font-semibold tracking-[-0.01em] text-ink">{titolo}</h2>
            {sottotitolo && <p className="mt-1 text-[14px] leading-snug text-muted">{sottotitolo}</p>}
          </div>
          {destra}
        </div>
      )}
      {children !== undefined && <div className={corpo}>{children}</div>}
    </section>
  );
}

/** Sezione in stile impostazioni: etichetta maiuscola grigia, card, nota sotto. */
export function Gruppo({
  titolo,
  nota,
  children,
}: {
  titolo: ReactNode;
  nota?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="flex flex-col gap-2">
      <h2 className={`px-4 font-normal ${ui.cap}`}>{titolo}</h2>
      <div className={`${ui.card} !rounded-[14px]`}>{children}</div>
      {nota && <p className="px-4 text-[13px] leading-[1.45] text-muted">{nota}</p>}
    </section>
  );
}

/** Numero in evidenza: etichetta, valore grande, nota. */
export function Kpi({
  label,
  value,
  hint,
  attenzione,
  href,
}: {
  label: string;
  value: ReactNode;
  hint?: ReactNode;
  attenzione?: boolean;
  href?: string;
}) {
  const cls = `${ui.card} @container flex min-w-0 flex-col gap-1.5 px-5 py-5 sm:px-6`;
  const contenuto = (
    <>
      <span className="text-[14px] text-muted">{label}</span>
      <span
        className={`truncate text-[clamp(22px,13cqi,32px)] font-semibold leading-[1.1] tracking-[-.02em] tabular-nums ${
          attenzione ? "text-warn" : "text-ink"
        }`}
      >
        {value}
      </span>
      {hint && <span className="truncate text-[14px] text-muted">{hint}</span>}
    </>
  );
  return href ? (
    <Link href={href} className={cls}>
      {contenuto}
    </Link>
  ) : (
    <div className={cls}>{contenuto}</div>
  );
}

export type TonoStato = "ok" | "warn" | "danger";
const TONI: Record<TonoStato, { testo: string; punto: string }> = {
  ok: { testo: "text-ok", punto: "bg-ok-dot" },
  warn: { testo: "text-warn", punto: "bg-warn-dot" },
  danger: { testo: "text-danger", punto: "bg-danger-dot" },
};

/** Pallino colorato + testo ("Disponibile", "Sotto scorta", "Finito"…). */
export function Stato({ tono, children }: { tono: TonoStato; children: ReactNode }) {
  return (
    <span className={`inline-flex items-center gap-[7px] whitespace-nowrap font-medium ${TONI[tono].testo}`}>
      <i aria-hidden className={`size-[7px] shrink-0 rounded-full ${TONI[tono].punto}`} />
      {children}
    </span>
  );
}

/** Stato di un articolo: finito, sotto scorta o disponibile (stessa regola di isLow). */
export function statoArticolo(p: { quantita: number; sogliaMin: number }): { tono: TonoStato; testo: string } {
  if (p.quantita <= 0) return { tono: "danger", testo: "Finito" };
  if (p.quantita <= p.sogliaMin) return { tono: "warn", testo: "Sotto scorta" };
  return { tono: "ok", testo: "Disponibile" };
}

/** Interruttore. */
export function Interruttore({
  attivo,
  onChange,
  label,
}: {
  attivo: boolean;
  onChange: (v: boolean) => void;
  label: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={attivo}
      aria-label={label}
      onClick={() => onChange(!attivo)}
      className={`relative h-[31px] w-[51px] shrink-0 rounded-full transition-colors ${attivo ? "bg-ok-dot" : "bg-[#e9e9ea]"}`}
    >
      <span
        className={`absolute left-0.5 top-0.5 size-[27px] rounded-full bg-white shadow-[0_2px_4px_rgba(0,0,0,.2)] transition-transform ${
          attivo ? "translate-x-5" : ""
        }`}
      />
    </button>
  );
}
