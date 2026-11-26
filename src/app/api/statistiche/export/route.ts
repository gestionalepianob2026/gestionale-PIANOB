import { getSession } from "@/lib/auth";
import { generaCsvStatistiche } from "@/lib/export-statistiche";
import { PERIODI, type PeriodoKey } from "@/lib/statistiche";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

// Scarica il CSV completo delle statistiche: /api/statistiche/export?p=30
export async function GET(request: Request) {
  const user = await getSession();
  if (!user) return new Response("Non autorizzato", { status: 401 });
  const p = new URL(request.url).searchParams.get("p");
  const periodo: PeriodoKey = PERIODI.some((x) => x.key === p) ? (p as PeriodoKey) : "30";
  try {
    const { nome, testo } = await generaCsvStatistiche(periodo, user.name);
    return new Response(testo, {
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="${nome}"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (e) {
    console.error("export statistiche", e);
    return new Response("Export non riuscito: riprova.", { status: 500 });
  }
}
