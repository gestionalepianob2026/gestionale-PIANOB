import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { aiConfigurata, aiErrorMessage } from "@/lib/ai";
import { rispondiAssistente, type Piano } from "@/lib/assistente-statistiche";

export const dynamic = "force-dynamic";
export const maxDuration = 180;

// Assistente statistiche: { domanda, precedenti } → report calcolato + Excel.
export async function POST(request: Request) {
  const user = await getSession();
  if (!user) return NextResponse.json({ error: "Non autorizzato" }, { status: 401 });
  if (!aiConfigurata())
    return NextResponse.json({ error: "L'AI non è configurata sul server." }, { status: 503 });

  const body = (await request.json().catch(() => null)) as {
    domanda?: unknown;
    precedenti?: { domanda?: unknown; piano?: unknown }[];
  } | null;
  const domanda = typeof body?.domanda === "string" ? body.domanda.trim().slice(0, 1000) : "";
  if (domanda.length < 3) return NextResponse.json({ error: "Scrivi cosa vuoi sapere." }, { status: 400 });
  const precedenti = (Array.isArray(body?.precedenti) ? body.precedenti : [])
    .slice(-3)
    .filter((p) => typeof p?.domanda === "string")
    .map((p) => ({ domanda: String(p.domanda).slice(0, 1000), piano: (p.piano ?? undefined) as Piano | undefined }));

  try {
    return NextResponse.json(await rispondiAssistente({ domanda, precedenti }, user.name));
  } catch (e) {
    console.error("assistente statistiche", e);
    const { message, status } = aiErrorMessage(e);
    return NextResponse.json({ error: message }, { status: status >= 400 ? status : 500 });
  }
}
