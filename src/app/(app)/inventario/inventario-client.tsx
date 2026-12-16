"use client";

import { memo, useCallback, useDeferredValue, useMemo, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import {
  fmtConta,
  fmtEur,
  fmtNum,
  fmtQta,
  isLow,
  nomeCategoria,
  prezzoLordo,
  valoreRiga,
  type ProductDTO,
} from "@/lib/format";
import { IconSearch, IconPlus, IconClose, IconExpand, IconColonne, IconOrdina } from "@/components/icons";
import { PageHeader, Stato, statoArticolo, ui } from "@/components/ui";
import { ScaricaLink } from "@/components/ScaricaLink";
import { CategoriaFiltro, matchCategoria } from "@/components/CategoriaFiltro";
import { ProductDrawer, type Suggerimenti } from "./product-drawer";
import { ORDINE_CATEGORIE } from "@/lib/categorie";
import { TabellaSchermoIntero } from "./tabella-schermo-intero";

// Unità di misura sempre proposte, oltre a quelle già usate negli articoli.
const UNITA_BASE = ["pz", "bt", "kg", "g", "L", "cl", "ml", "conf.", "ct", "busta", "lattina", "fusto"];


type FiltroStato = "tutti" | "low" | "finiti" | "ok";
const STATI: { key: FiltroStato; label: string }[] = [
  { key: "tutti", label: "Tutti" },
  { key: "low", label: "Sotto scorta" },
  { key: "finiti", label: "Finiti" },
  { key: "ok", label: "Disponibili" },
];
const SENZA_FORNITORE = "__senza__";

const valore = (p: ProductDTO) => valoreRiga(p.prezzoUnit, p.ivaRate, p.quantita);
const livello = (p: ProductDTO) => (p.quantita <= 0 ? 0 : isLow(p) ? 1 : 2);
const testo = (a: string | null | undefined, b: string | null | undefined) =>
  !a && !b ? 0 : !a ? 1 : !b ? -1 : COLLATOR.compare(a, b);
const COLLATOR = new Intl.Collator("it", { numeric: true, sensitivity: "base" });

type Colonna = "categoria" | "tipo" | "fornitore" | "prezzo" | "iva" | "ivato" | "giacenza" | "soglia" | "valore" | "stato";
type Chiave = "prodotto" | Colonna;
type Ordine = { key: Chiave; giu: boolean };

const COLONNE: { key: Colonna; label: string; dx?: boolean }[] = [
  { key: "categoria", label: "Categoria" },
  { key: "tipo", label: "Tipo · Zona" },
  { key: "fornitore", label: "Fornitore" },
  { key: "prezzo", label: "Prezzo netto", dx: true },
  { key: "iva", label: "IVA", dx: true },
  { key: "ivato", label: "Prezzo ivato", dx: true },
  { key: "giacenza", label: "Giacenza", dx: true },
  { key: "soglia", label: "Soglia", dx: true },
  { key: "valore", label: "Valore", dx: true },
  { key: "stato", label: "Stato" },
];

const CONFRONTA: Record<Chiave, (a: ProductDTO, b: ProductDTO) => number> = {
  prodotto: (a, b) => testo(a.prodotto, b.prodotto),
  categoria: (a, b) => testo(a.categoria, b.categoria),
  tipo: (a, b) => testo(a.tipologia, b.tipologia) || testo(a.zona, b.zona),
  fornitore: (a, b) => testo(a.fornitore, b.fornitore),
  prezzo: (a, b) => a.prezzoUnit - b.prezzoUnit,
  iva: (a, b) => a.ivaRate - b.ivaRate,
  ivato: (a, b) => prezzoLordo(a.prezzoUnit, a.ivaRate) - prezzoLordo(b.prezzoUnit, b.ivaRate),
  giacenza: (a, b) => a.quantita - b.quantita,
  soglia: (a, b) => a.sogliaMin - b.sogliaMin,
  valore: (a, b) => valore(a) - valore(b),
  stato: (a, b) => livello(a) - livello(b),
};

const ORDINI: { label: string; ordine: Ordine }[] = [
  { label: "Nome A–Z", ordine: { key: "prodotto", giu: false } },
  { label: "Nome Z–A", ordine: { key: "prodotto", giu: true } },
  { label: "Valore più alto", ordine: { key: "valore", giu: true } },
  { label: "Giacenza più bassa", ordine: { key: "giacenza", giu: false } },
  { label: "Giacenza più alta", ordine: { key: "giacenza", giu: true } },
  { label: "Prezzo più alto", ordine: { key: "prezzo", giu: true } },
  { label: "Fornitore A–Z", ordine: { key: "fornitore", giu: false } },
];
const idOrdine = (o: Ordine) => `${o.key}:${o.giu ? "giu" : "su"}`;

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
  const [stato, setStato] = useState<FiltroStato>(params.get("low") === "1" ? "low" : "tutti");
  const [fornitore, setFornitore] = useState(""); // "" = tutti
  const [ordine, setOrdine] = useState<Ordine>({ key: "prodotto", giu: false });
  const [nascoste, setNascoste] = useState<Set<Colonna>>(new Set(["ivato"]));
  const [menuColonne, setMenuColonne] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null); // riga evidenziata
  const [aperto, setAperto] = useState(false); // scheda articolo aperta
  const [fullscreen, setFullscreen] = useState(false);

  // Arrivo da un collegamento (campanella, ricerca) restando in questa pagina.
  const paramKey = params.toString();
  const [prevParam, setPrevParam] = useState(paramKey);
  if (paramKey !== prevParam) {
    setPrevParam(paramKey);
    setSearch(params.get("q") ?? "");
    setStato(params.get("low") === "1" ? "low" : "tutti");
  }

  // Dati riletti dal server (tornando nell'app dopo un po'). Con una scheda aperta
  // si lasciano stare: la modifica in corso si confronta con i valori di partenza.
  const [visti, setVisti] = useState(initialProducts);
  if (visti !== initialProducts) {
    setVisti(initialProducts);
    if (!aperto) setProducts(initialProducts);
  }

  // Si mostrano sempre tutti gli articoli: la ricerca "differita" lascia fluida
  // la digitazione mentre l'elenco lungo si aggiorna.
  const cercato = useDeferredValue(search);
  const filtered = useMemo(() => {
    const q = cercato.trim().toLowerCase();
    const trovati = products.filter((p) => {
      if (!matchCategoria(p, activeCat, activeSub)) return false;
      if (stato === "low" && !isLow(p)) return false;
      if (stato === "finiti" && p.quantita > 0) return false;
      if (stato === "ok" && isLow(p)) return false;
      if (fornitore && (p.fornitore ?? SENZA_FORNITORE) !== fornitore) return false;
      if (q) {
        const hay = `${p.prodotto} ${p.fornitore ?? ""} ${p.zona ?? ""} ${
          p.tipologia ?? ""
        }`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
    const cmp = CONFRONTA[ordine.key];
    const verso = ordine.giu ? -1 : 1;
    return trovati.sort((a, b) => cmp(a, b) * verso || testo(a.prodotto, b.prodotto));
  }, [products, cercato, activeCat, activeSub, stato, fornitore, ordine]);

  const nLow = useMemo(() => products.filter(isLow).length, [products]);
  const nLowFiltrati = useMemo(() => filtered.filter(isLow).length, [filtered]);

  const totValue = useMemo(
    () =>
      filtered.reduce(
        (s, p) => s + valoreRiga(p.prezzoUnit, p.ivaRate, p.quantita),
        0,
      ),
    [filtered],
  );

  const scegliCategoria = (c: string | null, sc: string | null) => {
    setActiveCat(c);
    setActiveSub(sc);
  };
  const filtro = <CategoriaFiltro products={products} cat={activeCat} sub={activeSub} onChange={scegliCategoria} />;

  function azzera() {
    setSearch("");
    scegliCategoria(null, null);
    setFornitore("");
    setStato("tutti");
  }

  const colonne = useMemo(() => COLONNE.filter((c) => !nascoste.has(c.key)), [nascoste]);
  const apri = useCallback((id: string) => {
    setSelectedId(id);
    setAperto(true);
  }, []);
  const ordinaPer = (key: Chiave) => setOrdine((o) => ({ key, giu: o.key === key ? !o.giu : false }));
  const ordineScelto = ORDINI.find((o) => idOrdine(o.ordine) === idOrdine(ordine));
  const filtriAttivi = !!(search || activeCat || fornitore || stato !== "tutti");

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
    setAperto(false);
  }

  return (
    <div className="flex flex-col gap-4">
      <PageHeader
        compatto
        titolo="Inventario"
        sottotitolo={
          <span className="tabular-nums">
            {fmtConta(filtered.length)} articoli · {fmtEur(totValue)} IVA inclusa
          </span>
        }
        azioni={
          <>
            <button type="button" onClick={() => setFullscreen(true)} className={`${ui.btnSecondario} max-md:!hidden`}>
              <IconExpand width={16} height={16} /> Schermo intero
            </button>
            <ScaricaLink href="/api/products/export" className={ui.btnSecondario} icona compatto>
              Esporta CSV
            </ScaricaLink>
            {/* sul telefono c'è il "+" nella barra in basso */}
            <Link href="/aggiungi" className={`${ui.btnPrimario} max-lg:!hidden`}>
              <IconPlus width={16} height={16} strokeWidth={2.2} /> Nuovo articolo
            </Link>
          </>
        }
      />

      {/* Ricerca e filtri. Sul telefono la ricerca resta agganciata in alto e i
          filtri scorrono di lato su una riga sola. */}
      <div className="contents md:flex md:flex-wrap md:items-center md:gap-2">
        <div className="relative w-full max-md:sticky max-md:top-[calc(var(--testata)+8px)] max-md:z-20 max-md:before:absolute max-md:before:-inset-x-4 max-md:before:-inset-y-2 max-md:before:-z-10 max-md:before:bg-fondo max-md:before:content-[''] md:w-auto md:max-w-[420px] md:flex-[1_1_280px]">
          <IconSearch width={15} height={15} className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-muted" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            aria-label="Cerca nel magazzino"
            enterKeyHint="search"
            autoCorrect="off"
            onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
            placeholder="Cerca prodotto, fornitore, zona…"
            className={ui.cerca}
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
        <div className="striscia -mx-4 flex items-center gap-2 px-4 py-px sm:-mx-6 sm:px-6 md:contents">
        <PillSelect
          etichetta="Fornitore"
          valore={fornitore === "" ? "Tutti" : fornitore === SENZA_FORNITORE ? "Senza" : fornitore}
          value={fornitore}
          onChange={setFornitore}
        >
          <option value="">Tutti</option>
          <option value={SENZA_FORNITORE}>Senza fornitore</option>
          {suggerimenti.fornitori.map((f) => (
            <option key={f} value={f}>
              {f}
            </option>
          ))}
        </PillSelect>
        <PillSelect
          etichetta="Stato"
          valore={STATI.find((x) => x.key === stato)!.label}
          value={stato}
          onChange={(v) => setStato(v as FiltroStato)}
        >
          {STATI.map((x) => (
            <option key={x.key} value={x.key}>
              {x.label}
            </option>
          ))}
        </PillSelect>
        <button
          type="button"
          aria-pressed={stato === "low"}
          onClick={() => setStato((v) => (v === "low" ? "tutti" : "low"))}
          className={`${pillola} ${stato === "low" ? "!bg-warnbg !shadow-[0_0_0_1px_#ff9500]" : ""}`}
        >
          Sotto scorta <b className="font-semibold tabular-nums text-warn">{fmtConta(nLow)}</b>
        </button>
        <span className="hidden flex-1 lg:block" />
        <div className="relative hidden md:block">
          <button type="button" aria-expanded={menuColonne} onClick={() => setMenuColonne((v) => !v)} className={pillola}>
            <IconColonne width={15} height={15} /> Colonne
          </button>
          {menuColonne && (
            <>
              <div className="fixed inset-0 z-20" onClick={() => setMenuColonne(false)} />
              <div className="absolute right-0 top-[50px] z-30 w-56 overflow-hidden rounded-[14px] bg-white py-1.5 shadow-[0_0_0_.5px_rgba(0,0,0,.08),0_12px_40px_rgba(0,0,0,.16)]">
                {COLONNE.map((c) => (
                  <label key={c.key} className="flex min-h-9 cursor-pointer items-center gap-2.5 px-4 text-[14px] hover:bg-fondo">
                    <input
                      type="checkbox"
                      className="size-4 accent-accent"
                      checked={!nascoste.has(c.key)}
                      onChange={() =>
                        setNascoste((n) => {
                          const nuove = new Set(n);
                          if (!nuove.delete(c.key)) nuove.add(c.key);
                          return nuove;
                        })
                      }
                    />
                    {c.label}
                  </label>
                ))}
              </div>
            </>
          )}
        </div>
        <PillSelect
          icona={<IconOrdina width={15} height={15} />}
          etichetta="Ordina"
          valore={
            ordineScelto?.label ?? `${COLONNE.find((c) => c.key === ordine.key)?.label ?? "Prodotto"} ${ordine.giu ? "▼" : "▲"}`
          }
          neutro
          value={idOrdine(ordine)}
          onChange={(v) => {
            const o = ORDINI.find((x) => idOrdine(x.ordine) === v);
            if (o) setOrdine(o.ordine);
          }}
        >
          {!ordineScelto && <option value={idOrdine(ordine)}>Dalla colonna scelta</option>}
          {ORDINI.map((o) => (
            <option key={idOrdine(o.ordine)} value={idOrdine(o.ordine)}>
              {o.label}
            </option>
          ))}
        </PillSelect>
        </div>
      </div>

      {/* Foglio articoli (computer e tablet) */}
      <section aria-label="Foglio articoli" className="hidden overflow-hidden rounded-[14px] bg-white shadow-card md:block">
        <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1 border-b border-line bg-fondo px-2 py-1.5">
          <CategoriaFiltro foglio products={products} cat={activeCat} sub={activeSub} onChange={scegliCategoria} />
          {selected && (
            <p className="px-2.5 text-[13px] tabular-nums text-muted">
              Selezionato: {selected.prodotto} · valore {fmtEur(valore(selected))}
            </p>
          )}
        </div>
        <div className="max-h-[max(420px,calc(100vh-290px))] overflow-auto">
          <table className="foglio min-w-[1120px]">
            <thead>
              <tr>
                <th scope="col" className="rn !text-center">#</th>
                <Intestazione k="prodotto" label="Prodotto" ordine={ordine} onClick={ordinaPer} />
                {colonne.map((c) => (
                  <Intestazione key={c.key} k={c.key} label={c.label} dx={c.dx} ordine={ordine} onClick={ordinaPer} />
                ))}
              </tr>
            </thead>
            <tbody>
              {filtered.map((p, i) => (
                <RigaFoglio key={p.id} p={p} n={i + 1} colonne={colonne} scelta={p.id === selectedId} onApri={apri} />
              ))}
            </tbody>
            {filtered.length > 0 && (
              <tfoot>
                <tr>
                  <td className="rn" />
                  <td>{fmtConta(filtered.length)} articoli</td>
                  {colonne.map((c) =>
                    c.key === "valore" ? (
                      <td key={c.key} className="dx">{fmtEur(totValue)}</td>
                    ) : c.key === "stato" ? (
                      <td key={c.key} className="!text-warn">{nLowFiltrati > 0 ? `${fmtConta(nLowFiltrati)} sotto scorta` : ""}</td>
                    ) : (
                      <td key={c.key} />
                    ),
                  )}
                </tr>
              </tfoot>
            )}
          </table>
          {filtered.length === 0 && <Vuoto onReset={filtriAttivi ? azzera : undefined} />}
        </div>
      </section>

      {/* Lista (telefono) */}
      <div className="flex flex-col gap-3 md:hidden">
        {filtro}
        {filtered.length === 0 ? (
          <div className={ui.card}>
            <Vuoto onReset={filtriAttivi ? azzera : undefined} />
          </div>
        ) : (
          <div className={ui.card}>
            {filtered.map((p) => (
              <RigaLista key={p.id} p={p} onApri={apri} />
            ))}
          </div>
        )}
      </div>

      {fullscreen && (
        <TabellaSchermoIntero
          rows={filtered}
          search={search}
          onSearch={setSearch}
          filtro={filtro}
          onSelect={apri}
          onClose={() => setFullscreen(false)}
        />
      )}

      {selected && aperto && (
        <ProductDrawer
          key={selected.id}
          product={selected}
          suggerimenti={suggerimenti}
          onClose={() => setAperto(false)}
          onUpdated={onUpdated}
          onDeleted={onDeleted}
          canDelete={isAdmin}
        />
      )}
    </div>
  );
}

const pillola =
  "relative inline-flex min-h-11 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full bg-white px-3.5 text-[14px] font-medium text-ink shadow-[0_0_0_1px_#e8e8ed] transition hover:bg-[#fafafc]";

const coloreQta = (p: ProductDTO) => (p.quantita <= 0 ? "text-danger" : isLow(p) ? "text-warn" : "text-ink");

/** Pillola "Etichetta: valore ▾" con sopra il menu nativo del browser. */
function PillSelect({
  etichetta,
  valore,
  value,
  onChange,
  icona,
  neutro,
  children,
}: {
  etichetta: string;
  valore: string;
  value: string;
  onChange: (v: string) => void;
  icona?: React.ReactNode;
  neutro?: boolean;
  children: React.ReactNode;
}) {
  return (
    <span className={`${pillola} has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-accent`}>
      {icona}
      {etichetta}:
      <span className={`max-w-[170px] truncate ${neutro ? "" : "font-semibold text-accent"}`}>{valore}</span>
      <span aria-hidden className="text-[11px]">▾</span>
      <select
        aria-label={etichetta}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        className="absolute inset-0 w-full cursor-pointer text-[16px] opacity-0"
      >
        {children}
      </select>
    </span>
  );
}

function Intestazione({
  k,
  label,
  dx,
  ordine,
  onClick,
}: {
  k: Chiave;
  label: string;
  dx?: boolean;
  ordine: Ordine;
  onClick: (k: Chiave) => void;
}) {
  const attiva = ordine.key === k;
  return (
    <th scope="col" className={dx ? "dx" : ""} aria-sort={attiva ? (ordine.giu ? "descending" : "ascending") : undefined}>
      <button type="button" onClick={() => onClick(k)} className={`h-full ${attiva ? "text-ink" : "hover:text-ink"}`}>
        {label}
        {attiva ? (ordine.giu ? " ▼" : " ▲") : ""}
      </button>
    </th>
  );
}

// Con tutti gli articoli in pagina le righe sono memorizzate: aprendo una scheda
// o digitando si ridisegnano solo quelle che cambiano.
const RigaFoglio = memo(function RigaFoglio({
  p,
  n,
  colonne,
  scelta,
  onApri,
}: {
  p: ProductDTO;
  n: number;
  colonne: typeof COLONNE;
  scelta: boolean;
  onApri: (id: string) => void;
}) {
  return (
    <tr
      tabIndex={0}
      onClick={() => onApri(p.id)}
      onKeyDown={(e) => {
        if (e.key === "Enter") onApri(p.id);
      }}
      className={scelta ? "sel" : ""}
    >
      <td className="rn">{n}</td>
      <th scope="row">
        <span className="block max-w-[290px] truncate" title={p.prodotto}>{p.prodotto}</span>
      </th>
      {colonne.map((c) => (
        <Cella key={c.key} k={c.key} p={p} />
      ))}
    </tr>
  );
});

const RigaLista = memo(function RigaLista({ p, onApri }: { p: ProductDTO; onApri: (id: string) => void }) {
  const st = statoArticolo(p);
  return (
    <button
      type="button"
      onClick={() => onApri(p.id)}
      className="flex w-full items-center [contain-intrinsic-size:auto_86px] [content-visibility:auto] justify-between gap-3 border-b border-line2 px-4 py-3 text-left last:border-0 active:bg-accent-soft"
    >
      <span className="min-w-0">
        <span className="line-clamp-2 text-[15px] font-medium leading-snug">{p.prodotto}</span>
        <span className="mt-0.5 block truncate text-[13px] text-muted">
          {nomeCategoria(p.categoria)}
          {p.fornitore ? ` · ${p.fornitore}` : ""}
        </span>
        <span className="mt-0.5 block text-[13px] tabular-nums text-muted">
          {fmtEur(prezzoLordo(p.prezzoUnit, p.ivaRate))} ivato · totale {fmtEur(valore(p))}
        </span>
      </span>
      <span className="shrink-0 text-right">
        <span className={`block text-[15px] font-semibold tabular-nums ${coloreQta(p)}`}>{fmtQta(p.quantita, p.unita)}</span>
        <span className="mt-0.5 block text-[12px]">
          <Stato tono={st.tono}>{st.testo}</Stato>
        </span>
      </span>
    </button>
  );
});

function Cella({ k, p }: { k: Colonna; p: ProductDTO }) {
  const assente = <span className="text-muted">—</span>;
  switch (k) {
    case "categoria":
      return <td>{nomeCategoria(p.categoria)}</td>;
    case "tipo":
      return <td className="text-muted">{[p.tipologia, p.zona].filter(Boolean).join(" · ") || "—"}</td>;
    case "fornitore":
      return (
        <td>
          {p.fornitore ? <span className="block max-w-[190px] truncate" title={p.fornitore}>{p.fornitore}</span> : assente}
        </td>
      );
    case "prezzo":
      return <td className="dx">{p.prezzoUnit > 0 ? fmtEur(p.prezzoUnit) : assente}</td>;
    case "iva":
      return <td className="dx text-muted">{fmtNum(p.ivaRate)}%</td>;
    case "ivato":
      return <td className="dx">{p.prezzoUnit > 0 ? fmtEur(prezzoLordo(p.prezzoUnit, p.ivaRate)) : assente}</td>;
    case "giacenza":
      return <td className={`dx ${isLow(p) ? `font-semibold ${coloreQta(p)}` : ""}`}>{fmtQta(p.quantita, p.unita)}</td>;
    case "soglia":
      return <td className="dx text-muted">{fmtNum(p.sogliaMin)}</td>;
    case "valore":
      return <td className="dx">{fmtEur(valore(p))}</td>;
    case "stato": {
      const st = statoArticolo(p);
      return (
        <td className="text-[12px]">
          <Stato tono={st.tono}>{st.testo}</Stato>
        </td>
      );
    }
  }
}

function Vuoto({ onReset }: { onReset?: () => void }) {
  return (
    <div className="flex flex-col items-center gap-3 px-4 py-12 text-center text-[15px] text-muted">
      Nessun articolo trovato.
      {onReset && (
        <button type="button" onClick={onReset} className={ui.btnSecondario}>
          Togli i filtri
        </button>
      )}
    </div>
  );
}
