"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { fmtEur, prezzoLordo } from "@/lib/format";
import { IconSpinner, IconCheck, IconScan, IconPlus } from "@/components/icons";
import { PageHeader, ui } from "@/components/ui";

const inputCls = `${ui.input} py-3`;
const labelCls = ui.etichetta;

export function AddForm({
  categorie,
  fornitori,
}: {
  categorie: string[];
  fornitori: string[];
}) {
  const router = useRouter();
  const [f, setF] = useState({
    prodotto: "",
    categoria: "",
    tipologia: "",
    zona: "",
    fornitore: "",
    prezzoUnit: "",
    ivaRate: "22",
    quantita: "0",
    sogliaMin: "3",
  });
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) =>
    setF((s) => ({ ...s, [k]: e.target.value }));

  const prezzoNet = Number(f.prezzoUnit.replace(",", ".")) || 0;
  const iva = Number(f.ivaRate) || 0;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!f.prodotto.trim() || !f.categoria.trim()) {
      setError("Prodotto e categoria sono obbligatori");
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const res = await fetch("/api/products", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(f),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? "Errore");
      setDone(true);
      setTimeout(() => {
        router.push("/inventario");
        router.refresh();
      }, 700);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Errore");
      setLoading(false);
    }
  }

  return (
    <div className="mx-auto flex w-full max-w-2xl flex-col gap-5">
      <PageHeader
        icona={<IconPlus width={20} height={20} />}
        titolo="Aggiungi articolo"
        sottotitolo="Inserimento manuale di un nuovo prodotto in magazzino."
        azioni={
          <Link href="/scansiona" className={ui.btnSecondario}>
            <IconScan width={16} height={16} /> Usa la scansione bolla
          </Link>
        }
      />

      <form
        onSubmit={submit}
        className={`${ui.card} flex flex-col gap-5 p-5 sm:p-6`}
      >
        <span aria-hidden className="-mx-5 -mt-5 mb-0 block h-1 bg-gradient-to-r from-brand via-brand/50 to-transparent sm:-mx-6 sm:-mt-6" />
        <label className="flex flex-col gap-1.5">
          <span className={labelCls}>Prodotto *</span>
          <input
            value={f.prodotto}
            onChange={set("prodotto")}
            className={inputCls}
            placeholder="Es. Acqua Panna 50 cl"
            autoFocus
          />
        </label>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <label className="flex flex-col gap-1.5">
            <span className={labelCls}>Categoria *</span>
            <input
              value={f.categoria}
              onChange={set("categoria")}
              className={inputCls}
              placeholder="Vini, Bevande, Gin…"
              list="cats"
            />
            <datalist id="cats">
              {categorie.map((c) => (
                <option key={c} value={c} />
              ))}
            </datalist>
          </label>
          <label className="flex flex-col gap-1.5">
            <span className={labelCls}>Fornitore</span>
            <input
              value={f.fornitore}
              onChange={set("fornitore")}
              className={inputCls}
              placeholder="Es. Degiorgio"
              list="forns"
            />
            <datalist id="forns">
              {fornitori.map((c) => (
                <option key={c} value={c} />
              ))}
            </datalist>
          </label>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <label className="flex flex-col gap-1.5">
            <span className={labelCls}>Tipologia (vini)</span>
            <input
              value={f.tipologia}
              onChange={set("tipologia")}
              className={inputCls}
              placeholder="Rosso, Bianco, Bollicina…"
            />
          </label>
          <label className="flex flex-col gap-1.5">
            <span className={labelCls}>Zona (vini)</span>
            <input
              value={f.zona}
              onChange={set("zona")}
              className={inputCls}
              placeholder="Sicilia, Borgogna…"
            />
          </label>
        </div>

        <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
          <label className="flex flex-col gap-1.5">
            <span className={labelCls}>Prezzo netto €</span>
            <input
              inputMode="decimal"
              value={f.prezzoUnit}
              onChange={set("prezzoUnit")}
              className={inputCls}
              placeholder="0,00"
            />
          </label>
          <label className="flex flex-col gap-1.5">
            <span className={labelCls}>IVA %</span>
            <input
              inputMode="numeric"
              value={f.ivaRate}
              onChange={set("ivaRate")}
              className={inputCls}
            />
          </label>
          <label className="flex flex-col gap-1.5">
            <span className={labelCls}>Quantità</span>
            <input
              inputMode="numeric"
              value={f.quantita}
              onChange={set("quantita")}
              className={inputCls}
            />
          </label>
          <label className="flex flex-col gap-1.5">
            <span className={labelCls}>Soglia min.</span>
            <input
              inputMode="numeric"
              value={f.sogliaMin}
              onChange={set("sogliaMin")}
              className={inputCls}
            />
          </label>
        </div>

        {prezzoNet > 0 && (
          <p className="rounded-xl bg-brand/20 px-3.5 py-2.5 text-[13px] text-slate">
            Prezzo IVA inclusa:{" "}
            <span className="font-semibold tabular-nums text-ink">
              {fmtEur(prezzoLordo(prezzoNet, iva))}
            </span>
          </p>
        )}

        {error && (
          <p className="rounded-xl border border-danger/20 bg-danger/10 px-3.5 py-2.5 text-[13px] font-medium text-danger">
            {error}
          </p>
        )}

        <div className="flex gap-3 border-t border-line2 pt-5">
          <Link
            href="/inventario"
            className={`${ui.btnSecondario} px-5 py-3.5 text-[14px]`}
          >
            Annulla
          </Link>
          <button
            type="submit"
            disabled={loading || done}
            className={`${ui.btnPrimario} flex-1 py-3.5 text-[15px]`}
          >
            {loading && <IconSpinner width={18} height={18} />}
            {done && <IconCheck width={18} height={18} />}
            {done ? "Aggiunto!" : loading ? "Salvataggio…" : "Aggiungi al magazzino"}
          </button>
        </div>
      </form>
    </div>
  );
}
