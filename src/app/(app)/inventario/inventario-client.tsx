"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import {
  fmtEur,
  fmtNum,
  prezzoLordo,
  valoreRiga,
  isLow,
  fmtQta,
  type ProductDTO,
} from "@/lib/format";
import {
  IconSearch,
  IconPlus,
  IconScan,
  IconClose,
  IconAlert,
  IconDownload,
  IconExpand,
  IconBox,
} from "@/components/icons";
import { PageHeader, ui } from "@/components/ui";
import { CategoriaFiltro, matchCategoria } from "@/components/CategoriaFiltro";
import { ProductDrawer, type Suggerimenti } from "./product-drawer";
import { ORDINE_CATEGORIE } from "@/lib/categorie";

// Unità di misura sempre proposte, oltre a quelle già usate negli articoli.
const UNITA_BASE = ["pz", "bt", "kg", "g", "L", "cl", "ml", "conf.", "ct", "busta", "lattina", "fusto"];
import { TabellaSchermoIntero } from "./tabella-schermo-intero";

const PAGE = 200; // quanti articoli mostrare per volta

export function InventarioClient({
  initialProducts,
  isAdmin,
}: {
  initialProducts: ProductDTO[];
  isAdmin: boolean;
}) {
  const params = useSearchParams();
  const [products, setProducts] = useState(initialProducts);
  const [search, setSearch] = useState(params.get("q") ?? "");
  const [activeCat, setActiveCat] = useState<string | null>(null);
  const [activeSub, setActiveSub] = useState<string | null>(null);
  const [lowOnly, setLowOnly] = useState(params.get("low") === "1");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [visible, setVisible] = useState(PAGE);
  const [fullscreen, setFullscreen] = useState(false);

  // Reset alla prima "pagina" quando cambiano ricerca o filtri
  // (pattern React: aggiorna lo stato durante il render, senza effect).
  const filterKey = `${search}|${activeCat ?? ""}|${activeSub ?? ""}|${lowOnly}`;
  const [prevKey, setPrevKey] = useState(filterKey);
  if (filterKey !== prevKey) {
    setPrevKey(filterKey);
    setVisible(PAGE);
  }

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return products.filter((p) => {
      if (!matchCategoria(p, activeCat, activeSub)) return false;
      if (lowOnly && !isLow(p)) return false;
      if (q) {
        const hay = `${p.prodotto} ${p.fornitore ?? ""} ${p.zona ?? ""} ${
          p.tipologia ?? ""
        }`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [products, search, activeCat, activeSub, lowOnly]);

  const totValue = useMemo(
    () =>
      filtered.reduce(
        (s, p) => s + valoreRiga(p.prezzoUnit, p.ivaRate, p.quantita),
        0,
      ),
    [filtered],
  );

  const filtro = (
    <CategoriaFiltro
      products={products}
      cat={activeCat}
      sub={activeSub}
      onChange={(c, sc) => {
        setActiveCat(c);
        setActiveSub(sc);
      }}
      leading={
        <Chip active={lowOnly} onClick={() => setLowOnly((v) => !v)} danger>
          <IconAlert width={14} height={14} /> Sotto scorta
        </Chip>
      }
    />
  );

  const selected = products.find((p) => p.id === selectedId) ?? null;

  // Valori già presenti nel gestionale, per i menu a tendina della scheda articolo.
  const suggerimenti = useMemo<Suggerimenti>(() => {
    const ordina = (xs: Iterable<string>) => Array.from(new Set(xs)).sort((a, b) => a.localeCompare(b, "it"));
    const tipologie: Record<string, Set<string>> = {};
    const fornitori = new Set<string>();
    const unita = new Map<string, string>(); // chiave minuscola → grafia
    for (const u of UNITA_BASE) unita.set(u.toLowerCase(), u);
    for (const p of products) {
      if (p.tipologia) (tipologie[p.categoria] ??= new Set()).add(p.tipologia);
      if (p.fornitore) fornitori.add(p.fornitore);
      const u = p.unita?.trim();
      if (u && !unita.has(u.toLowerCase())) unita.set(u.toLowerCase(), u);
    }
    const altre = ordina(products.map((p) => p.categoria)).filter((c) => !ORDINE_CATEGORIE.includes(c));
    return {
      categorie: [...ORDINE_CATEGORIE, ...altre],
      tipologie: Object.fromEntries(Object.entries(tipologie).map(([k, v]) => [k, ordina(v)])),
      fornitori: ordina(fornitori),
      unita: Array.from(unita.values()),
    };
  }, [products]);

  function onUpdated(updated: ProductDTO) {
    setProducts((prev) => prev.map((p) => (p.id === updated.id ? updated : p)));
  }
  function onDeleted(id: string) {
    setProducts((prev) => prev.filter((p) => p.id !== id));
    setSelectedId(null);
  }

  return (
    <div className="flex flex-col gap-5">
      {/* Header + ricerca + filtri */}
      <PageHeader
        icona={<IconBox width={20} height={20} />}
        titolo="Inventario"
        sottotitolo={
          <span className="tabular-nums">
            {filtered.length} articoli · {fmtEur(totValue)} valore
          </span>
        }
        azioni={
          <>
            <button
              onClick={() => setFullscreen(true)}
              title="Apri la tabella a schermo intero"
              className={ui.btnSecondario}
            >
              <IconExpand width={16} height={16} /> Schermo intero
            </button>
            {/* eslint-disable-next-line @next/next/no-html-link-for-pages -- endpoint di download, non una pagina */}
            <a href="/api/products/export" className={ui.btnSecondario}>
              <IconDownload width={16} height={16} /> Esporta CSV
            </a>
            <Link href="/aggiungi" className={ui.btnSecondario}>
              <IconPlus width={16} height={16} /> Manuale
            </Link>
            <Link href="/scansiona" className={`${ui.btnPrimario} py-2`}>
              <IconScan width={16} height={16} /> Scansiona
            </Link>
          </>
        }
      >
        <div className="flex flex-col gap-3.5">
          <div className="relative">
            <IconSearch
              width={18}
              height={18}
              className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-muted2"
            />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Cerca prodotto, fornitore, zona…"
              className={`${ui.input} py-3 pl-11 pr-10`}
            />
            {search && (
              <button
                onClick={() => setSearch("")}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-muted2 hover:text-ink"
              >
                <IconClose width={16} height={16} />
              </button>
            )}
          </div>

          {/* Filtri: macro-categorie e sottocategorie */}
          {filtro}
        </div>
      </PageHeader>

      {/* Tabella desktop */}
      <div className={`${ui.card} hidden md:block`}>
        <table className="w-full text-left text-[13px]">
          <thead>
            <tr className={`${ui.thead} text-[10.5px] font-semibold tracking-wide`}>
              <th className="px-4 py-3">PRODOTTO</th>
              <th className="px-3 py-3">CATEGORIA</th>
              <th className="px-3 py-3">TIPO · ZONA</th>
              <th className="px-3 py-3">FORNITORE</th>
              <th className="px-3 py-3 text-right">PREZZO</th>
              <th className="px-3 py-3 text-right">Q.TÀ</th>
              <th className="px-4 py-3 text-right">TOTALE</th>
            </tr>
          </thead>
          <tbody>
            {filtered.slice(0, visible).map((p, i) => {
              const low = isLow(p);
              return (
                <tr
                  key={p.id}
                  onClick={() => setSelectedId(p.id)}
                  className={`cursor-pointer border-b border-line2 transition last:border-0 hover:bg-brand/15 ${i % 2 ? ui.zebra : ""}`}
                >
                  <td className="min-w-[320px] px-4 py-2.5 font-medium">{p.prodotto}</td>
                  <td className="px-3 py-2.5 text-slate">{p.categoria}</td>
                  <td className="px-3 py-2.5 text-muted2">
                    {[p.tipologia, p.zona].filter(Boolean).join(" · ") || "—"}
                  </td>
                  <td className="px-3 py-2.5 text-slate">{p.fornitore ?? "—"}</td>
                  <td className="px-3 py-2.5 text-right tabular-nums">
                    {fmtEur(prezzoLordo(p.prezzoUnit, p.ivaRate))}
                  </td>
                  <td className="px-3 py-2.5 text-right">
                    <span
                      className={`inline-block rounded-full px-2 py-0.5 text-[12px] font-semibold tabular-nums ${
                        low ? "bg-danger/10 text-danger" : "text-ink"
                      }`}
                    >
                      {fmtNum(p.quantita)}
                      {p.unita ? <span className="ml-0.5 text-[10.5px] font-medium text-muted2">{p.unita}</span> : null}
                    </span>
                  </td>
                  <td className="px-4 py-2.5 text-right font-semibold tabular-nums">
                    {fmtEur(valoreRiga(p.prezzoUnit, p.ivaRate, p.quantita))}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {filtered.length === 0 && <EmptyRow />}
      </div>

      {/* Lista mobile */}
      <div className="flex flex-col gap-2.5 md:hidden">
        {filtered.slice(0, visible).map((p) => {
          const low = isLow(p);
          return (
            <button
              key={p.id}
              onClick={() => setSelectedId(p.id)}
              className={`${ui.card} flex items-center justify-between gap-3 p-3.5 text-left transition active:bg-brand/10`}
            >
              <div className="min-w-0">
                <p className="line-clamp-1 text-[14px] font-medium">{p.prodotto}</p>
                <p className="mt-0.5 text-[12px] text-muted2">
                  {p.categoria}
                  {p.fornitore ? ` · ${p.fornitore}` : ""}
                </p>
                <p className="mt-1 text-[12px] tabular-nums text-slate">
                  {fmtEur(prezzoLordo(p.prezzoUnit, p.ivaRate))} / pz
                </p>
              </div>
              <div className="shrink-0 text-right">
                <span
                  className={`inline-block rounded-full px-2.5 py-1 text-[12px] font-semibold tabular-nums ${
                    low ? "bg-danger/10 text-danger" : "bg-brand/40 text-ink"
                  }`}
                >
                  {fmtQta(p.quantita, p.unita)}
                </span>
                <p className="mt-1.5 text-[13px] font-semibold tabular-nums">
                  {fmtEur(valoreRiga(p.prezzoUnit, p.ivaRate, p.quantita))}
                </p>
              </div>
            </button>
          );
        })}
        {filtered.length === 0 && (
          <div className={`${ui.card} p-8 text-center text-[13px] text-muted2`}>
            Nessun articolo trovato.
          </div>
        )}
      </div>

      {/* Mostra altro */}
      {filtered.length > visible && (
        <div className="flex flex-col items-center gap-2 pt-1">
          <button
            onClick={() => setVisible((v) => v + PAGE)}
            className={`${ui.btnPrimario} px-5`}
          >
            Mostra altri {Math.min(PAGE, filtered.length - visible)}
          </button>
          <p className="text-[12px] tabular-nums text-muted2">
            Visualizzati {visible} di {filtered.length}
          </p>
        </div>
      )}

      {fullscreen && (
        <TabellaSchermoIntero
          rows={filtered}
          search={search}
          onSearch={setSearch}
          filtro={filtro}
          onSelect={setSelectedId}
          onClose={() => setFullscreen(false)}
        />
      )}

      {selected && (
        <ProductDrawer
          key={selected.id}
          product={selected}
          suggerimenti={suggerimenti}
          onClose={() => setSelectedId(null)}
          onUpdated={onUpdated}
          onDeleted={onDeleted}
          canDelete={isAdmin}
        />
      )}
    </div>
  );
}

function Chip({
  children,
  active,
  onClick,
  danger,
}: {
  children: React.ReactNode;
  active: boolean;
  onClick: () => void;
  danger?: boolean;
}) {
  return (
    <button
      onClick={onClick}
      className={`flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border px-3 py-1.5 text-[12.5px] font-semibold transition ${
        active
          ? danger
            ? "border-danger bg-danger text-white"
            : "border-ink bg-ink text-brand"
          : danger
            ? "border-danger/25 bg-danger/5 text-danger hover:border-danger/50"
            : "border-line bg-line2/60 text-slate hover:border-ink/30 hover:bg-white hover:text-ink"
      }`}
    >
      {children}
    </button>
  );
}

function EmptyRow() {
  return (
    <div className="px-4 py-10 text-center text-[13px] text-muted2">
      Nessun articolo trovato.
    </div>
  );
}
