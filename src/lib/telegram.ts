// Client minimo per le API Bot di Telegram (nessuna dipendenza esterna).
// Gli errori di rete non fanno mai fallire l'elaborazione: vengono solo loggati.

export function telegramConfigurato(): boolean {
  return (
    (process.env.TELEGRAM_BOT_TOKEN ?? "").includes(":") &&
    (process.env.TELEGRAM_WEBHOOK_SECRET ?? "").length >= 16
  );
}

export function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export type Tastiera = ({ text: string; callback_data: string } | { text: string; url: string })[][];

export type EsitoTg<T = unknown> = { ok: boolean; result?: T; errore?: string };

/** Chiamata all'API Bot con l'esito completo (per le azioni del pannello Impostazioni). */
export async function chiamaTg<T = unknown>(metodo: string, body: Record<string, unknown> = {}): Promise<EsitoTg<T>> {
  const base = process.env.TELEGRAM_API_BASE || "https://api.telegram.org";
  if (!(process.env.TELEGRAM_BOT_TOKEN ?? "").includes(":")) return { ok: false, errore: "TELEGRAM_BOT_TOKEN mancante" };
  try {
    const res = await fetch(`${base}/bot${process.env.TELEGRAM_BOT_TOKEN}/${metodo}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(10_000),
    });
    const json = (await res.json().catch(() => null)) as
      | { ok?: boolean; result?: T; description?: string }
      | null;
    if (!json?.ok) return { ok: false, errore: json?.description ?? `HTTP ${res.status}` };
    return { ok: true, result: json.result };
  } catch (e) {
    return { ok: false, errore: e instanceof Error ? e.message : "rete non raggiungibile" };
  }
}

async function chiama(metodo: string, body: Record<string, unknown>): Promise<unknown> {
  const r = await chiamaTg(metodo, body);
  if (!r.ok) {
    // "message is not modified" è normale quando si preme due volte lo stesso pulsante
    if (!/not modified/i.test(r.errore ?? "")) console.warn(`[telegram] ${metodo}: ${r.errore}`);
    return null;
  }
  return r.result;
}

/** Aggiornamenti che il webhook deve ricevere. */
export const AGGIORNAMENTI_TG = ["message", "callback_query", "my_chat_member"];

export function inviaMessaggio(
  chatId: string,
  testoHtml: string,
  opzioni: { rispondiA?: number; tastiera?: Tastiera } = {},
) {
  return chiama("sendMessage", {
    chat_id: chatId,
    text: testoHtml.slice(0, 4000),
    parse_mode: "HTML",
    link_preview_options: { is_disabled: true },
    ...(opzioni.rispondiA
      ? { reply_parameters: { message_id: opzioni.rispondiA, allow_sending_without_reply: true } }
      : {}),
    ...(opzioni.tastiera?.length ? { reply_markup: { inline_keyboard: opzioni.tastiera } } : {}),
  });
}

export function modificaMessaggio(
  chatId: string,
  messageId: number,
  testoHtml: string,
  tastiera?: Tastiera,
) {
  return chiama("editMessageText", {
    chat_id: chatId,
    message_id: messageId,
    text: testoHtml.slice(0, 4000),
    parse_mode: "HTML",
    link_preview_options: { is_disabled: true },
    reply_markup: { inline_keyboard: tastiera ?? [] },
  });
}

export function rispondiCallback(id: string, testo?: string) {
  return chiama("answerCallbackQuery", { callback_query_id: id, ...(testo ? { text: testo.slice(0, 190) } : {}) });
}

export function cancellaMessaggio(chatId: string, messageId: number) {
  return chiama("deleteMessage", { chat_id: chatId, message_id: messageId });
}

/**
 * Scarica un file mandato al bot (foto, PDF). Le API Bot consentono file fino
 * a 20 MB; oltre, o in caso di errore, restituisce null.
 */
export async function scaricaFile(fileId: string): Promise<{ buf: Buffer; percorso: string } | null> {
  const info = await chiamaTg<{ file_path?: string }>("getFile", { file_id: fileId });
  const percorso = info.result?.file_path;
  if (!info.ok || !percorso) {
    console.warn(`[telegram] getFile: ${info.errore ?? "nessun percorso"}`);
    return null;
  }
  const base = process.env.TELEGRAM_API_BASE || "https://api.telegram.org";
  try {
    const res = await fetch(`${base}/file/bot${process.env.TELEGRAM_BOT_TOKEN}/${percorso}`, {
      signal: AbortSignal.timeout(60_000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return { buf: Buffer.from(await res.arrayBuffer()), percorso };
  } catch (e) {
    console.warn(`[telegram] download file: ${e instanceof Error ? e.message : e}`);
    return null;
  }
}
