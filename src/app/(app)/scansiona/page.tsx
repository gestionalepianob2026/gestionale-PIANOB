import { prisma } from "@/lib/prisma";
import { aiConfigurata } from "@/lib/ai";
import type { ProductDTO } from "@/lib/format";
import { ScanClient } from "./scan-client";
import { ORDINE_CATEGORIE } from "@/components/CategoriaFiltro";

export const dynamic = "force-dynamic";

export default async function ScansionaPage() {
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
    />
  );
}
