"use client";

import { useEffect } from "react";
import { fmtConta, fmtEur, fmtNum, nomeCategoria, prezzoLordo, valoreRiga, isLow, type ProductDTO } from "@/lib/format";
import { IconClose, IconSearch } from "@/components/icons";
import { ui } from "@/components/ui";

// Tabella a tutto schermo in stile foglio Excel: tutte le colonne, griglia,
// intestazione fissa, prima colonna fissa. Mostra tutte le righe filtrate.
export function TabellaSchermoIntero({
  rows,
  search,
  onSearch,
  filtro,
  onSelect,
  onClose,
}: {
  rows: ProductDTO[];
  search: string;
  onSearch: (v: string) => void;
  filtro: React.ReactNode;
  onSelect: (id: string) => void;
  onClose: () => void;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = prev;
    };
  }, [onClose]);

  const totale = rows.reduce((s, p) => s + valoreRiga(p.prezzoUnit, p.ivaRate, p.quantita), 0);
  return (
    <div className="fixed inset-0 z-50 flex flex-col bg-white">
      <div className={`flex flex-wrap items-center gap-3 px-4 py-3 sm:px-6 ${ui.testata}`}>
        <h2 className="text-[22px] font-semibold tracking-[-0.02em]">Inventario</h2>
        <span className="text-[14px] tabular-nums text-muted">
          {fmtConta(rows.length)} articoli · {fmtEur(totale)} IVA inclusa
        </span>
        <div className="relative ml-auto w-full max-w-md">
          <IconSearch width={15} height={15} className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-muted" />
          <input
            value={search}
            onChange={(e) => onSearch(e.target.value)}
            aria-label="Cerca nel magazzino"
            placeholder="Cerca prodotto, fornitore…"
            className={ui.cerca}
          />
        </div>
        <button type="button" onClick={onClose} className={ui.btnSecondario}>
          <IconClose width={16} height={16} /> Chiudi
        </button>
      </div>

      <div className="border-b border-line bg-fondo px-4 py-2.5 sm:px-6">{filtro}</div>

      <div className="min-h-0 flex-1 overflow-auto">
        <table className="foglio min-w-[1100px]">
          <thead>
            <tr>
              <th scope="col" className="left-0 !z-[3] min-w-[320px]">Prodotto</th>
              <th scope="col">Categoria</th>
              <th scope="col">Sottocategoria</th>
              <th scope="col">Zona</th>
              <th scope="col">Fornitore</th>
              <th scope="col" className="dx">Prezzo netto</th>
              <th scope="col" className="dx">IVA</th>
              <th scope="col" className="dx">Prezzo ivato</th>
              <th scope="col" className="dx">Giacenza</th>
              <th scope="col" className="dx">Valore</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((p) => (
              <tr key={p.id} onClick={() => onSelect(p.id)}>
                <th scope="row" className="sticky left-0 z-[1] min-w-[320px]">{p.prodotto}</th>
                <td>{nomeCategoria(p.categoria)}</td>
                <td className="text-muted">{p.tipologia ?? ""}</td>
                <td className="text-muted">{p.zona ?? ""}</td>
                <td>{p.fornitore ?? ""}</td>
                <td className="dx">{fmtEur(p.prezzoUnit)}</td>
                <td className="dx text-muted">{fmtNum(p.ivaRate)}%</td>
                <td className="dx">{fmtEur(prezzoLordo(p.prezzoUnit, p.ivaRate))}</td>
                <td className={`dx ${p.quantita <= 0 ? "font-semibold text-danger" : isLow(p) ? "font-semibold text-warn" : ""}`}>
                  {fmtNum(p.quantita)}
                  {p.unita ? ` ${p.unita}` : ""}
                </td>
                <td className="dx">{fmtEur(valoreRiga(p.prezzoUnit, p.ivaRate, p.quantita))}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {rows.length === 0 && (
          <div className="p-10 text-center text-[13px] text-muted2">Nessun articolo trovato.</div>
        )}
      </div>
    </div>
  );
}
