import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { parseMessaggio } from "@/lib/consumi";
import { comprendiMessaggio } from "@/lib/abbina-consumi";

export const maxDuration = 60;

const MAX_CARATTERI = 8000;
const MAX_RIGHE = 150;

export async function POST(request: Request) {
  const user = await getSession();
  if (!user)
    return NextResponse.json({ error: "Non autorizzato" }, { status: 401 });

  const body = await request.json().catch(() => ({}));
  const testo = typeof body.testo === "string" ? body.testo.slice(0, MAX_CARATTERI) : "";
  if (!testo.trim()) return NextResponse.json({ righe: [], ignorate: [], aiAttiva: false });

  // stessa comprensione del bot Telegram (AI sul messaggio intero, ripiego a regole)
  const out = await comprendiMessaggio(testo, parseMessaggio);
  return NextResponse.json({
    righe: out.righe.slice(0, MAX_RIGHE),
    ignorate: out.ignorate,
    aiAttiva: out.aiAttiva,
    messaggioAI: out.messaggioAI,
  });
}
