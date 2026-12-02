"use client";

import { useMemo } from "react";

import { ORDINE_CATEGORIE } from "@/lib/categorie";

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
  leading,
}: {
  products: Prod[];
  cat: string | null;
  sub: string | null;
  onChange: (cat: string | null, sub: string | null) => void;
  /** chip extra prima delle categorie (es. "Sotto scorta") */
  leading?: React.ReactNode;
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
    <div className="flex flex-col gap-2">
      <div className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1">
        {leading}
        <Pill active={!cat} onClick={() => onChange(null, null)}>
          Tutti
        </Pill>
        {macro.map((c) => (
          <Pill
            key={c.name}
            active={cat === c.name}
            onClick={() => onChange(cat === c.name ? null : c.name, null)}
          >
            {c.name}
            <span className={`tabular-nums ${cat === c.name ? "text-brand/70" : "text-muted2"}`}>{c.count}</span>
          </Pill>
        ))}
      </div>

      {cat && subs.length > 0 && (
        <div className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1">
          <Pill small active={!sub} onClick={() => onChange(cat, null)}>
            Tutti i {cat.toLowerCase()}
          </Pill>
          {subs.map((s) => (
            <Pill
              small
              key={s.name}
              active={sub === s.name}
              onClick={() => onChange(cat, sub === s.name ? null : s.name)}
            >
              {s.name === SENZA_SOTTO ? "Altro" : s.name}
              <span className={`tabular-nums ${sub === s.name ? "text-ink/60" : "text-muted2"}`}>{s.count}</span>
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
}: {
  children: React.ReactNode;
  active: boolean;
  onClick: () => void;
  small?: boolean;
}) {
  return (
    <button
      onClick={onClick}
      className={`flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border transition ${
        small ? "px-2.5 py-1 text-[12px]" : "px-3 py-1.5 text-[12.5px]"
      } ${
        active
          ? small
            ? "border-brand-dark bg-brand font-semibold text-ink"
            : "border-ink bg-ink font-semibold text-brand"
          : "border-line bg-line2/60 font-medium text-slate hover:border-ink/30 hover:bg-white hover:text-ink"
      }`}
    >
      {children}
    </button>
  );
}
