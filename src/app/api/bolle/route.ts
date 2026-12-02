import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getSession } from "@/lib/auth";
import { salvaBolla } from "@/lib/salva-bolla";

export async function POST(request: Request) {
  const user = await getSession();
  if (!user) return NextResponse.json({ error: "Non autorizzato" }, { status: 401 });

  const body = await request.json().catch(() => ({}));
  const esito = await salvaBolla(body, user.id);
  if (!esito.ok) return NextResponse.json({ error: esito.errore }, { status: esito.status });

  // bolla arrivata da Telegram e controllata qui: la bozza è chiusa
  if (typeof body.bozza === "string" && body.bozza)
    await prisma.bozzaBolla.updateMany({
      where: { id: body.bozza, stato: "IN_ATTESA" },
      data: { stato: "CARICATA", bollaId: esito.bollaId },
    });

  return NextResponse.json({
    ok: true,
    count: esito.aggiornati + esito.nuovi,
    aggiornati: esito.aggiornati,
    nuovi: esito.nuovi,
  });
}
