import Link from "next/link";
import { prisma } from "@/lib/prisma";
import { fmtConta, fmtEur, fmtNum, nomeCategoria } from "@/lib/format";
import { caricaFornitori } from "@/lib/fornitori";
import AssistenteStatistiche from "@/components/AssistenteStatistiche";
import {
  PERIODI,
  calcolaStatistiche,
  type PeriodoKey,
  type RigaOrdine,
} from "@/lib/statistiche";
import { IconAlert, IconMessaggio, IconTrend } from "@/components/icons";
import { ScaricaLink } from "@/components/ScaricaLink";
import { Card, PageHeader, ui } from "@/components/ui";

export const dynamic = "force-dynamic";

// etichette corte per il selettore del periodo
const PERIODO_BREVE: Record<PeriodoKey, string> = { "7": "7 G", "30": "30 G", "90": "3 M", "365": "12 M", tutto: "Tutto" };
const GIORNI_ABBR = ["lun", "mar", "mer", "gio", "ven", "sab", "dom"];
const fmtData = new Intl.DateTimeFormat("it-IT", {
  timeZone: "Europe/Rome",
  day: "numeric",
  month: "short",
});

function inizioStorico(giorni: number | null): Date | null {
  return giorni === null ? null : new Date(Date.now() - Math.max(giorni * 2, 120) * 86_400_000);
}

