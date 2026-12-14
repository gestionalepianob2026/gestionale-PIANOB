"use client";

import { useMemo } from "react";

import { ORDINE_CATEGORIE } from "@/lib/categorie";
import { fmtConta, nomeCategoria } from "@/lib/format";

export { ORDINE_CATEGORIE };

// Valore speciale per "prodotti senza sottocategoria"
export const SENZA_SOTTO = "__senza__";

type Prod = { categoria: string; tipologia: string | null };

export function matchCategoria(p: Prod, cat: string | null, sub: string | null) {
  if (cat && p.categoria !== cat) return false;
  if (cat && sub) {
    if (sub === SENZA_SOTTO) return !p.tipologia;
    return p.tipologia === sub;
  }
  return true;
}

export function CategoriaFiltro({
  products,
  cat,
  sub,
  onChange,
  foglio = false,
}: {
  products: Prod[];
  cat: string | null;
  sub: string | null;
  onChange: (cat: string | null, sub: string | null) => void;
  /** aspetto a linguette, per la barra sopra la tabella dell'Inventario */
  foglio?: boolean;
}) {
  const { macro, subs } = useMemo(() => {
    const m = new Map<string, number>(ORDINE_CATEGORIE.map((c) => [c, 0]));
    const s = new Map<string, number>();
    for (const p of products) {
      m.set(p.categoria, (m.get(p.categoria) ?? 0) + 1);
      if (cat && p.categoria === cat) {
        const k = p.tipologia || SENZA_SOTTO;
        s.set(k, (s.get(k) ?? 0) + 1);
      }
    }
    const extra = [...m.keys()].filter((c) => !ORDINE_CATEGORIE.includes(c)).sort();
    return {
      macro: [...ORDINE_CATEGORIE, ...extra].map((name) => ({ name, count: m.get(name) ?? 0 })),
      subs: [...s.entries()]
        .map(([name, count]) => ({ name, count }))
        .sort((a, b) =>
          a.name === SENZA_SOTTO ? 1 : b.name === SENZA_SOTTO ? -1 : b.count - a.count,
        ),
    };
  }, [products, cat]);

  return (
    <div className="flex min-w-0 max-w-full flex-col gap-1.5">
      <div role="group" aria-label="Categorie" className={`flex max-w-full overflow-x-auto ${foglio ? "gap-0.5" : "gap-2 p-px"}`}>
        <Pill foglio={foglio} active={!cat} onClick={() => onChange(null, null)} n={products.length}>
          Tutti
        </Pill>
        {macro.map((c) => (
          <Pill
            key={c.name}
            foglio={foglio}
            active={cat === c.name}
            onClick={() => onChange(cat === c.name ? null : c.name, null)}
            n={c.count}
          >
            {nomeCategoria(c.name)}
          </Pill>
        ))}
      </div>

      {cat && subs.length > 0 && (
        <div
          role="group"
          aria-label="Sottocategorie"
          className={`flex max-w-full overflow-x-auto ${foglio ? "gap-0.5 border-t border-line pt-1.5" : "gap-2 p-px"}`}
        >
          <Pill small foglio={foglio} active={!sub} onClick={() => onChange(cat, null)}>
            Tutti i {cat.toLowerCase()}
          </Pill>
          {subs.map((s) => (
            <Pill
              small
              key={s.name}
              foglio={foglio}
              active={sub === s.name}
              onClick={() => onChange(cat, sub === s.name ? null : s.name)}
              n={s.count}
            >
              {s.name === SENZA_SOTTO ? "Altro" : s.name}
            </Pill>
          ))}
        </div>
      )}
    </div>
  );
}

function Pill({
  children,
  active,
  onClick,
  small,
  foglio,
  n,
}: {
  children: React.ReactNode;
  active: boolean;
  onClick: () => void;
  small?: boolean;
  foglio: boolean;
  n?: number;
}) {
  const forma = foglio
    ? `rounded-lg px-3.5 text-[13px] ${small ? "min-h-8" : "min-h-9"}`
    : `rounded-full px-3.5 ${small ? "min-h-8 text-[13px]" : "min-h-9 text-[13.5px]"}`;
  const colore = active
    ? foglio
      ? "bg-white font-semibold text-ink shadow-[0_1px_3px_rgba(0,0,0,.1)]"
      : "bg-accent-soft font-semibold text-accent shadow-[0_0_0_1px_#0071e3]"
    : foglio
      ? "font-medium text-slate hover:text-ink"
      : "bg-white font-medium text-ink shadow-[0_0_0_1px_#e8e8ed] hover:bg-fondo";
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap transition ${forma} ${colore}`}
    >
      {children}
      {n !== undefined && <span className={`tabular-nums ${active && !foglio ? "text-accent/70" : "text-muted2"}`}>{fmtConta(n)}</span>}
    </button>
  );
}
