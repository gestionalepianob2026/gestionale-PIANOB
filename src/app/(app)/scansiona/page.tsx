import { prisma } from "@/lib/prisma";
import { aiConfigurata } from "@/lib/ai";
import type { ProductDTO } from "@/lib/format";
import { ScanClient } from "./scan-client";
import { ORDINE_CATEGORIE } from "@/lib/categorie";
import { bozzaPerScansiona } from "@/lib/telegram-bolle";

export const dynamic = "force-dynamic";

export default async function ScansionaPage({
  searchParams,
}: {
  searchParams: Promise<{ [k: string]: string | string[] | undefined }>;
}) {
  // ?bozza=… arriva dal pulsante del bot Telegram: bolla già letta da controllare
  const { bozza: bozzaParam } = await searchParams;
  const bozzaId = typeof bozzaParam === "string" ? bozzaParam.slice(0, 40) : null;
  const risultatoBozza = bozzaId ? await bozzaPerScansiona(bozzaId) : null;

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
  const bolle = await prisma.bolla.findMany({
    orderBy: { createdAt: "desc" },
    take: 5,
    select: { id: true, numero: true, fornitore: true, data: true, totale: true, createdAt: true },
  });
  // macro-categorie nell'ordine del locale, poi le altre; sottocategorie per macro
  const presenti = new Set(rows.map((r) => r.categoria));
  const categorie = [
    ...ORDINE_CATEGORIE.filter((c) => presenti.has(c) || c === "CARTOPLASTICA"),
    ...[...presenti].filter((c) => !ORDINE_CATEGORIE.includes(c)).sort(),
  ];
  const sottocategorie: Record<string, string[]> = {};
  for (const r of rows)
    if (r.tipologia) {
      const l = (sottocategorie[r.categoria] ??= []);
      if (!l.includes(r.tipologia)) l.push(r.tipologia);
    }
  for (const l of Object.values(sottocategorie)) l.sort((a, b) => a.localeCompare(b, "it"));
  return (
    <ScanClient
      categorie={categorie}
      sottocategorie={sottocategorie}
      products={rows as ProductDTO[]}
      aiEnabled={aiConfigurata()}
      recenti={bolle.map((b) => ({
        id: b.id,
        numero: b.numero,
        fornitore: b.fornitore,
        data: (b.data ?? b.createdAt).toISOString(),
        totale: b.totale,
      }))}
      bozza={bozzaId && risultatoBozza ? { id: bozzaId, risultato: risultatoBozza as unknown as Record<string, unknown> } : null}
      bozzaNonDisponibile={!!bozzaId && !risultatoBozza}
    />
  );
}