export default async function StatistichePage({
  searchParams,
}: {
  searchParams: Promise<{ p?: string }>;
}) {
  const { p } = await searchParams;
  const periodo: PeriodoKey = PERIODI.some((x) => x.key === p) ? (p as PeriodoKey) : "30";
  const cfg = PERIODI.find((x) => x.key === periodo)!;

  // I movimenti servono per il periodo, quello precedente (confronto) e 120 giorni
  // di storico (riordino e scorte ferme).
  const storico = inizioStorico(cfg.giorni);

  const [products, movimenti, bolle, fornitori] = await Promise.all([
    prisma.product.findMany({
      select: {
        id: true,
        prodotto: true,
        categoria: true,
        fornitore: true,
        prezzoUnit: true,
        ivaRate: true,
        quantita: true,
        sogliaMin: true,
        createdAt: true,
      },
    }),
    prisma.movimento.findMany({
      where: storico ? { createdAt: { gte: storico } } : undefined,
      select: { productId: true, tipo: true, quantita: true, qtaPrima: true, qtaDopo: true, createdAt: true },
    }),
    prisma.bolla.findMany({
      select: { numero: true, fornitore: true, data: true, totale: true, createdAt: true },
      orderBy: { createdAt: "desc" },
      take: 5000,
    }),
    caricaFornitori(prisma),
  ]);

  const s = calcolaStatistiche({ products, movimenti, bolle, fornitori, periodo });
  const k = s.kpi;
  const maxSerie = Math.max(1, ...s.serie.map((x) => Math.max(x.consumo, x.acquisti)));
  const maxDow = Math.max(1, ...s.giorniSettimana);
  const mediaConsumo = s.serie.length ? s.serie.reduce((n, x) => n + x.consumo, 0) / s.serie.length : 0;
  const maxTop = Math.max(1, ...s.topConsumo.map((x) => x.pezzi));
  const nOrdini = s.daOrdinare.reduce((n, g) => n + g.righe.length, 0);
  const costoOrdini = s.daOrdinare.reduce((n, g) => n + g.costo, 0);
  const giornoTop = s.giorniSettimana.indexOf(maxDow);
  const senzaFornitore = s.acquistiFornitore.find((f) => f.name === "Senza fornitore");
  const principale = s.acquistiFornitore.find((f) => f.name !== "Senza fornitore");
  const quota = (v: number) => (k.acquisti > 0 ? Math.round((v / k.acquisti) * 100) : 0);
  const periodoTesto = cfg.giorni === null ? "Tutto lo storico" : `Ultimi ${s.periodo.giorni} giorni`;
  // con tanti giorni le etichette si sovrappongono: se ne mostra una ogni N
  const passo = Math.max(1, Math.ceil(s.serie.length / 15));
  const piccoAcquisti = Math.max(...s.serie.map((x) => x.acquisti), 0);

  return (
    <div className="flex flex-col gap-7">
      <PageHeader
        titolo="Controllo gestione"
        sottotitolo="Come sta andando il locale · valori a costo, IVA esclusa salvo dove indicato"
        azioni={
          <>
            <nav className={ui.segmenti} aria-label="Periodo">
              {PERIODI.map((x) => (
                <Link
                  key={x.key}
                  href={`/statistiche?p=${x.key}`}
                  title={x.label}
                  aria-label={x.label}
                  aria-current={x.key === periodo ? "true" : undefined}
                  className={x.key === periodo ? ui.segmentoAttivo : ui.segmento}
                >
                  {PERIODO_BREVE[x.key]}
                </Link>
              ))}
            </nav>
            <ScaricaLink
              key={periodo}
              href={`/api/statistiche/export?p=${periodo}`}
              icona
              compatto
              className={ui.btnSecondario}
              title="Un file CSV con tutte le statistiche del periodo scelto: articoli, categorie, fornitori, andamento, riordino, bolle, movimenti, bot Telegram…"
            >
              Esporta CSV
            </ScaricaLink>
          </>
        }
      />

      <AssistenteStatistiche />

      {/* In evidenza */}
      <section aria-labelledby="ev" className="flex flex-col gap-3">
        <h2 id="ev" className="text-[22px] font-semibold tracking-[-0.01em]">
          In evidenza
        </h2>
        <div className="grid gap-4 md:grid-cols-3">
          <Evidenza
            icona={<IconTrend width={16} height={16} strokeWidth={2} />}
            colore="text-accent"
            tema="Acquisti"
            frase={fraseAcquisti(k.acquisti, k.acquistiPrec)}
            valore={fmtEur(k.acquisti)}
            nota={`${variazione(k.acquisti, k.acquistiPrec) ?? `${k.nBolle} ${k.nBolle === 1 ? "bolla" : "bolle"}`} · IVA incl.`}
          />
          {senzaFornitore && senzaFornitore.spesa > 0 ? (
            <Evidenza
              icona={<IconAlert width={16} height={16} strokeWidth={2} />}
              colore="text-warn"
              tema="Fornitori"
              frase={`Il ${quota(senzaFornitore.spesa)}% degli acquisti non ha un fornitore.`}
              valore={fmtEur(senzaFornitore.spesa)}
              nota={`in ${senzaFornitore.count} ${senzaFornitore.count === 1 ? "bolla" : "bolle"}`}
            />
          ) : (
            <Evidenza
              icona={<IconAlert width={16} height={16} strokeWidth={2} />}
              colore="text-accent"
              tema="Fornitori"
              frase={
                principale
                  ? `${principale.name} pesa il ${quota(principale.spesa)}% degli acquisti.`
                  : "Nessuna bolla registrata nel periodo."
              }
              valore={fmtEur(principale?.spesa ?? 0)}
              nota={principale ? `in ${principale.count} ${principale.count === 1 ? "bolla" : "bolle"}` : undefined}
            />
          )}
          <Evidenza
            icona={<IconMessaggio width={16} height={16} strokeWidth={2} />}
            colore={k.consumoPezzi > 0 ? "text-ok" : "text-muted"}
            tema="Consumi"
            frase={
              k.consumoPezzi > 0
                ? `${fmtConta(Math.round(k.consumoPezzi))} pezzi usciti dal magazzino nel periodo.`
                : "Nessun consumo registrato nel periodo."
            }
            valore={fmtEur(k.consumoValore)}
            nota={
              variazione(k.consumoValore, k.consumoValorePrec) ??
              (k.coperturaGiorni === null ? "copertura non calcolabile" : undefined)
            }
          />
        </div>
      </section>

      {/* Andamento */}
      <section className={`${ui.card} flex flex-col gap-5 p-5 sm:p-6`} aria-label="Andamento di acquisti e consumi">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div className="flex flex-col gap-1">
            <h2 className={`font-normal ${ui.cap}`}>Acquisti e consumi</h2>
            <p className="text-[28px] font-semibold leading-tight tracking-[-0.02em] tabular-nums">{fmtEur(k.acquisti)}</p>
            <p className="text-[14px] text-muted">
              {periodoTesto}
              {mediaConsumo > 0 && ` · consumo medio ${fmtEur(mediaConsumo)} per colonna`}
            </p>
          </div>
          <div className="flex gap-4 text-[13px] text-muted">
            <span className="flex items-center gap-1.5">
              <i className="size-2 rounded-full bg-accent" /> Acquisti
            </span>
            <span className="flex items-center gap-1.5">
              <i className="size-2 rounded-full bg-warn-dot" /> Consumi
            </span>
          </div>
        </div>
        {s.serie.length === 0 ? (
          <Empty text="Nessun movimento o bolla nel periodo." />
        ) : (
          <div className="flex gap-2">
            <div aria-hidden className="flex h-[200px] w-11 shrink-0 flex-col justify-between text-right text-[11px] tabular-nums text-muted">
              {[1, 0.75, 0.5, 0.25, 0].map((f) => (
                <span key={f} className="-translate-y-1/2 first:translate-y-0 last:translate-y-0">
                  {fmtCompatto(maxSerie * f)}
                </span>
              ))}
            </div>
            <div className="min-w-0 flex-1 overflow-x-auto overflow-y-hidden">
              <div className="flex h-[200px] min-w-max items-end gap-1.5 border-b border-line bg-[linear-gradient(to_bottom,#f0f0f3_1px,transparent_1px)] bg-[length:100%_25%] sm:min-w-0 lg:gap-2">
                {s.serie.map((x) => (
                  <div
                    key={x.label}
                    className="flex h-full min-w-[18px] flex-1 items-end justify-center gap-0.5 hover:bg-black/3"
                    title={`${x.label} · acquisti ${fmtEur(x.acquisti)} · consumi ${fmtEur(x.consumo)}`}
                  >
                    {x.acquisti > 0 && (
                      <div
                        className={`w-full max-w-[22px] rounded-md ${x.acquisti === piccoAcquisti ? "bg-accent" : "bg-[#7fb3ef]"}`}
                        style={{ height: `${Math.max(1.5, (x.acquisti / maxSerie) * 100)}%` }}
                      />
                    )}
                    {x.consumo > 0 && (
                      <div
                        className="w-full max-w-[22px] rounded-md bg-warn-dot"
                        style={{ height: `${Math.max(1.5, (x.consumo / maxSerie) * 100)}%` }}
                      />
                    )}
                  </div>
                ))}
              </div>
              <div className="flex min-w-max gap-1.5 pt-2 sm:min-w-0 lg:gap-2">
                {s.serie.map((x, i) => (
                  <span key={x.label} className="relative h-4 min-w-[18px] flex-1">
                    {i % passo === 0 && (
                      <span className="absolute left-1/2 -translate-x-1/2 whitespace-nowrap text-[11px] text-muted">{x.label}</span>
                    )}
                  </span>
                ))}
              </div>
            </div>
          </div>
        )}
      </section>

        <section className="flex flex-col gap-2.5">
          <h2 className={`px-5 font-normal ${ui.cap}`}>Riepilogo</h2>
          <div className={ui.card}>
            <Voce label="Valore magazzino" valore={fmtEur(k.valoreMagazzino)} nota={`${fmtEur(k.valoreMagazzinoLordo)} IVA incl.`} />
            <Voce label="Consumo" valore={fmtEur(k.consumoValore)} nota={variazione(k.consumoValore, k.consumoValorePrec)} />
            <Voce
              label="Copertura"
              valore={k.coperturaGiorni === null ? "— giorni" : `${fmtConta(Math.round(k.coperturaGiorni))} giorni`}
              nota={k.coperturaGiorni === null ? undefined : "al ritmo di consumo attuale"}
            />
            <Voce
              label="Ammanchi"
              valore={fmtEur(k.ammancoValore)}
              nota={k.ammancoPezzi > 0 ? `${fmtConta(Math.round(k.ammancoPezzi))} pezzi in meno al conteggio` : undefined}
              male={k.ammancoValore > 0}
            />
            <Voce label="Capitale fermo da 90+ giorni" valore={fmtEur(s.scorteFermeTotale)} />
          </div>
        </section>

      {/* DA FARE: ordini per fornitore */}
      <div id="ordini" className="scroll-mt-[calc(var(--testata)+16px)]">
      <Section
        title="Da ordinare"
        right={
          nOrdini > 0 ? (
            <span className="text-[15px] tabular-nums text-muted">
              {nOrdini} {nOrdini === 1 ? "articolo" : "articoli"} · stima{" "}
              <span className="font-semibold text-ink">{fmtEur(costoOrdini)}</span> (IVA escl.)
            </span>
          ) : undefined
        }
        sub="Solo articoli che si vendono davvero (consumo negli ultimi 60 giorni) e sono sotto soglia o finiranno entro 10 giorni. Quantità suggerita: porta a soglia e copre ~14 giorni."
      >
        {s.daOrdinare.length === 0 ? (
          <Empty
            text={
              s.hasMovimenti
                ? "Niente da ordinare: le scorte dei prodotti venduti sono a posto."
                : "Registra i consumi (sezione Consumi) per avere i suggerimenti di riordino."
            }
          />
        ) : (
          <div className="mt-2 grid grid-cols-1 gap-4 lg:grid-cols-2">
            {s.daOrdinare.slice(0, 8).map((g) => (
              <div key={g.fornitore} className="overflow-hidden rounded-[14px] border border-line">
                <div className="flex items-center justify-between gap-2 border-b border-line2 bg-[#fbfbfd] px-4 py-3">
                  <p className="truncate text-[15px] font-semibold">{g.fornitore}</p>
                  <span className="shrink-0 text-[15px] font-semibold tabular-nums">
                    {fmtEur(g.costo)}
                  </span>
                </div>
                <ul className="divide-y divide-line2">
                  {g.righe.slice(0, 8).map((r) => (
                    <RigaOrdineItem key={r.id} r={r} />
                  ))}
                </ul>
                {g.righe.length > 8 && (
                  <p className="px-3.5 py-2 text-[13px] text-muted">
                    + altri {g.righe.length - 8} articoli
                  </p>
                )}
              </div>
            ))}
          </div>
        )}
        {s.sottoSogliaInattivi > 0 && (
          <p className="mt-4 rounded-xl bg-fondo px-4 py-3 text-[14px] leading-normal text-slate">
            Altri <b>{s.sottoSogliaInattivi}</b>{" "}
            articoli sono sotto soglia ma non hanno consumi
            recenti: probabilmente la soglia minima è da rivedere (non vengono proposti per
            l&apos;ordine).
          </p>
        )}
      </Section>
      </div>

      {s.inEsaurimento.length > 0 && (
        <Section
          title="Stanno per finire (meno di 7 giorni)"
          sub="Giorni di scorta rimasti al ritmo di consumo degli ultimi 60 giorni."
        >
          <ul className="mt-4 grid grid-cols-1 gap-x-6 sm:grid-cols-2">
            {s.inEsaurimento.map((r) => (
              <li key={r.id} className="flex items-center justify-between gap-3 border-b border-line2 py-2.5">
                <div className="min-w-0">
                  <p className="truncate text-[15px] font-medium">{r.nome}</p>
                  <p className="text-[13px] text-muted">
                    {fmtNum(r.giacenza)} in giacenza · {r.perGiorno.toFixed(1).replace(".", ",")} al giorno
                  </p>
                </div>
                <span
                  className={`shrink-0 text-[14px] font-medium tabular-nums ${(r.giorniCopertura ?? 0) < 3 ? "text-danger" : "text-warn"}`}
                >
                  {fmtGiorni(r.giorniCopertura)}
                </span>
              </li>
            ))}
          </ul>
        </Section>
      )}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        {/* Top consumi */}
        <Section title="Prodotti più consumati" sub="Per pezzi, con variazione rispetto al periodo precedente.">
          {s.topConsumo.length === 0 ? (
            <Empty text="Nessun consumo registrato nel periodo." />
          ) : (
            <ul className="mt-4 flex flex-col gap-3">
              {s.topConsumo.map((r, i) => (
                <li key={r.id}>
                  <div className="flex items-baseline justify-between gap-3">
                    <p className="min-w-0 truncate text-[15px] font-medium">
                      <span className="mr-2 tabular-nums text-muted">{i + 1}</span>
                      {r.nome}
                    </p>
                    <p className="shrink-0 text-[15px] font-semibold tabular-nums">
                      {fmtNum(Math.round(r.pezzi))} pz
                      {r.variazione !== null && (
                        <span className={`ml-2 text-[13px] font-medium ${r.variazione >= 0 ? "text-ok" : "text-danger"}`}>
                          {r.variazione >= 0 ? "▲" : "▼"} {Math.abs(Math.round(r.variazione))}%
                        </span>
                      )}
                    </p>
                  </div>
                  <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-line2">
                    <div className="h-full rounded-full bg-accent" style={{ width: `${(r.pezzi / maxTop) * 100}%` }} />
                  </div>
                  <p className="mt-0.5 text-[13px] text-muted">{nomeCategoria(r.categoria)} · {fmtEur(r.valore)} a costo</p>
                </li>
              ))}
            </ul>
          )}
        </Section>

        {/* Per categoria */}
        <Section title="Consumo per categoria" sub="Quota sul valore consumato.">
          {s.consumoCategoria.length === 0 ? (
            <Empty text="Nessun consumo registrato nel periodo." />
          ) : (
            <ul className="mt-4 flex flex-col gap-3">
              {s.consumoCategoria.map((c) => (
                <li key={c.name}>
                  <div className="flex items-baseline justify-between gap-3">
                    <p className="truncate text-[15px] font-medium">{nomeCategoria(c.name)}</p>
                    <p className="shrink-0 text-[15px] font-semibold tabular-nums">
                      {fmtEur(c.valore)} <span className="text-[13px] font-medium text-muted">· {Math.round(c.quota)}%</span>
                    </p>
                  </div>
                  <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-line2">
                    <div className="h-full rounded-full bg-accent" style={{ width: `${c.quota}%` }} />
                  </div>
                  <p className="mt-0.5 text-[13px] text-muted">{fmtNum(Math.round(c.pezzi))} pezzi</p>
                </li>
              ))}
            </ul>
          )}
        </Section>

        {/* Giorni della settimana */}
        <Section
          title="Quando si consuma di più"
          sub={maxDow > 1 ? `Giorno più forte: ${GIORNI_ABBR[giornoTop]}. Utile per programmare gli ordini e il personale.` : "Pezzi consumati per giorno della settimana."}
        >
          {k.consumoPezzi === 0 ? (
            <Empty text="Nessun consumo registrato nel periodo." />
          ) : (
            <div className="mt-5 flex h-[150px] items-end gap-2 border-b border-line">
              {s.giorniSettimana.map((v, i) => (
                <div key={i} className="flex flex-1 flex-col items-center justify-end gap-1.5">
                  <span className="text-[12px] font-medium tabular-nums text-muted">{v > 0 ? fmtNum(Math.round(v)) : ""}</span>
                  <div
                    className={`w-full max-w-[22px] mx-auto rounded-md ${i === giornoTop ? "bg-accent" : "bg-[#7fb3ef]"}`}
                    style={{ height: `${Math.max(v > 0 ? 4 : 0, (v / maxDow) * 100)}px`, maxHeight: 100 }}
                  />
                  <span className="text-[13px] text-muted">{GIORNI_ABBR[i]}</span>
                </div>
              ))}
            </div>
          )}
        </Section>

        {/* Acquisti per fornitore */}
        <Section title="Acquisti per fornitore" sub="Spesa IVA inclusa nelle bolle del periodo.">
          {s.acquistiFornitore.length === 0 ? (
            <Empty text={s.hasBolle ? "Nessuna bolla nel periodo." : "Carica le bolle per vedere la spesa per fornitore."} />
          ) : (
            <ul className="mt-4 divide-y divide-line2">
              {s.acquistiFornitore.map((f) => (
                <li key={f.name} className="flex items-center justify-between gap-3 py-2.5">
                  <div className="min-w-0">
                    <p className="truncate text-[15px] font-medium">{f.name}</p>
                    <p className="text-[13px] text-muted">
                      {f.count} {f.count === 1 ? "bolla" : "bolle"}
                      {f.ultima ? ` · ultima ${fmtData.format(f.ultima)}` : ""}
                    </p>
                  </div>
                  <span className="shrink-0 text-[15px] font-semibold tabular-nums">{fmtEur(f.spesa)}</span>
                </li>
              ))}
            </ul>
          )}
        </Section>
      </div>

      {/* Magazzino */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Section
          title="Dove sono i soldi in magazzino"
          sub={`Valore a costo per categoria. I 10 articoli più costosi da soli pesano il ${Math.round(s.concentrazioneTop10)}% del magazzino.`}
        >
          <ul className="mt-4 flex flex-col gap-3">
            {s.valoreCategoria.map((c) => (
              <li key={c.name}>
                <div className="flex items-baseline justify-between gap-3">
                  <p className="truncate text-[15px] font-medium">{nomeCategoria(c.name)}</p>
                  <p className="shrink-0 text-[15px] font-semibold tabular-nums">
                    {fmtEur(c.valore)} <span className="text-[13px] font-medium text-muted">· {Math.round(c.quota)}%</span>
                  </p>
                </div>
                <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-line2">
                  <div className="h-full rounded-full bg-accent" style={{ width: `${c.quota}%` }} />
                </div>
                <p className="mt-0.5 text-[13px] text-muted">{c.count} articoli</p>
              </li>
            ))}
          </ul>
        </Section>

        <Section
          title="Scorte ferme"
          sub="In giacenza ma senza scarichi da almeno 90 giorni: soldi immobilizzati da smaltire o non riordinare."
          right={s.scorteFerme.length > 0 ? <span className="text-[15px] font-semibold tabular-nums text-ink">{fmtEur(s.scorteFermeTotale)}</span> : undefined}
        >
          {s.scorteFerme.length === 0 ? (
            <Empty text={s.hasMovimenti ? "Nessuna scorta ferma rilevata." : "Servono alcuni consumi registrati per individuare le scorte ferme."} />
          ) : (
            <ul className="mt-4 divide-y divide-line2">
              {s.scorteFerme.map((r) => (
                <li key={r.id} className="flex items-center justify-between gap-3 py-2.5">
                  <div className="min-w-0">
                    <p className="truncate text-[15px] font-medium">{r.nome}</p>
                    <p className="text-[13px] text-muted">
                      {nomeCategoria(r.categoria)} · {r.giorni < 0 ? "mai scaricato" : `fermo da ${r.giorni} giorni`}
                    </p>
                  </div>
                  <span className="shrink-0 text-[15px] font-semibold tabular-nums">{fmtEur(r.valore)}</span>
                </li>
              ))}
            </ul>
          )}
        </Section>
      </div>

      {/* Controllo */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Section
          title="Ammanchi di inventario"
          sub="Differenze trovate quando la giacenza viene corretta in meno: merce sparita, rotta o non registrata."
        >
          {s.ammanchi.length === 0 ? (
            <Empty text="Nessun ammanco nel periodo." />
          ) : (
            <ul className="mt-4 divide-y divide-line2">
              {s.ammanchi.map((r) => (
                <li key={r.id} className="flex items-center justify-between gap-3 py-2.5">
                  <p className="min-w-0 truncate text-[15px] font-medium">{r.nome}</p>
                  <span className="shrink-0 text-[15px] tabular-nums">
                    <span className="text-muted">{fmtNum(Math.round(r.pezzi))} pz · </span>
                    <span className="font-semibold text-danger">{fmtEur(r.valore)}</span>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </Section>

        <Section title="Dati da completare" sub="Statistiche e riordini sono precisi solo se anagrafica e soglie sono a posto.">
          <ul className="mt-4 flex flex-col gap-2.5 text-[15px]">
            <Qualita n={s.qualita.senzaPrezzo} testo="articoli senza prezzo: il valore del magazzino è sottostimato" href="/inventario" />
            <Qualita n={s.qualita.senzaFornitore} testo="articoli senza fornitore: non finiscono negli ordini per fornitore" href="/inventario" />
            <Qualita n={s.qualita.sogliaDefault} testo="articoli con soglia minima di default (3): adattala ai consumi reali" href="/inventario" />
          </ul>
          {s.ultimeBolle.length > 0 && (
            <>
              <p className={`mt-6 ${ui.cap}`}>Ultime bolle</p>
              <ul className="mt-1 divide-y divide-line2">
                {s.ultimeBolle.map((b, i) => (
                  <li key={i} className="flex items-center justify-between gap-3 py-2 text-[14px]">
                    <span className="min-w-0 truncate">
                      {fmtData.format(b.data)} · {b.fornitore ?? "Senza fornitore"}
                      {b.numero ? ` · n. ${b.numero}` : ""}
                    </span>
                    <span className="shrink-0 font-semibold tabular-nums">{fmtEur(b.totale)}</span>
                  </li>
                ))}
              </ul>
            </>
          )}
        </Section>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------

function variazione(attuale: number, prec: number | null): string | undefined {
  if (prec === null || prec <= 0) return undefined;
  const pct = Math.round(((attuale - prec) / prec) * 100);
  return `${pct > 0 ? "+" : pct < 0 ? "−" : ""}${fmtConta(Math.abs(pct))}% sul periodo precedente`;
}

function fraseAcquisti(attuale: number, prec: number | null): string {
  if (attuale <= 0) return "Nessuna bolla registrata nel periodo.";
  if (prec === null || prec <= 0) return "Totale delle bolle registrate nel periodo.";
  const r = attuale / prec;
  if (r >= 2) return `Avete speso ${fmtNum(Math.round(r * 10) / 10)} volte il periodo precedente.`;
  if (r >= 1.05) return "Avete speso più del periodo precedente.";
  if (r > 0.95) return "Spesa in linea con il periodo precedente.";
  return "Avete speso meno del periodo precedente.";
}

function fmtCompatto(v: number): string {
  if (v >= 1000) return `${(v / 1000).toLocaleString("it-IT", { maximumFractionDigits: 1 })}k €`;
  return `${Math.round(v)} €`;
}

function fmtGiorni(g: number | null): string {
  if (g === null) return "—";
  if (g < 1) return "< 1 giorno";
  return `${Math.floor(g)} ${Math.floor(g) === 1 ? "giorno" : "giorni"}`;
}

function Evidenza({
  icona,
  colore,
  tema,
  frase,
  valore,
  nota,
}: {
  icona: React.ReactNode;
  colore: string;
  tema: string;
  frase: string;
  valore: string;
  nota?: string;
}) {
  return (
    <div className={`${ui.card} flex flex-col gap-2.5 p-5`}>
      <span className={`flex items-center gap-2 text-[14px] font-semibold ${colore}`}>
        {icona}
        {tema}
      </span>
      <p className="text-[17px] font-semibold leading-[1.4]">{frase}</p>
      <p className="mt-auto text-[26px] font-semibold leading-tight tracking-[-0.02em] tabular-nums">
        {valore}
        {nota && <span className="block text-[14px] font-medium tracking-normal text-muted">{nota}</span>}
      </p>
    </div>
  );
}

function Voce({ label, valore, nota, male }: { label: string; valore: string; nota?: string; male?: boolean }) {
  return (
    <div className={`${ui.riga} min-h-14 px-5 py-2.5`}>
      <span className="text-[15px]">{label}</span>
      <span className="flex flex-col items-end gap-0.5 text-right">
        <span className={`text-[17px] font-semibold tabular-nums ${male ? "text-danger" : ""}`}>{valore}</span>
        {nota && <span className="text-[12px] text-muted">{nota}</span>}
      </span>
    </div>
  );
}

function Section({
  title,
  sub,
  right,
  children,
}: {
  title: string;
  sub?: string;
  right?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <Card titolo={title} sottotitolo={sub} destra={right}>
      {children}
    </Card>
  );
}

function RigaOrdineItem({ r }: { r: RigaOrdine }) {
  return (
    <li className="flex items-center justify-between gap-3 px-4 py-2.5">
      <div className="min-w-0">
        <p className="truncate text-[14px] font-medium">{r.nome}</p>
        <p className="text-[13px] text-muted">
          {fmtNum(r.giacenza)} in giacenza · {fmtGiorni(r.giorniCopertura)} di scorta
        </p>
      </div>
      <span className="shrink-0 text-[14px] font-semibold tabular-nums text-accent">
        ordina {fmtNum(r.daOrdinare)}
      </span>
    </li>
  );
}

function Qualita({ n, testo, href }: { n: number; testo: string; href: string }) {
  if (n === 0)
    return (
      <li className="flex items-start gap-2 text-ok">
        <span>✓</span>
        <span className="text-muted">{testo.split(":")[0]}: tutto a posto</span>
      </li>
    );
  return (
    <li>
      <Link href={href} className="flex items-start gap-2 hover:underline">
        <span className="min-w-10 shrink-0 font-semibold tabular-nums text-warn">{n}</span>
        <span className="text-slate">{testo}</span>
      </Link>
    </li>
  );
}

function Empty({ text }: { text: string }) {
  return (
    <p className="mt-2 rounded-xl bg-fondo px-4 py-7 text-center text-[14px] text-muted">
      {text}
    </p>
  );
}
