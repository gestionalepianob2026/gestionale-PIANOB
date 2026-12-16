import Form from "next/form";
import Link from "next/link";
import { prisma } from "@/lib/prisma";
import { getSession } from "@/lib/auth";
import { fmtConta, fmtEur, fmtQta, valoreRiga, isLow } from "@/lib/format";
import { IconScan, IconClipboard, IconSearch } from "@/components/icons";
import { Kpi, PageHeader, Stato, statoArticolo, ui } from "@/components/ui";

export const dynamic = "force-dynamic";

function giorniFa(n: number) {
  return new Date(Date.now() - n * 86400000);
}

function greeting(d: Date) {
  // il server gira in UTC: l'ora va letta nel fuso di Roma
  const h = Number(
    new Intl.DateTimeFormat("it-IT", { timeZone: "Europe/Rome", hour: "numeric", hourCycle: "h23" }).format(d),
  );
  if (h < 12) return "Buongiorno";
  if (h < 18) return "Buon pomeriggio";
  return "Buonasera";
}

export default async function DashboardPage() {
  const d90 = giorniFa(90);
  const [user, products, lastBolla, usati90] = await Promise.all([
    getSession(),
    prisma.product.findMany({
      select: {
        id: true,
        prodotto: true,
        categoria: true,
        prezzoUnit: true,
        ivaRate: true,
        quantita: true,
        sogliaMin: true,
        unita: true,
        fornitore: true,
      },
    }),
    prisma.bolla.findFirst({ orderBy: { createdAt: "desc" } }),
    // consumo per articolo: mette in cima a "Da riordinare" ciò che si usa davvero
    prisma.movimento.groupBy({
      by: ["productId"],
      where: { tipo: "SCARICO", createdAt: { gte: d90 } },
      _sum: { quantita: true },
    }),
  ]);

  const uso = new Map(usati90.map((u) => [u.productId, u._sum.quantita ?? 0]));

  const now = new Date();
  let vTot = 0;
  const low: typeof products = [];
  for (const p of products) {
    vTot += valoreRiga(p.prezzoUnit, p.ivaRate, p.quantita);
    if (isLow(p)) low.push(p);
  }

  const priorita = (p: (typeof products)[number]) => {
    if ((uso.get(p.id) ?? 0) > 0) return 0;
    return p.quantita > 0 ? 1 : 2;
  };
  const lowSorted = [...low].sort(
    (a, b) =>
      priorita(a) - priorita(b) ||
      (uso.get(b.id) ?? 0) - (uso.get(a.id) ?? 0) ||
      a.quantita - b.quantita,
  );
  const mostrati = lowSorted.slice(0, 5);

  const dateStr = now.toLocaleDateString("it-IT", {
    timeZone: "Europe/Rome",
    weekday: "long",
    day: "numeric",
    month: "long",
  });

  const griglia = "grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4 px-5 sm:grid-cols-[minmax(0,1fr)_180px_90px_120px] sm:px-6";

  return (
    <div className="flex flex-col gap-6 lg:gap-8 lg:pt-3">
      <div className="flex flex-col gap-5">
        <PageHeader compatto occhiello={dateStr} titolo={`${greeting(now)}, ${user?.name ?? "crew"}`} />
        <Form action="/inventario" className="relative">
          <label htmlFor="cerca" className="sr-only">
            Cerca un prodotto
          </label>
          <IconSearch width={18} height={18} className="pointer-events-none absolute left-[18px] top-1/2 -translate-y-1/2 text-muted2" />
          <input
            id="cerca"
            name="q"
            type="search"
            enterKeyHint="search"
            placeholder="Cerca un prodotto in magazzino"
            autoComplete="off"
            className="min-h-[52px] w-full rounded-[14px] bg-white pl-12 pr-5 text-[17px] shadow-card outline-none placeholder:text-muted2 focus:ring-2 focus:ring-accent/60"
          />
        </Form>
      </div>

      <section aria-label="Riepilogo" className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-3">
        <div className="col-span-2 grid lg:col-span-1">
          <Kpi label="Valore magazzino" value={fmtEur(vTot)} hint={`${fmtConta(products.length)} articoli · IVA inclusa`} />
        </div>
        <Kpi
          label="Sotto scorta"
          value={fmtConta(low.length)}
          attenzione={low.length > 0}
          hint={low.length > 0 ? "da riordinare" : "tutto a posto"}
          href="/inventario?low=1"
        />
        <Kpi
          label="Ultima bolla"
          value={
            lastBolla
              ? (lastBolla.data ?? lastBolla.createdAt).toLocaleDateString("it-IT", {
                  timeZone: "Europe/Rome",
                  day: "2-digit",
                  month: "2-digit",
                })
              : "—"
          }
          hint={lastBolla ? (lastBolla.fornitore ?? "senza fornitore") : "nessuna ancora"}
        />
      </section>

      <section aria-label="Azioni rapide" className="grid gap-3 sm:grid-cols-2 sm:gap-4">
        <Link
          href="/scansiona"
          className="flex items-center gap-[18px] rounded-[18px] bg-accent p-5 text-white shadow-[0_6px_20px_rgba(0,113,227,.25)] transition hover:-translate-y-px sm:p-6"
        >
          <span className="grid size-[52px] shrink-0 place-items-center rounded-[14px] bg-white/18">
            <IconScan width={24} height={24} />
          </span>
          <span className="flex min-w-0 flex-1 flex-col gap-1">
            <span className="text-[19px] font-semibold leading-tight">Scansiona bolla</span>
            <span className="text-[15px] text-white/85">Foto, PDF o Excel</span>
          </span>
          <span aria-hidden className="text-[22px] text-white/80">›</span>
        </Link>
        <Link href="/giacenza" className={`${ui.card} flex items-center gap-[18px] p-5 transition hover:-translate-y-px sm:p-6`}>
          <span className="grid size-[52px] shrink-0 place-items-center rounded-[14px] bg-accent-soft text-accent">
            <IconClipboard width={24} height={24} />
          </span>
          <span className="flex min-w-0 flex-1 flex-col gap-1">
            <span className="text-[19px] font-semibold leading-tight">Consumi</span>
            <span className="text-[15px] text-muted">Scarica i prodotti usati</span>
          </span>
          <span aria-hidden className="text-[22px] text-[#c7c7cc]">›</span>
        </Link>
      </section>

      <section className={ui.card} aria-labelledby="rio">
        <div className="flex flex-wrap items-center justify-between gap-x-3 px-5 pb-2.5 pt-4 sm:px-6">
          <h2 id="rio" className="text-[22px] font-semibold tracking-[-0.01em]">
            Da riordinare
          </h2>
          <Link href="/statistiche#ordini" className="flex min-h-11 items-center text-[15px] text-accent hover:underline">
            Ordini consigliati ›
          </Link>
        </div>
        {mostrati.length === 0 ? (
          <p className="border-t border-line2 py-10 text-center text-[15px] text-muted">Tutto sotto controllo.</p>
        ) : (
          <>
            <div className={`${griglia} min-h-9 border-y border-line2 text-[13px] text-muted`}>
              <span>Prodotto</span>
              <span className="hidden sm:block">Fornitore</span>
              <span className="text-right">Giacenza</span>
              <span className="hidden sm:block">Stato</span>
            </div>
            {mostrati.map((p) => {
              const st = statoArticolo(p);
              return (
                <Link
                  key={p.id}
                  href={`/inventario?q=${encodeURIComponent(p.prodotto)}`}
                  className={`${griglia} min-h-14 border-b border-line2 py-2 text-[15px] transition last:border-0 hover:bg-[#f5f9ff]`}
                >
                  <span className="min-w-0">
                    <span className="block truncate font-medium">{p.prodotto}</span>
                    <span className="block truncate text-[13px] text-muted sm:hidden">{p.fornitore ?? "—"}</span>
                  </span>
                  <span className="hidden truncate text-muted sm:block">{p.fornitore ?? "—"}</span>
                  <span className="text-right tabular-nums">
                    {fmtQta(p.quantita, p.unita)}
                    <span className="mt-0.5 block text-[13px] sm:hidden">
                      <Stato tono={st.tono}>{st.testo}</Stato>
                    </span>
                  </span>
                  <span className="hidden text-[14px] sm:block">
                    <Stato tono={st.tono}>{st.testo}</Stato>
                  </span>
                </Link>
              );
            })}
            {low.length > mostrati.length && (
              <Link
                href="/inventario?low=1"
                className="flex min-h-[52px] items-center justify-center border-t border-line2 text-[15px] text-accent hover:underline"
              >
                Vedi tutti i {fmtConta(low.length)} articoli
              </Link>
            )}
          </>
        )}
      </section>
    </div>
  );
}
