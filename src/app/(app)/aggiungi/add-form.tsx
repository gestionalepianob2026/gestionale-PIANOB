"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { fmtEur, nomeCategoria, prezzoLordo, valoreRiga } from "@/lib/format";
import { IconSpinner, IconCheck } from "@/components/icons";
import { Gruppo, PageHeader, Stato, statoArticolo, ui } from "@/components/ui";

const inputCls =
  "min-h-11 w-full min-w-0 border-0 bg-transparent text-right text-[16px] lg:text-[15px] text-ink outline-none placeholder:text-muted2";
const NUOVA = "__nuova__";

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

  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
    setF((s) => ({ ...s, [k]: e.target.value }));

  const prezzoNet = Number(f.prezzoUnit.replace(",", ".")) || 0;
  const iva = Number(f.ivaRate) || 0;
  const quantita = Math.max(0, Number(f.quantita.replace(",", ".")) || 0);
  const soglia = Math.max(0, Number(f.sogliaMin.replace(",", ".")) || 0);
  const st = statoArticolo({ quantita, sogliaMin: soglia });
  // categoria scritta a mano, quando non è tra quelle già usate
  const [catLibera, setCatLibera] = useState(categorie.length === 0);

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
    <div className="flex flex-col gap-6 lg:gap-7">
      <PageHeader
        titolo="Aggiungi articolo"
        sottotitolo="Inserimento manuale di un nuovo prodotto in magazzino."
        azioni={
          <Link href="/scansiona" className={ui.btnSecondario}>
            Usa la scansione bolla
          </Link>
        }
      />

      <div className="flex flex-wrap items-start gap-7">
        <form onSubmit={submit} className="flex min-w-0 flex-[999_1_480px] flex-col gap-6 max-sm:basis-full">
          <Gruppo titolo="Prodotto">
            <Campo id="nome" label="Nome" obbligatorio>
              <input
                id="nome"
                value={f.prodotto}
                onChange={set("prodotto")}
                className={inputCls}
                placeholder="Es. Acqua Panna 50 cl"
                autoComplete="off"
                autoFocus
              />
            </Campo>
            <Campo id="cat" label="Categoria" obbligatorio>
              {catLibera ? (
                <span className="flex items-center gap-2">
                  <input
                    id="cat"
                    value={f.categoria}
                    onChange={set("categoria")}
                    className={inputCls}
                    placeholder="Nome della categoria"
                    autoComplete="off"
                  />
                  {categorie.length > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        setCatLibera(false);
                        setF((s) => ({ ...s, categoria: "" }));
                      }}
                      className="min-h-11 shrink-0 text-[14px] text-accent"
                    >
                      Elenco
                    </button>
                  )}
                </span>
              ) : (
                <select
                  id="cat"
                  value={f.categoria}
                  onChange={(e) => {
                    if (e.target.value === NUOVA) {
                      setCatLibera(true);
                      setF((s) => ({ ...s, categoria: "" }));
                    } else set("categoria")(e);
                  }}
                  className={`${inputCls} [text-align-last:right] ${f.categoria ? "" : "!text-muted2"}`}
                >
                  <option value="">Scegli</option>
                  {categorie.map((c) => (
                    <option key={c} value={c}>
                      {nomeCategoria(c)}
                    </option>
                  ))}
                  <option value={NUOVA}>Altra categoria…</option>
                </select>
              )}
            </Campo>
            <Campo id="forn" label="Fornitore">
              <input
                id="forn"
                value={f.fornitore}
                onChange={set("fornitore")}
                className={inputCls}
                placeholder="Es. De Giorgio S.r.l."
                list="forns"
              />
              <datalist id="forns">
                {fornitori.map((c) => (
                  <option key={c} value={c} />
                ))}
              </datalist>
            </Campo>
          </Gruppo>

          <Gruppo titolo="Vini" nota="Compila solo se l'articolo è un vino.">
            <Campo id="tipo" label="Tipologia">
              <input id="tipo" value={f.tipologia} onChange={set("tipologia")} className={inputCls} placeholder="Rosso, Bianco, Bollicine…" />
            </Campo>
            <Campo id="zona" label="Zona">
              <input id="zona" value={f.zona} onChange={set("zona")} className={inputCls} placeholder="Sicilia, Borgogna…" />
            </Campo>
          </Gruppo>

          <Gruppo titolo="Prezzo e scorte" nota="Sotto la soglia minima l'articolo compare in «Da riordinare» nella Dashboard.">
            <Campo id="prezzo" label="Prezzo netto €">
              <input
                id="prezzo"
                inputMode="decimal"
                value={f.prezzoUnit}
                onChange={set("prezzoUnit")}
                className={`${inputCls} tabular-nums`}
                placeholder="0,00"
              />
            </Campo>
            <Campo id="iva" label="IVA">
              <select id="iva" value={f.ivaRate} onChange={set("ivaRate")} className={`${inputCls} [text-align-last:right]`}>
                {["22", "10", "5", "4", "0"].map((v) => (
                  <option key={v} value={v}>
                    {v}%
                  </option>
                ))}
              </select>
            </Campo>
            <Campo id="qta" label="Quantità">
              <input id="qta" inputMode="decimal" value={f.quantita} onChange={set("quantita")} className={`${inputCls} tabular-nums`} />
            </Campo>
            <Campo id="soglia" label="Soglia minima">
              <input id="soglia" inputMode="decimal" value={f.sogliaMin} onChange={set("sogliaMin")} className={`${inputCls} tabular-nums`} />
            </Campo>
          </Gruppo>

          {error && <p className={ui.errore}>{error}</p>}

          <div className="flex flex-wrap justify-end gap-2.5">
            <Link href="/inventario" className={`${ui.btnSecondario} !text-[15px]`}>
              Annulla
            </Link>
            <button type="submit" disabled={loading || done} className={`${ui.btnPrimario} !text-[15px] max-sm:flex-1`}>
              {loading && !done && <IconSpinner width={18} height={18} />}
              {done && <IconCheck width={18} height={18} />}
              {done ? "Aggiunto" : loading ? "Salvataggio…" : "Aggiungi al magazzino"}
            </button>
          </div>
        </form>

        <aside className="min-w-0 flex-[1_1_280px]">
          <Gruppo titolo="Anteprima" nota="Si aggiorna mentre compili.">
            <Voce label="Prezzo IVA inclusa">
              <b className="font-semibold tabular-nums">{fmtEur(prezzoLordo(prezzoNet, iva))}</b>
            </Voce>
            <Voce label="Valore a magazzino">
              <b className="font-semibold tabular-nums">{fmtEur(valoreRiga(prezzoNet, iva, quantita))}</b>
            </Voce>
            <Voce label="Stato">
              <span className="text-[14px]">
                <Stato tono={st.tono}>{st.testo}</Stato>
              </span>
            </Voce>
          </Gruppo>
        </aside>
      </div>
    </div>
  );
}

function Campo({
  id,
  label,
  obbligatorio,
  children,
}: {
  id: string;
  label: string;
  obbligatorio?: boolean;
  children: React.ReactNode;
}) {
  return (
    <div className="grid min-h-[52px] grid-cols-[120px_minmax(0,1fr)] items-center gap-3 border-b border-line2 px-4 py-1 last:border-0 focus-within:bg-[#f5f9ff] sm:grid-cols-[170px_minmax(0,1fr)]">
      <label htmlFor={id} className="text-[15px]">
        {label} {obbligatorio && <b className="font-medium text-danger">*</b>}
      </label>
      <div className="min-w-0">{children}</div>
    </div>
  );
}

function Voce({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className={`${ui.riga} min-h-[50px] px-4 py-2 text-[15px]`}>
      <span className="text-muted">{label}</span>
      {children}
    </div>
  );
}
