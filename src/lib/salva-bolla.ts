// Salvataggio di una bolla confermata: carica la merce (articoli esistenti o
// nuovi), registra i movimenti e impara come il fornitore chiama gli articoli.
// Usato dalla pagina "Scansiona" e dal bot Telegram.

import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { normalizzaTermine } from "@/lib/consumi";
import { caricaFornitori, chiaveFornitore, risolviFornitore } from "@/lib/fornitori";
import { bloccaGiacenze } from "@/lib/giacenza";
import { chiaviMemoria } from "@/lib/abbina-bolla";

export type Riga = {
  prodotto?: unknown;
  testoOriginale?: unknown;
  codice?: unknown;
  categoria?: unknown;
  tipologia?: unknown;
  zona?: unknown;
  fornitore?: unknown;
  prezzoUnit?: unknown;
  ivaRate?: unknown;
  quantita?: unknown;
  fattore?: unknown; // pezzi di magazzino per 1 unità del documento
  productId?: unknown; // se presente: carica questo articolo invece di crearne uno nuovo
};

const IVA_VALIDE = [0, 4, 5, 10, 22];
const MAX_RIGHE = 300;

function num(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null;
  const n = typeof v === "string" ? Number(v.replace(",", ".")) : Number(v);
  return Number.isFinite(n) ? n : null;
}
function str(v: unknown, max = 160): string | null {
  if (typeof v !== "string") return null;
  const s = v.replace(/\s+/g, " ").trim().slice(0, max);
  return s || null;
}
const arrotonda = (n: number, d = 4) => Math.round(n * 10 ** d) / 10 ** d;

export type DatiBolla = {
  righe?: unknown;
  numero?: unknown;
  fornitore?: unknown;
  data?: unknown;
  invio?: unknown; // chiave dell'invio: lo stesso invio non carica mai due volte
};

export type EsitoSalvataggio =
  | { ok: true; aggiornati: number; nuovi: number; bollaId: string }
  | { ok: false; errore: string; status: number };

