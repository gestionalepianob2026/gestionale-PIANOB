import { NextResponse } from "next/server";
import { getSession } from "@/lib/auth";
import { AGGIORNAMENTI_TG, chiamaTg, telegramConfigurato } from "@/lib/telegram";
import { annullaInvitoTelegram, creaInvitoTelegram, leggiInvitoTelegram } from "@/lib/impostazioni";

export const dynamic = "force-dynamic";

type InfoBot = { id: number; username: string; first_name: string; can_join_groups?: boolean; can_read_all_group_messages?: boolean };
type InfoWebhook = {
  url: string;
  pending_update_count: number;
  last_error_date?: number;
  last_error_message?: string;
  allowed_updates?: string[];
};

async function soloAdmin() {
  const user = await getSession();
  if (!user) return NextResponse.json({ error: "Non autorizzato" }, { status: 401 });
  if (user.role !== "ADMIN") return NextResponse.json({ error: "Solo l'amministratore può farlo." }, { status: 403 });
  return null;
}

/** Indirizzo pubblico del sito (Render lo fornisce in RENDER_EXTERNAL_URL). */
function indirizzoSito(request: Request): string | null {
  const env = process.env.PUBLIC_URL || process.env.RENDER_EXTERNAL_URL;
  if (env) return env.replace(/\/+$/, "");
  const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host");
  const proto = request.headers.get("x-forwarded-proto") ?? new URL(request.url).protocol.replace(":", "");
  return host ? `${proto}://${host}` : null;
}
const urlWebhook = (sito: string | null) => (sito ? `${sito}/api/telegram/webhook` : null);

async function stato(request: Request) {
  const configurato = telegramConfigurato();
  const atteso = urlWebhook(indirizzoSito(request));
  if (!(process.env.TELEGRAM_BOT_TOKEN ?? "").includes(":"))
    return { configurato, raggiungibile: false, errore: "Manca TELEGRAM_BOT_TOKEN sul server.", webhookAtteso: atteso };
  const [me, wh, invito] = await Promise.all([
    chiamaTg<InfoBot>("getMe"),
    chiamaTg<InfoWebhook>("getWebhookInfo"),
    leggiInvitoTelegram(),
  ]);
  if (!me.ok) return { configurato, raggiungibile: false, errore: `Telegram non risponde: ${me.errore}`, webhookAtteso: atteso };
  const w = wh.result;
  return {
    configurato,
    raggiungibile: true,
    bot: {
      username: me.result!.username,
      nome: me.result!.first_name,
      leggeTutto: me.result!.can_read_all_group_messages === true,
      puoEntrareNeiGruppi: me.result!.can_join_groups !== false,
    },
    webhook: w
      ? {
          url: w.url || null,
          inCoda: w.pending_update_count,
          ultimoErrore: w.last_error_message ?? null,
          ultimoErroreIl: w.last_error_date ? new Date(w.last_error_date * 1000).toISOString() : null,
          erroreRecente: !!w.last_error_date && Date.now() - w.last_error_date * 1000 < 24 * 3600 * 1000,
          aggiornamenti: w.allowed_updates ?? null,
        }
      : null,
    webhookAtteso: atteso,
    invito: invito
      ? { link: `https://t.me/${me.result!.username}?startgroup=${invito.token}`, scade: new Date(invito.scade).toISOString(), sostituisci: invito.sostituisci }
      : null,
  };
}

export async function GET(request: Request) {
  const no = await soloAdmin();
  if (no) return no;
  return NextResponse.json(await stato(request));
}

// azioni: collega (imposta il webhook su questo sito) | scollega | invito | annullaInvito
export async function POST(request: Request) {
  const no = await soloAdmin();
  if (no) return no;
  const body = await request.json().catch(() => ({}));
  const azione = String(body.azione ?? "");

  if (azione === "collega") {
    if (!telegramConfigurato())
      return NextResponse.json({ error: "Mancano TELEGRAM_BOT_TOKEN o TELEGRAM_WEBHOOK_SECRET (16+ caratteri) sul server." }, { status: 400 });
    const url = urlWebhook(indirizzoSito(request));
    if (!url?.startsWith("https://"))
      return NextResponse.json({ error: "Telegram accetta solo indirizzi HTTPS: collega il bot dal sito online, non da quello locale." }, { status: 400 });
    const r = await chiamaTg("setWebhook", {
      url,
      secret_token: process.env.TELEGRAM_WEBHOOK_SECRET,
      allowed_updates: AGGIORNAMENTI_TG,
      drop_pending_updates: body.svuotaCoda === true,
    });
    if (!r.ok) return NextResponse.json({ error: `Telegram ha rifiutato: ${r.errore}` }, { status: 502 });
  } else if (azione === "scollega") {
    const r = await chiamaTg("deleteWebhook", { drop_pending_updates: false });
    if (!r.ok) return NextResponse.json({ error: `Telegram ha rifiutato: ${r.errore}` }, { status: 502 });
  } else if (azione === "invito") {
    await creaInvitoTelegram(body.sostituisci === true);
  } else if (azione === "annullaInvito") {
    await annullaInvitoTelegram();
  } else {
    return NextResponse.json({ error: "Azione sconosciuta" }, { status: 400 });
  }
  return NextResponse.json(await stato(request));
}
