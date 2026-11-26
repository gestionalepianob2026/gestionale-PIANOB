import { NextResponse } from "next/server";
import { prisma } from "@/lib/prisma";
import { getSession } from "@/lib/auth";
import { chiamaTg } from "@/lib/telegram";

async function soloAdmin() {
  const user = await getSession();
  if (!user) return NextResponse.json({ error: "Non autorizzato" }, { status: 401 });
  if (user.role !== "ADMIN") return NextResponse.json({ error: "Solo l'amministratore può farlo." }, { status: 403 });
  return null;
}

// Disattiva un gruppo: il bot smette di scaricare il magazzino da lì.
// ?esci=1 → il bot saluta ed esce anche dal gruppo Telegram.
export async function DELETE(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const no = await soloAdmin();
  if (no) return no;
  const { id } = await ctx.params;
  const esci = new URL(req.url).searchParams.get("esci") === "1";
  const g = await prisma.telegramChat.findUnique({ where: { id } });
  if (!g) return NextResponse.json({ error: "Gruppo non trovato (forse già disattivato)" }, { status: 404 });
  await prisma.telegramChat.delete({ where: { id } });

  // avviso nel gruppo (se Telegram non risponde il gruppo resta comunque disattivato)
  const avviso = await chiamaTg("sendMessage", {
    chat_id: g.chatId,
    text: esci
      ? "👋 Il titolare ha scollegato questo gruppo dal gestionale. Esco dal gruppo."
      : "⏸ Il titolare ha disattivato lo scarico consumi in questo gruppo. Per riattivarlo serve la parola d'ordine o un nuovo link dal gestionale.",
  });
  let uscito = false;
  let avvisoTelegram: string | null = avviso.ok ? null : avviso.errore ?? null;
  if (esci) {
    const r = await chiamaTg("leaveChat", { chat_id: g.chatId });
    uscito = r.ok;
    if (!r.ok) avvisoTelegram = r.errore ?? "uscita non riuscita";
  }
  return NextResponse.json({ ok: true, uscito, avvisoTelegram });
}

// azioni: prova (messaggio di prova) | aggiorna (rilegge nome e membri da Telegram)
export async function POST(req: Request, ctx: { params: Promise<{ id: string }> }) {
  const no = await soloAdmin();
  if (no) return no;
  const { id } = await ctx.params;
  const g = await prisma.telegramChat.findUnique({ where: { id } });
  if (!g) return NextResponse.json({ error: "Gruppo non trovato" }, { status: 404 });
  const body = await req.json().catch(() => ({}));

  if (body.azione === "prova") {
    const r = await chiamaTg("sendMessage", {
      chat_id: g.chatId,
      text: "✅ Messaggio di prova dal gestionale PIANO B: il bot è collegato e funziona.",
    });
    if (!r.ok) return NextResponse.json({ error: `Telegram: ${r.errore}` }, { status: 502 });
    return NextResponse.json({ ok: true });
  }
  if (body.azione === "aggiorna") {
    const [chat, membri] = await Promise.all([
      chiamaTg<{ title?: string; first_name?: string; type: string }>("getChat", { chat_id: g.chatId }),
      chiamaTg<number>("getChatMemberCount", { chat_id: g.chatId }),
    ]);
    if (!chat.ok) return NextResponse.json({ error: `Telegram: ${chat.errore} (il bot è ancora nel gruppo?)` }, { status: 502 });
    const titolo = chat.result!.title ?? chat.result!.first_name ?? g.titolo;
    await prisma.telegramChat.update({ where: { id }, data: { titolo } });
    return NextResponse.json({ ok: true, titolo, tipo: chat.result!.type, membri: membri.result ?? null });
  }
  return NextResponse.json({ error: "Azione sconosciuta" }, { status: 400 });
}
