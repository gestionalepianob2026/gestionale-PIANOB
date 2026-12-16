"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { fmtEur, fmtNum, fmtQta, nomeCategoria, type ProductDTO } from "@/lib/format";
import { ProductPicker } from "@/components/ProductPicker";
import {
  IconSpinner,
  IconScan,
  IconTrash,
  IconPlus,
  IconCheck,
  IconClose,
  IconAlert,
  IconDoc,
} from "@/components/icons";
import { Gruppo, PageHeader, Stato, ui } from "@/components/ui";

type Candidato = { id: string; prodotto: string; quantita: number };
type Fonte = "memoria" | "nome" | "ai" | "simile" | "nessuno" | "manuale";
type Riga = {
  prodotto: string;
  testoOriginale: string;
  codice: string | null;
  categoria: string;
  tipologia: string;
  fornitore: string;
  prezzoUnit: string;
  ivaRate: string;
  quantita: string;
  um: string;
  fattore: string; // pezzi di magazzino per 1 unità del documento
  pezziPerConfezione: number | null;
  dubbia: boolean;
  nota: string | null;
  productId: string | null; // articolo esistente da caricare (null = nuovo articolo)
  certo: boolean; // abbinamento sicuro o confermato dall'utente
  fonte: Fonte;
  confidenza: number;
  motivo: string | null;
  nuovoConfermato: boolean; // l'utente ha scelto di creare un articolo nuovo
  candidati: Candidato[];
};
type Meta = { numero: string; fornitore: string; data: string };

const empty = (): Riga => ({
  prodotto: "",
  testoOriginale: "",
  codice: null,
  categoria: "",
  tipologia: "",
  fornitore: "",
  prezzoUnit: "",
  ivaRate: "22",
  quantita: "1",
  um: "",
  fattore: "1",
  pezziPerConfezione: null,
  dubbia: false,
  nota: null,
  productId: null,
  certo: true,
  fonte: "manuale",
  confidenza: 0,
  motivo: null,
  nuovoConfermato: true,
  candidati: [],
});

/** Riga che aspetta una decisione dell'utente prima del salvataggio. */
function daDecidere(r: Riga) {
  if (!r.prodotto.trim()) return false;
  if (r.productId) return !r.certo;
  // nuovo articolo ma con candidati simili: potrebbe essere un doppione
  return !r.nuovoConfermato && r.candidati.length > 0;
}

export type BollaRecente = {
  id: string;
  numero: string | null;
  fornitore: string | null;
  data: string;
  totale: number;
};
const fmtGiorno = new Intl.DateTimeFormat("it-IT", { timeZone: "Europe/Rome", day: "numeric", month: "long" });

const inputCls =
  "min-h-10 w-full min-w-0 rounded-[10px] border-0 bg-fondo px-3 py-2 text-[16px] lg:text-[15px] text-ink outline-none transition placeholder:text-muted2 focus:ring-2 focus:ring-accent/60 tabular-nums";

const avvisoWarn = ui.avviso;
const avvisoErrore = `flex items-start gap-2 ${ui.errore}`;
const tasto = "inline-flex min-h-9 items-center gap-1 rounded-full px-3 text-[13px] font-medium transition";

const ACCEPT =
  "image/*,application/pdf,.pdf,.xlsx,.csv,.txt,.xml,.p7m";
const MAX_FILES = 6;

function isImage(f: File) {
  return f.type.startsWith("image/") || /\.(jpe?g|png|webp|gif)$/i.test(f.name);
}

/**
 * Riduce le foto del telefono (spesso 5-12 MB) a max 2400 px / JPEG: l'AI le
 * legge meglio e più in fretta, rientrano nel limite di 5 MB dell'API e si
 * corregge l'orientamento EXIF. Se qualcosa va storto restituisce l'originale.
 */
async function comprimiImmagine(f: File): Promise<File> {
  if (!isImage(f) || /\.gif$/i.test(f.name)) return f;
  try {
    const bmp = await createImageBitmap(f, { imageOrientation: "from-image" });
    const MAX = 2400;
    const scala = Math.min(1, MAX / Math.max(bmp.width, bmp.height));
    if (scala === 1 && f.size < 1_500_000 && /jpe?g/i.test(f.type)) {
      bmp.close();
      return f;
    }
    const w = Math.round(bmp.width * scala);
    const h = Math.round(bmp.height * scala);
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (!ctx) return f;
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(bmp, 0, 0, w, h);
    bmp.close();
    const blob: Blob | null = await new Promise((res) =>
      canvas.toBlob(res, "image/jpeg", 0.88),
    );
    if (!blob || blob.size >= f.size * 1.05) return blob && blob.size < f.size ? new File([blob], f.name.replace(/\.\w+$/, ".jpg"), { type: "image/jpeg" }) : f;
    return new File([blob], f.name.replace(/\.\w+$/, ".jpg"), { type: "image/jpeg" });
  } catch {
    return f;
  }
}

