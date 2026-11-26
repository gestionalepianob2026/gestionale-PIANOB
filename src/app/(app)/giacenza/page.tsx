import { prisma } from "@/lib/prisma";
import type { ProductDTO } from "@/lib/format";
import { GiacenzaClient } from "./giacenza-client";

export const dynamic = "force-dynamic";

export default async function GiacenzaPage() {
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

  return <GiacenzaClient initialProducts={products} />;
}