export async function salvaBolla(body: DatiBolla, userId: string | null): Promise<EsitoSalvataggio> {
  const grezze: Riga[] = Array.isArray(body.righe) ? body.righe.slice(0, MAX_RIGHE) : [];

  const righe = grezze
    .map((r) => {
      const fattore = num(r.fattore);
      return {
        prodotto: str(r.prodotto),
        testoOriginale: str(r.testoOriginale, 200),
        codice: str(r.codice, 40),
        categoria: str(r.categoria, 40) ?? "CUCINA",
        tipologia: str(r.tipologia, 40),
        zona: str(r.zona, 60),
        fornitore: str(r.fornitore, 120),
        prezzoUnit: Math.max(0, num(r.prezzoUnit) ?? 0),
        ivaRate: IVA_VALIDE.includes(num(r.ivaRate) ?? -1) ? (num(r.ivaRate) as number) : 22,
        quantita: num(r.quantita) ?? 0,
        fattore: fattore !== null && fattore > 0 && fattore <= 1000 ? fattore : 1,
        productId: typeof r.productId === "string" && r.productId ? r.productId : null,
      };
    })
    .filter((r) => r.prodotto && r.quantita > 0 && r.quantita * r.fattore < 100000);

  if (righe.length === 0)
    return { ok: false, errore: "Nessuna riga valida da salvare (serve nome e quantità maggiore di zero)", status: 400 };

  const numero = str(body.numero, 40);
  const invio = str(body.invio, 64);
  let data: Date | null = null;
  if (typeof body.data === "string" && /^\d{4}-\d{2}-\d{2}/.test(body.data)) {
    const d = new Date(`${body.data.slice(0, 10)}T12:00:00Z`);
    if (!Number.isNaN(d.getTime())) data = d;
  }
  // totale del documento: in unità del documento (prezzo per collo × colli)
  const totale = righe.reduce((s, r) => s + r.prezzoUnit * (1 + r.ivaRate / 100) * r.quantita, 0);

  try {
    const esito = await prisma.$transaction(
      async (tx) => {
        // Fornitori scritti in modo diverso (Giesse/giesse) = stesso fornitore.
        const mappaFornitori = await caricaFornitori(tx);
        const fornitoreDoc = risolviFornitore(mappaFornitori, str(body.fornitore, 120));
        for (const r of righe) r.fornitore = risolviFornitore(mappaFornitori, r.fornitore) ?? fornitoreDoc;

        const bolla = await tx.bolla.create({
          data: {
            numero,
            fornitore: fornitoreDoc,
            data,
            totale,
            userId,
            // salvo le righe già validate, non l'input grezzo dell'utente
            rawJson: JSON.stringify({ numero, fornitore: fornitoreDoc, data: body.data ?? null, righe }),
          },
        });

        // fallisce (P2002) se lo stesso invio è già stato salvato
        if (invio) await tx.invioBolla.create({ data: { invio, bollaId: bolla.id } });

        // Articoli esistenti, per caricare la giacenza invece di duplicare.
        const esistenti = await tx.product.findMany({ select: { id: true, prodotto: true } });
        const perId = new Map(esistenti.map((p) => [p.id, p]));
        const perNome = new Map(esistenti.map((p) => [normalizzaTermine(p.prodotto), p]));

        // Blocco tutte le giacenze da aggiornare in una volta sola (ordine fisso →
        // niente stalli con scarichi/bot che lavorano nello stesso momento).
        const bersagli = righe.map((r) => (r.productId && perId.get(r.productId)) || perNome.get(normalizzaTermine(r.prodotto!)));
        const giacenze = await bloccaGiacenze(
          tx,
          bersagli.filter((b): b is NonNullable<typeof b> => !!b).map((b) => b.id),
        );

        let aggiornati = 0;
        let nuovi = 0;
        const nota = `Bolla${numero ? ` n. ${numero}` : ""}${fornitoreDoc ? ` · ${fornitoreDoc}` : ""}`;
        const daRicordare: { fornitore: string; chiave: string; productId: string; fattore: number }[] = [];

        for (const [i, r] of righe.entries()) {
          const pezzi = arrotonda(r.quantita * r.fattore, 3);
          // costo per pezzo di magazzino
          const prezzoPezzo = r.prezzoUnit > 0 ? arrotonda(r.prezzoUnit / r.fattore) : 0;
          const target = bersagli[i];
          let productId: string;

          if (target && giacenze.has(target.id)) {
            const prima = giacenze.get(target.id)!;
            const dopo = arrotonda(prima + pezzi, 3);
            await tx.product.update({
              where: { id: target.id },
              data: {
                quantita: dopo,
                // aggiorna il costo all'ultimo acquisto, se la bolla lo riporta
                ...(prezzoPezzo > 0 ? { prezzoUnit: prezzoPezzo, ivaRate: r.ivaRate } : {}),
                ...(r.fornitore ? { fornitore: r.fornitore } : {}),
              },
            });
            await tx.movimento.create({
              data: {
                productId: target.id,
                tipo: "CARICO",
                quantita: pezzi,
                qtaPrima: prima,
                qtaDopo: dopo,
                note: r.fattore !== 1 ? `${nota} · ${r.quantita} × ${r.fattore}` : nota,
                userId,
              },
            });
            giacenze.set(target.id, dopo); // più righe sullo stesso articolo si sommano
            productId = target.id;
            aggiornati++;
          } else {
            const nuovo = await tx.product.create({
              data: {
                prodotto: r.prodotto!,
                categoria: r.categoria,
                tipologia: r.tipologia,
                zona: r.zona,
                fornitore: r.fornitore,
                prezzoUnit: prezzoPezzo,
                ivaRate: r.ivaRate,
                quantita: pezzi,
                sogliaMin: 0,
                bollaId: bolla.id,
              },
            });
            await tx.movimento.create({
              data: {
                productId: nuovo.id,
                tipo: "CARICO",
                quantita: pezzi,
                qtaPrima: 0,
                qtaDopo: pezzi,
                note: nota,
                userId,
              },
            });
            // una seconda riga con lo stesso nome nella stessa bolla carica questo
            const ref = { id: nuovo.id, prodotto: nuovo.prodotto };
            perId.set(nuovo.id, ref);
            perNome.set(normalizzaTermine(nuovo.prodotto), ref);
            for (let k = i + 1; k < righe.length; k++)
              if (!bersagli[k] && normalizzaTermine(righe[k].prodotto!) === normalizzaTermine(nuovo.prodotto))
                bersagli[k] = ref;
            giacenze.set(nuovo.id, pezzi);
            productId = nuovo.id;
            nuovi++;
          }

          // Memoria: la prossima bolla con questo codice/descrizione è riconosciuta da sola.
          const fornKey = chiaveFornitore(r.fornitore ?? fornitoreDoc);
          for (const chiave of chiaviMemoria({ codice: r.codice, testoOriginale: r.testoOriginale, prodotto: r.prodotto }))
            daRicordare.push({ fornitore: fornKey, chiave, productId, fattore: r.fattore });
        }

        // l'ultima riga vince se la stessa chiave compare due volte
        const unici = new Map(daRicordare.map((m) => [`${m.fornitore}|${m.chiave}`, m]));
        for (const m of unici.values())
          await tx.abbinamentoBolla.upsert({
            where: { fornitore_chiave: { fornitore: m.fornitore, chiave: m.chiave } },
            create: m,
            update: { productId: m.productId, fattore: m.fattore, usi: { increment: 1 } },
          });

        return { aggiornati, nuovi, bollaId: bolla.id };
      },
      { timeout: 60_000, maxWait: 10_000 },
    );

    return { ok: true, ...esito };
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002" && invio)
      return { ok: false, errore: "Questa bolla è già stata salvata (doppio invio): non l'ho caricata una seconda volta.", status: 409 };
    console.error("bolle error", e);
    return { ok: false, errore: "Salvataggio non riuscito: riprova.", status: 500 };
  }
}