function nuovoInvio() {
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function numOr(v: string, def: number) {
  const n = Number(v.replace(",", "."));
  return Number.isFinite(n) ? n : def;
}

export function ScanClient({
  categorie,
  sottocategorie,
  products,
  aiEnabled,
  recenti,
  bozza,
  bozzaNonDisponibile = false,
}: {
  categorie: string[];
  sottocategorie: Record<string, string[]>;
  products: ProductDTO[];
  aiEnabled: boolean;
  recenti: BollaRecente[];
  /** bolla letta dal bot Telegram, da controllare e caricare qui */
  bozza?: { id: string; risultato: Record<string, unknown> } | null;
  bozzaNonDisponibile?: boolean;
}) {
  const router = useRouter();
  const fileRef = useRef<HTMLInputElement>(null);
  const fotoRef = useRef<HTMLInputElement>(null);
  const [sopra, setSopra] = useState(false); // file trascinato sopra il riquadro
  const [files, setFiles] = useState<File[]>([]);
  const [previews, setPreviews] = useState<Record<string, string>>({});
  const [preparing, setPreparing] = useState(false);
  const [analyzing, setAnalyzing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(
    bozzaNonDisponibile ? "Questa bolla del bot Telegram è già stata caricata o scartata (oppure non esiste più)." : null,
  );
  const [avvisi, setAvvisi] = useState<string[]>([]);
  const [fonte, setFonte] = useState<"ai" | "xml" | null>(null);
  const [meta, setMeta] = useState<Meta>({ numero: "", fornitore: "", data: "" });
  const [righe, setRighe] = useState<Riga[] | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [pickerFor, setPickerFor] = useState<number | null>(null);
  // bozza da Telegram: stessa chiave d'invio del pulsante nel gruppo, così la
  // merce non si carica due volte anche se la confermano in due posti
  const [invio, setInvio] = useState(() => (bozza ? `tg:${bozza.id}` : nuovoInvio()));
  const [bozzaId, setBozzaId] = useState<string | null>(bozza?.id ?? null);

  const byId = useMemo(() => new Map(products.map((p) => [p.id, p])), [products]);

  async function addFiles(list: FileList | null) {
    if (!list || list.length === 0) return;
    setError(null);
    setPreparing(true);
    try {
      const nuovi: File[] = [];
      const anteprime: Record<string, string> = {};
      for (const f of Array.from(list)) {
        const pronto = await comprimiImmagine(f);
        nuovi.push(pronto);
        if (isImage(pronto)) anteprime[pronto.name + pronto.size] = URL.createObjectURL(pronto);
      }
      setFiles((prev) => [...prev, ...nuovi].slice(0, MAX_FILES));
      setPreviews((p) => ({ ...p, ...anteprime }));
      if (files.length + nuovi.length > MAX_FILES)
        setError(`Massimo ${MAX_FILES} file per volta: ho tenuto i primi ${MAX_FILES}.`);
    } finally {
      setPreparing(false);
      if (fileRef.current) fileRef.current.value = "";
      if (fotoRef.current) fotoRef.current.value = "";
    }
  }

  const trascina = {
    onDragOver: (e: React.DragEvent) => {
      e.preventDefault();
      setSopra(true);
    },
    onDragLeave: (e: React.DragEvent) => {
      if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setSopra(false);
    },
    onDrop: (e: React.DragEvent) => {
      e.preventDefault();
      setSopra(false);
      if (!preparing && !analyzing) void addFiles(e.dataTransfer.files);
    },
  };

  function removeFile(i: number) {
    setFiles((fs) => fs.filter((_, j) => j !== i));
  }

  async function analyze() {
    if (files.length === 0) return;
    setAnalyzing(true);
    setError(null);
    try {
      const fd = new FormData();
      files.forEach((f) => fd.append("files", f));
      const res = await fetch("/api/scan", { method: "POST", body: fd });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data.error ?? "Errore durante l'analisi");
        if (data.code === "NO_API_KEY") setRighe([{ ...empty(), categoria: categorie[0] ?? "" }]); // inserimento manuale
        return;
      }
      applica(data);
    } catch {
      setError("Errore di rete durante l'analisi.");
    } finally {
      setAnalyzing(false);
    }
  }

  // Risultato della lettura (dal sito o dal bot Telegram) → righe da controllare.
  function applica(data: Record<string, unknown> & { righe?: Record<string, unknown>[] }) {
    {
      setFonte((data.fonte as "ai" | "xml") ?? "ai");
      setAvvisi(Array.isArray(data.avvisi) ? data.avvisi : []);
      setMeta({
        numero: (data.numero as string) ?? "",
        fornitore: (data.fornitore as string) ?? "",
        data: (data.data as string) ?? "",
      });
      const lette: Riga[] = (data.righe ?? []).map((r: Record<string, unknown>) => {
        const match = r.match as { id: string; certo: boolean } | null;
        const fonte = (r.fonte as Fonte) ?? "nessuno";
        const candidati = (r.candidati as Candidato[]) ?? [];
        return {
          prodotto: String(r.prodotto ?? ""),
          testoOriginale: String(r.testoOriginale ?? r.prodotto ?? ""),
          codice: (r.codice as string | null) ?? null,
          categoria: String(r.categoria ?? ""),
          tipologia: String(r.tipologia ?? ""),
          fornitore: String(r.fornitore ?? data.fornitore ?? ""),
          prezzoUnit: r.prezzoUnit ? String(r.prezzoUnit).replace(".", ",") : "",
          ivaRate: String(r.ivaRate ?? "22"),
          quantita: String(r.quantita ?? "1").replace(".", ","),
          um: String(r.um ?? ""),
          fattore: String(r.fattore ?? "1").replace(".", ","),
          pezziPerConfezione: typeof r.pezziPerConfezione === "number" ? r.pezziPerConfezione : null,
          dubbia: r.dubbia === true,
          nota: (r.nota as string | null) ?? null,
          productId: match?.id ?? null,
          certo: match?.certo ?? true,
          fonte,
          confidenza: Number(r.confidenza) || 0,
          motivo: (r.motivo as string | null) ?? null,
          // l'AI ha escluso tutti i candidati con sicurezza → nuovo senza chiedere
          nuovoConfermato: !match && (candidati.length === 0 || (fonte === "nessuno" && Number(r.confidenza) >= 0.85)),
          candidati,
        };
      });
      setRighe(lette.length ? lette : [{ ...empty(), categoria: categorie[0] ?? "" }]);
      if (lette.length === 0)
        setError("Nessuna riga rilevata. Aggiungile a mano o riprova con una foto più nitida.");
    }
  }

  // apertura dal pulsante del bot: la bolla è già letta
  const bozzaApplicata = useRef(false);
  useEffect(() => {
    if (!bozza || bozzaApplicata.current) return;
    bozzaApplicata.current = true;
    applica(bozza.risultato as Parameters<typeof applica>[0]);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [bozza]);

  function setRiga(i: number, patch: Partial<Riga>) {
    setRighe((rs) => rs!.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  }
  function removeRiga(i: number) {
    setRighe((rs) => rs!.filter((_, j) => j !== i));
  }

  function reset() {
    setInvio(nuovoInvio());
    setBozzaId(null);
    setFiles([]);
    setPreviews({});
    setRighe(null);
    setAvvisi([]);
    setFonte(null);
    setMeta({ numero: "", fornitore: "", data: "" });
    setError(null);
    if (fileRef.current) fileRef.current.value = "";
  }

  const valide = (righe ?? []).filter((r) => r.prodotto.trim() && numOr(r.quantita, 0) > 0);
  const inSospeso = valide.filter(daDecidere);
  const nAgg = valide.filter((r) => r.productId).length;
  const nNuovi = valide.length - nAgg;
  const totale = valide.reduce(
    (s, r) => s + numOr(r.prezzoUnit, 0) * (1 + numOr(r.ivaRate, 22) / 100) * numOr(r.quantita, 0),
    0,
  );

  async function confirm() {
    if (valide.length === 0) {
      setError("Aggiungi almeno un prodotto con quantità.");
      return;
    }
    if (inSospeso.length > 0) {
      setError(
        `${inSospeso.length === 1 ? "Una riga aspetta" : `${inSospeso.length} righe aspettano`} la tua conferma (in giallo): scegli l'articolo giusto o “Crea come nuovo”.`,
      );
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const res = await fetch("/api/bolle", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          invio,
          bozza: bozzaId,
          numero: meta.numero || null,
          fornitore: meta.fornitore || null,
          data: meta.data || null,
          righe: valide.map((r) => ({
            prodotto: r.prodotto,
            testoOriginale: r.testoOriginale || null,
            codice: r.codice,
            categoria: r.categoria || categorie[0] || "CUCINA",
            tipologia: r.tipologia || null,
            fattore: Math.max(0.001, numOr(r.fattore, 1)),
            fornitore: r.fornitore || null,
            prezzoUnit: numOr(r.prezzoUnit, 0),
            ivaRate: numOr(r.ivaRate, 22),
            quantita: numOr(r.quantita, 0),
            productId: r.productId,
          })),
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error ?? "Errore");
      setToast(
        `${data.aggiornati} articoli caricati in giacenza${data.nuovi ? ` · ${data.nuovi} nuovi inseriti` : ""}`,
      );
      setTimeout(() => {
        router.push("/inventario");
        router.refresh();
      }, 1100);
    } catch (e) {
      setError(e instanceof Error ? e.message : "Errore nel salvataggio");
      setSaving(false);
    }
  }

  return (
    <div className="flex flex-col gap-6 lg:gap-7">
      <PageHeader
        titolo="Scansiona bolla"
        sottotitolo="Carica la bolla o la fattura: il gestionale legge le righe e le abbina agli articoli già in magazzino. Tu controlli e confermi."
      />

      {!aiEnabled && (
        <div className={`flex items-start gap-2.5 ${avvisoWarn}`}>
          <IconAlert width={16} height={16} className="mt-0.5 shrink-0" />
          <span>
            La lettura AI non è attiva (manca la chiave API sul server).
            Le fatture elettroniche XML funzionano comunque; per foto, PDF ed
            Excel serve la chiave.
          </span>
        </div>
      )}

      <input
        ref={fileRef}
        type="file"
        multiple
        accept={ACCEPT}
        className="hidden"
        onChange={(e) => addFiles(e.target.files)}
      />
      <input
        ref={fotoRef}
        type="file"
        accept="image/*"
        capture="environment"
        className="hidden"
        onChange={(e) => addFiles(e.target.files)}
      />

      {!righe && (
        <div className="flex flex-col gap-6 lg:gap-7">
          <section className={`${ui.card} !rounded-[14px] p-3`} {...trascina}>
            {files.length === 0 ? (
              <div
                className={`flex flex-col items-center gap-4 rounded-xl border-2 border-dashed px-5 py-12 text-center transition sm:py-14 ${
                  sopra ? "border-accent bg-accent-soft" : "border-bordo bg-[#fbfbfd]"
                }`}
              >
                <span className="grid size-16 place-items-center rounded-[18px] bg-accent text-white">
                  {preparing ? <IconSpinner width={30} height={30} /> : <IconScan width={30} height={30} strokeWidth={1.7} />}
                </span>
                <div className="flex flex-col gap-1.5">
                  <p className="text-[22px] font-semibold">
                    <span className="max-lg:hidden">Trascina qui la bolla</span>
                    <span className="lg:hidden">Carica la bolla</span>
                  </p>
                  <p className="text-[15px] text-muted">Puoi caricare più foto o pagine dello stesso documento.</p>
                </div>
                <div className="flex flex-wrap justify-center gap-2.5">
                  <button type="button" onClick={() => fileRef.current?.click()} disabled={preparing} className={ui.btnPrimario}>
                    Scegli file
                  </button>
                  <button type="button" onClick={() => fotoRef.current?.click()} disabled={preparing} className={ui.btnSecondario}>
                    Scatta foto
                  </button>
                </div>
                <div className="flex flex-wrap justify-center gap-2 pt-1">
                  {["Foto, anche scritte a mano", "PDF", "Excel / CSV", "Fattura elettronica XML"].map((t) => (
                    <span key={t} className="inline-flex min-h-[30px] items-center rounded-full bg-fondo px-3 text-[13px] text-slate">
                      {t}
                    </span>
                  ))}
                </div>
                {error && (
                  <p className={`text-left ${avvisoErrore}`}>
                    <IconAlert width={16} height={16} className="mt-0.5 shrink-0" />
                    <span>{error}</span>
                  </p>
                )}
              </div>
            ) : (
              <div className={`rounded-xl p-2 sm:p-3 ${sopra ? "bg-accent-soft" : ""}`}>
                <h2 className="text-[19px] font-semibold tracking-[-0.01em]">
                  {files.length === 1 ? "1 file pronto" : `${files.length} file pronti`}
                </h2>
                <p className="mt-0.5 text-[14px] text-muted">Pagine dello stesso documento, massimo {MAX_FILES}.</p>
                <ul className="mt-3">
                  {files.map((f, i) => {
                    const src = previews[f.name + f.size];
                    return (
                      <li key={i} className={`${ui.riga} py-2.5`}>
                        {src ? (
                          /* eslint-disable-next-line @next/next/no-img-element */
                          <img src={src} alt="" className="size-14 shrink-0 rounded-[10px] object-cover" />
                        ) : (
                          <span className="grid size-14 shrink-0 place-items-center rounded-[10px] bg-accent-soft text-accent">
                            <IconDoc width={22} height={22} />
                          </span>
                        )}
                        <span className="min-w-0 flex-1">
                          <span className="block truncate text-[15px] font-medium">{f.name}</span>
                          <span className="block text-[13px] tabular-nums text-muted">
                            {(f.size / 1024 / 1024).toFixed(2).replace(".", ",")} MB
                          </span>
                        </span>
                        <button
                          type="button"
                          onClick={() => removeFile(i)}
                          disabled={analyzing}
                          className="grid size-10 shrink-0 place-items-center rounded-full text-muted2 transition hover:bg-velo hover:text-danger"
                          aria-label={`Rimuovi ${f.name}`}
                        >
                          <IconClose width={15} height={15} />
                        </button>
                      </li>
                    );
                  })}
                </ul>
                <div className="mt-4 flex flex-wrap gap-2.5">
                  <button type="button" onClick={analyze} disabled={analyzing || preparing} className={ui.btnPrimario}>
                    {analyzing && <IconSpinner width={18} height={18} />}
                    {analyzing ? "Lettura in corso…" : "Leggi il documento"}
                  </button>
                  {files.length < MAX_FILES && (
                    <button
                      type="button"
                      onClick={() => fileRef.current?.click()}
                      disabled={preparing || analyzing}
                      className={ui.btnSecondario}
                    >
                      {preparing ? <IconSpinner width={16} height={16} /> : <IconPlus width={16} height={16} />}
                      Aggiungi pagina
                    </button>
                  )}
                </div>
              {error && (
                <p className={`mt-3 ${avvisoErrore}`}>
                  <IconAlert width={15} height={15} className="mt-0.5 shrink-0" />
                  <span>{error}</span>
                </p>
              )}
              </div>
            )}
          </section>

          <ol className="grid gap-5 px-1 sm:grid-cols-3">
            {[
              { t: "Carica", s: "Foto, PDF, Excel o XML della bolla." },
              { t: "Controlla le righe", s: "Ogni riga è abbinata a un articolo; correggi quelle incerte." },
              { t: "Conferma", s: "Le quantità entrano in magazzino." },
            ].map((x, i) => (
              <li key={x.t} className="flex items-start gap-3.5">
                <b className="grid size-7 shrink-0 place-items-center rounded-full bg-accent-soft text-[14px] font-semibold text-accent">{i + 1}</b>
                <span className="flex flex-col gap-0.5">
                  <span className="text-[15px] font-semibold">{x.t}</span>
                  <span className="text-[14px] leading-[1.45] text-muted">{x.s}</span>
                </span>
              </li>
            ))}
          </ol>

          {recenti.length > 0 && (
            <Gruppo titolo="Bolle recenti">
              {recenti.map((b) => (
                <div key={b.id} className={`${ui.riga} min-h-[60px] px-4 py-2.5`}>
                  <span className="min-w-0">
                    <span className={`block truncate text-[15px] font-semibold ${b.fornitore ? "" : "text-warn"}`}>
                      {b.fornitore ?? "Senza fornitore"}
                    </span>
                    <span className="block text-[13px] text-muted">
                      {fmtGiorno.format(new Date(b.data))}
                      {b.numero ? ` · n. ${b.numero}` : ""}
                    </span>
                  </span>
                  <span className="flex shrink-0 items-center gap-4">
                    <span className="text-[15px] font-semibold tabular-nums">{fmtEur(b.totale)}</span>
                    <span className="hidden text-[14px] sm:block">
                      <Stato tono="ok">Caricata</Stato>
                    </span>
                  </span>
                </div>
              ))}
            </Gruppo>
          )}
        </div>
      )}

      {righe && (
        <div className="flex flex-col gap-4">
          {fonte === "xml" && (
            <p className="flex items-start gap-2 rounded-xl bg-okbg px-4 py-3 text-[14px] font-medium text-ok">
              <IconCheck width={15} height={15} className="mt-0.5 shrink-0" />
              <span>Fattura elettronica letta direttamente dal file: dati esatti, nessuna stima.</span>
            </p>
          )}
          {avvisi.length > 0 && (
            <div className={`flex flex-col gap-1.5 ${avvisoWarn}`}>
              {avvisi.map((a, i) => (
                <p key={i} className="flex items-start gap-2">
                  <IconAlert width={15} height={15} className="mt-0.5 shrink-0" />
                  <span>{a}</span>
                </p>
              ))}
            </div>
          )}

          <div className={`${ui.card} !rounded-[14px] grid grid-cols-1 gap-3 p-4 sm:grid-cols-3 sm:p-5`}>
            <MetaField label="N. documento">
              <input
                value={meta.numero}
                onChange={(e) => setMeta((m) => ({ ...m, numero: e.target.value }))}
                className={inputCls}
                placeholder="—"
              />
            </MetaField>
            <MetaField label="Fornitore">
              <input
                value={meta.fornitore}
                onChange={(e) => setMeta((m) => ({ ...m, fornitore: e.target.value }))}
                className={inputCls}
              />
            </MetaField>
            <MetaField label="Data">
              <input
                type="date"
                value={meta.data}
                onChange={(e) => setMeta((m) => ({ ...m, data: e.target.value }))}
                className={inputCls}
              />
            </MetaField>
          </div>

          <datalist id="scan-cats">
            {categorie.map((c) => (
              <option key={c} value={c} />
            ))}
          </datalist>

          {inSospeso.length > 0 && (
            <div className={`flex flex-wrap items-center gap-3 ${avvisoWarn}`}>
              <IconAlert width={16} height={16} className="shrink-0" />
              <span className="min-w-0 flex-1">
                <b>{inSospeso.length}</b> {inSospeso.length === 1 ? "riga da confermare" : "righe da confermare"}: controlla
                l&apos;articolo proposto (in giallo) prima di caricare.
              </span>
              <button
                onClick={() =>
                  setRighe((rs) =>
                    rs!.map((r) => (daDecidere(r) ? (r.productId ? { ...r, certo: true } : { ...r, nuovoConfermato: true }) : r)),
                  )
                }
                className={`${ui.btnPrimario} ${ui.btnPiccolo}`}
              >
                Accetta tutte le proposte
              </button>
            </div>
          )}

          <div className="flex flex-col gap-3">
            {righe.map((r, i) => {
              const prod = r.productId ? byId.get(r.productId) : undefined;
              const q = numOr(r.quantita, 0);
              const fatt = Math.max(0.001, numOr(r.fattore, 1));
              const pezzi = Math.round(q * fatt * 1000) / 1000;
              const sospesa = daDecidere(r);
              const subs = sottocategorie[r.categoria] ?? [];
              return (
                <div
                  key={i}
                  className={`overflow-hidden rounded-[14px] bg-white shadow-card ${
                    sospesa ? "ring-2 ring-warn-dot" : r.dubbia ? "ring-1 ring-warn-dot/60" : ""
                  }`}
                >
                  <div
                    className={`flex min-h-12 items-center justify-between gap-2 border-b border-line2 px-4 py-1.5 ${
                      sospesa || r.dubbia ? "bg-warnbg" : "bg-[#fbfbfd]"
                    }`}
                  >
                    <span className="flex min-w-0 items-center gap-2 truncate text-[13px] text-ink">
                      <span className="shrink-0 font-semibold tabular-nums">
                        Riga {i + 1}
                      </span>
                      {r.testoOriginale && r.testoOriginale !== r.prodotto ? (
                        <span className="min-w-0 truncate text-muted" title="Come è scritto sul documento">
                          “{r.testoOriginale}”{r.codice ? ` · cod. ${r.codice}` : ""}
                        </span>
                      ) : r.codice ? (
                        <span className="min-w-0 truncate text-muted">cod. {r.codice}</span>
                      ) : null}
                    </span>
                    <button
                      onClick={() => removeRiga(i)}
                      className="flex min-h-9 shrink-0 items-center gap-1 rounded-full px-2.5 text-[13px] font-medium text-danger transition hover:bg-danger/8"
                    >
                      <IconTrash width={14} height={14} /> Rimuovi
                    </button>
                  </div>

                  <div className="p-4">
                  {r.dubbia && r.nota && (
                    <p className="mb-2.5 flex items-start gap-2 rounded-xl bg-warnbg px-3 py-2 text-[13px] text-warn">
                      <IconAlert width={14} height={14} className="mt-0.5 shrink-0" />
                      {r.nota}
                    </p>
                  )}
                  {!r.dubbia && r.nota && (
                    <p className="mb-2.5 text-[13px] text-muted">{r.nota}</p>
                  )}

                  <div className="flex flex-col gap-2.5">
                    <input
                      value={r.prodotto}
                      onChange={(e) => setRiga(i, { prodotto: e.target.value })}
                      placeholder="Prodotto"
                      className={inputCls}
                    />

                    {/* Abbinamento al magazzino */}
                    <div
                      className={`rounded-xl px-3.5 py-3 ${sospesa ? "bg-warnbg" : prod && r.certo ? "bg-okbg" : "bg-fondo"}`}
                    >
                      {prod ? (
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-[13px]">
                            <Stato tono={r.certo ? "ok" : "warn"}>
                              {!r.certo
                                ? "Da confermare"
                                : r.fonte === "memoria"
                                  ? "Riconosciuto"
                                  : r.fonte === "ai"
                                    ? "Riconosciuto dall'AI"
                                    : "In magazzino"}
                            </Stato>
                          </span>
                          <span className="min-w-0 flex-1 truncate text-[15px] font-semibold text-ink">
                            {prod.prodotto}
                          </span>
                          <span className="text-[13px] tabular-nums text-slate">
                            {fmtNum(prod.quantita)} → {fmtQta(Math.round((prod.quantita + pezzi) * 1000) / 1000, prod.unita)}
                          </span>
                        </div>
                      ) : (
                        <span className={`text-[14px] font-semibold ${sospesa ? "text-warn" : "text-ink"}`}>
                          {sospesa ? "Nuovo articolo? Controlla i simili" : "Nuovo articolo"}
                        </span>
                      )}
                      {r.motivo && (r.fonte === "ai" || r.fonte === "nessuno" || r.fonte === "memoria" || r.fonte === "simile") && (
                        <p className="mt-1.5 text-[13px] text-slate">
                          {r.fonte === "ai" && r.confidenza > 0 ? `${Math.round(r.confidenza * 100)}% · ` : ""}
                          {r.motivo}
                        </p>
                      )}
                      <div className="mt-2 flex flex-wrap items-center gap-1.5">
                        {prod && !r.certo && (
                          <button
                            onClick={() => setRiga(i, { certo: true })}
                            className={`${tasto} bg-accent text-white hover:bg-accent-hover`}
                          >
                            <IconCheck width={13} height={13} /> Sì, è questo
                          </button>
                        )}
                        {r.candidati.slice(0, 4).map((c) => (
                          <button
                            key={c.id}
                            onClick={() =>
                              setRiga(i, {
                                productId: c.id,
                                certo: true,
                                candidati: [
                                  ...(r.productId && prod ? [{ id: prod.id, prodotto: prod.prodotto, quantita: prod.quantita }] : []),
                                  ...r.candidati.filter((x) => x.id !== c.id),
                                ],
                              })
                            }
                            className={`${tasto} max-w-full bg-white text-ink shadow-[0_0_0_1px_#e8e8ed] hover:bg-accent-soft`}
                            title={`Usa: ${c.prodotto}`}
                          >
                            <span className="truncate">{c.prodotto}</span>
                          </button>
                        ))}
                        <button
                          onClick={() => setPickerFor(i)}
                          className={`${tasto} bg-velo text-accent hover:bg-velo2`}
                        >
                          {prod ? "Cerca un altro" : "Cerca in magazzino"}
                        </button>
                        {(prod || sospesa) && (
                          <button
                            onClick={() =>
                              setRiga(i, {
                                productId: null,
                                certo: true,
                                nuovoConfermato: true,
                                candidati:
                                  prod && !r.candidati.some((c) => c.id === prod.id)
                                    ? [{ id: prod.id, prodotto: prod.prodotto, quantita: prod.quantita }, ...r.candidati]
                                    : r.candidati,
                              })
                            }
                            className={`${tasto} text-slate hover:bg-velo`}
                          >
                            Crea come nuovo
                          </button>
                        )}
                      </div>
                    </div>

                    {!prod && (
                      <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
                        <select
                          value={r.categoria}
                          onChange={(e) => setRiga(i, { categoria: e.target.value, tipologia: "" })}
                          className={inputCls}
                          aria-label="Categoria"
                        >
                          {!categorie.includes(r.categoria) && (
                            <option value={r.categoria}>{r.categoria || "Categoria…"}</option>
                          )}
                          {categorie.map((c) => (
                            <option key={c} value={c}>
                              {nomeCategoria(c)}
                            </option>
                          ))}
                        </select>
                        <input
                          value={r.tipologia}
                          onChange={(e) => setRiga(i, { tipologia: e.target.value })}
                          placeholder="Sottocategoria"
                          list={`scan-subs-${i}`}
                          className={inputCls}
                        />
                        <datalist id={`scan-subs-${i}`}>
                          {subs.map((s) => (
                            <option key={s} value={s} />
                          ))}
                        </datalist>
                        <input
                          value={r.fornitore}
                          onChange={(e) => setRiga(i, { fornitore: e.target.value })}
                          placeholder="Fornitore"
                          className={`${inputCls} col-span-2 sm:col-span-1`}
                        />
                      </div>
                    )}

                    <div className="grid grid-cols-3 gap-2.5 sm:grid-cols-5">
                      <LabeledMini label="Quantità">
                        <input
                          inputMode="decimal"
                          value={r.quantita}
                          onChange={(e) => setRiga(i, { quantita: e.target.value })}
                          className={inputCls}
                        />
                      </LabeledMini>
                      <LabeledMini label="Unità">
                        <input
                          value={r.um}
                          onChange={(e) => setRiga(i, { um: e.target.value })}
                          className={inputCls}
                          placeholder="PZ"
                        />
                      </LabeledMini>
                      <LabeledMini label="Pezzi per unità">
                        <input
                          inputMode="decimal"
                          value={r.fattore}
                          onChange={(e) => setRiga(i, { fattore: e.target.value })}
                          className={`${inputCls} ${fatt !== 1 ? "!bg-accent-soft font-semibold text-accent" : ""}`}
                          title="Quanti pezzi del magazzino ci sono in 1 unità del documento (es. cartone da 6 → 6)"
                        />
                      </LabeledMini>
                      <LabeledMini label="Prezzo netto €">
                        <input
                          inputMode="decimal"
                          value={r.prezzoUnit}
                          onChange={(e) => setRiga(i, { prezzoUnit: e.target.value, dubbia: false })}
                          className={inputCls}
                          placeholder="0,00"
                        />
                      </LabeledMini>
                      <LabeledMini label="IVA %">
                        <input
                          inputMode="numeric"
                          value={r.ivaRate}
                          onChange={(e) => setRiga(i, { ivaRate: e.target.value })}
                          className={inputCls}
                        />
                      </LabeledMini>
                    </div>
                    {(fatt !== 1 || (r.pezziPerConfezione && r.pezziPerConfezione !== fatt)) && (
                      <p className="rounded-xl bg-fondo px-3 py-2 text-[13px] tabular-nums text-muted">
                        {fatt !== 1 ? (
                          <>
                            Carico <b className="text-ink">{fmtNum(pezzi)} pezzi</b> ({fmtNum(q)} {r.um || "unità"} × {fmtNum(fatt)})
                            {numOr(r.prezzoUnit, 0) > 0 ? ` · costo per pezzo ${(numOr(r.prezzoUnit, 0) / fatt).toFixed(2).replace(".", ",")} €` : ""}
                          </>
                        ) : (
                          <>
                            Il documento indica {r.pezziPerConfezione} pezzi per {r.um || "confezione"}.{" "}
                            <button
                              onClick={() => setRiga(i, { fattore: String(r.pezziPerConfezione) })}
                              className="font-semibold text-accent hover:underline"
                            >
                              Carica a pezzi ({fmtNum(q * (r.pezziPerConfezione ?? 1))})
                            </button>
                          </>
                        )}
                      </p>
                    )}
                  </div>
                  </div>
                </div>
              );
            })}
            <button
              onClick={() => setRighe((rs) => [...rs!, { ...empty(), categoria: categorie[0] ?? "" }])}
              className={`${ui.btnSecondario} self-start`}
            >
              <IconPlus width={16} height={16} /> Aggiungi riga
            </button>
          </div>

          {error && (
            <p className={avvisoErrore}>
              <IconAlert width={15} height={15} className="mt-0.5 shrink-0" />
              <span>{error}</span>
            </p>
          )}

          <div className={`${ui.card} !rounded-[14px] flex flex-wrap items-center justify-between gap-x-6 gap-y-4 p-4 sm:p-5`}>
            <div>
              <p className="text-[22px] font-semibold leading-tight tracking-[-0.01em] tabular-nums">{fmtEur(totale)}</p>
              <p className="mt-0.5 text-[14px] tabular-nums text-muted">
                Totale indicativo IVA inclusa · {nAgg} in magazzino, {nNuovi} {nNuovi === 1 ? "nuovo" : "nuovi"}
              </p>
            </div>
            <div className="flex flex-wrap gap-2.5 max-sm:w-full">
              <button type="button" onClick={reset} disabled={saving} className={`${ui.btnSecondario} max-sm:flex-1`}>
                Ricomincia
              </button>
              <button type="button" onClick={confirm} disabled={saving} className={`${ui.btnPrimario} max-sm:flex-1`}>
                {saving && <IconSpinner width={18} height={18} />}
                {inSospeso.length > 0
                  ? `Prima conferma ${inSospeso.length} ${inSospeso.length === 1 ? "riga" : "righe"}`
                  : `Conferma e carica ${valide.length} ${valide.length === 1 ? "riga" : "righe"}`}
              </button>
            </div>
          </div>
        </div>
      )}

      {pickerFor !== null && righe?.[pickerFor] && (
        <ProductPicker
          products={products}
          termine={righe[pickerFor].prodotto}
          onPick={(p) => {
            setRiga(pickerFor, { productId: p.id, certo: true, fonte: "manuale" });
            setPickerFor(null);
          }}
          onClose={() => setPickerFor(null)}
        />
      )}

      {toast && (
        <div className="fixed bottom-[calc(var(--barra)+16px)] left-1/2 w-max max-w-[calc(100vw-32px)] z-50 flex -translate-x-1/2 items-center gap-2 rounded-full bg-ink px-5 py-3 text-[14px] font-medium text-white shadow-xl lg:bottom-8" role="status">
          <IconCheck width={16} height={16} className="text-white" />
          {toast}
        </div>
      )}
    </div>
  );
}

function MetaField({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="flex flex-col gap-1.5">
      <span className={ui.etichetta}>{label}</span>
      {children}
    </label>
  );
}

function LabeledMini({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="flex flex-col gap-1">
      <span className="truncate text-[12px] text-muted" title={label}>{label}</span>
      {children}
    </label>
  );
}
