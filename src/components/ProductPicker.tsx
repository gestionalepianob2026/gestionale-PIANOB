"use client";

import { useMemo, useState } from "react";
import { fmtQta, nomeCategoria, type ProductDTO } from "@/lib/format";
import { cercaProdotti } from "@/lib/consumi";
import { costruisciIndice, cercaSimili } from "@/lib/somiglianza";
import { IconSearch, IconClose } from "@/components/icons";
import { ui } from "@/components/ui";

export function ProductPicker({
  products,
  termine,
  onPick,
  onClose,
}: {
  products: ProductDTO[];
  termine: string;
  onPick: (p: ProductDTO) => void;
  onClose: () => void;
}) {
  const [q, setQ] = useState(termine);
  // Ricerca per parole, tollerante ai refusi ("cocha" → Coca Cola).
  // Se non trova nulla (tipico dei nomi lunghi delle bolle) usa la somiglianza.
  const indice = useMemo(() => costruisciIndice(products), [products]);
  const filtered = useMemo(() => {
    const diretti = cercaProdotti(products, q, 50);
    if (diretti.length > 0 || q.trim().length < 3) return diretti;
    const byId = new Map(products.map((p) => [p.id, p]));
    return cercaSimili(indice, q, { max: 30, minimo: 0.15 }).map((c) => byId.get(c.id)!);
  }, [products, q, indice]);

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center sm:items-center">
      <div className="anim-velo absolute inset-0 bg-black/30 backdrop-blur-[2px]" onClick={onClose} />
      <div className="anim-sale relative flex h-[calc(100dvh-env(safe-area-inset-top)-12px)] w-full sm:h-auto sm:max-h-[80vh] max-w-lg flex-col overflow-hidden rounded-t-[18px] bg-white shadow-2xl sm:rounded-[18px]">
        <div className={`p-4 ${ui.testata}`}>
          <div className="flex items-center justify-between">
            <h3 className="text-[19px] font-semibold tracking-[-0.01em]">Scegli il prodotto</h3>
            <button
              type="button"
              aria-label="Chiudi"
              onClick={onClose}
              className="grid size-9 place-items-center rounded-full bg-velo text-slate transition hover:bg-velo2"
            >
              <IconClose width={17} height={17} />
            </button>
          </div>
          <div className="relative mt-3">
            <IconSearch
              width={17}
              height={17}
              className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted2"
            />
            <input
              autoFocus
              value={q}
              onChange={(e) => setQ(e.target.value)}
              placeholder="Cerca prodotto…"
              className={`${ui.input} !pl-10`}
            />
          </div>
        </div>
        <div className="flex-1 overflow-y-auto overscroll-contain p-2 max-sm:pb-[45vh]">
          {filtered.map((p) => (
            <button
              key={p.id}
              onClick={() => onPick(p)}
              className="flex w-full items-center justify-between gap-3 rounded-xl px-3 py-2.5 text-left transition hover:bg-accent-soft"
            >
              <div className="min-w-0">
                <p className="truncate text-[15px] font-medium">{p.prodotto}</p>
                <p className="truncate text-[13px] text-muted">
                  {nomeCategoria(p.categoria)}
                  {p.fornitore ? ` · ${p.fornitore}` : ""}
                </p>
              </div>
              <span className="shrink-0 text-[14px] font-medium tabular-nums text-muted">
                {fmtQta(p.quantita, p.unita)}
              </span>
            </button>
          ))}
          {filtered.length === 0 && (
            <p className="p-6 text-center text-[13px] text-muted2">
              Nessun prodotto trovato.
            </p>
          )}
        </div>
      </div>
    </div>
  );
}
