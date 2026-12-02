import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { analizzaDocumento, MAX_BYTES, MAX_FILES } from "@/lib/scansione";

export const maxDuration = 300;

// La lettura vera e propria (AI, XML, Excel) e l'abbinamento al magazzino sono
// in lib/scansione.ts, condivisi con il bot Telegram.
export async function POST(request: Request) {
  const user = await getSession();
  if (!user) return NextResponse.json({ error: "Non autorizzato" }, { status: 401 });

  const formData = await request.formData().catch(() => null);
  const files = [...(formData?.getAll("files") ?? []), ...(formData?.getAll("file") ?? [])].filter(
    (f): f is File => f instanceof File && f.size > 0,
  );
  if (files.length === 0) return NextResponse.json({ error: "Nessun file ricevuto" }, { status: 400 });
  if (files.length > MAX_FILES)
    return NextResponse.json({ error: `Puoi caricare al massimo ${MAX_FILES} file per volta.` }, { status: 400 });
  // controllo prima di leggere i file in memoria
  const troppo = files.find((f) => f.size > MAX_BYTES);
  if (troppo)
    return NextResponse.json({ error: `“${troppo.name}” è troppo grande (massimo 20 MB).` }, { status: 413 });

  const esito = await analizzaDocumento(
    await Promise.all(files.map(async (f) => ({ nome: f.name, tipo: f.type, buf: Buffer.from(await f.arrayBuffer()) }))),
  );
  if (!esito.ok)
    return NextResponse.json({ error: esito.errore, ...(esito.code ? { code: esito.code } : {}) }, { status: esito.status });
  return NextResponse.json(esito.risultato);
}
