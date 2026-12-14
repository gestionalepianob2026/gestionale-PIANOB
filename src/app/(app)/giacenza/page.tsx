import { prisma } from "@/lib/prisma";
import { getSession } from "@/lib/auth";
import type { ProductDTO } from "@/lib/format";
import { GiacenzaClient } from "./giacenza-client";
import type { MessaggioTelegram } from "./messaggio-tab";

export const dynamic = "force-dynamic";

/** Ultimi messaggi di consumo arrivati dal gruppo Telegram (solo lettura). */
async function messaggiTelegram(nomi: Map<string, string>): Promise<MessaggioTelegram[]> {
  const [messaggi, chat] = await Promise.all([
    prisma.telegramMessaggio.findMany({
      orderBy: { createdAt: "desc" },
      take: 12,
      include: { righe: { orderBy: { createdAt: "asc" } } },
    }),
    prisma.telegramChat.findMany({ select: { chatId: true, titolo: true } }),
  ]);
  const titoli = new Map(chat.map((c) => [c.chatId, c.titolo]));
  return messaggi.map((m) => ({
    id: m.id,
    mittente: m.mittente ?? "Senza nome",
    gruppo: titoli.get(m.chatId) ?? "gruppo non più attivo",
    testo: m.testo,
    annullato: m.annullato,
    createdAt: m.createdAt.toISOString(),
    righe: m.righe.map((r) => ({
      id: r.id,
      termine: r.termine,
      qta: r.qta,
      stato: r.stato,
      prodotto: r.productId ? (nomi.get(r.productId) ?? null) : null,
    })),
  }));
}

export default async function GiacenzaPage() {
  const session = await getSession();
  const rows = await prisma.product.findMany({
    orderBy: { prodotto: "asc" },
    select: {
      id: true,
      prodotto: true,
      categoria: true,
      tipologia: true,
      zona: true,
      fornitore: true,
      prezzoUnit: true,
      ivaRate: true,
      quantita: true,
      sogliaMin: true,
      unita: true,
    },
  });

  const products = rows as ProductDTO[];

  // Come in Impostazioni: i messaggi del gruppo li vede solo l'amministratore.
  const telegram =
    session?.role === "ADMIN" ? await messaggiTelegram(new Map(products.map((p) => [p.id, p.prodotto]))) : [];

  return <GiacenzaClient initialProducts={products} telegram={telegram} />;
}
