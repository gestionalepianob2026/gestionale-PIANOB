import { prisma } from "@/lib/prisma";

export const CHIAVE_CODICE_TELEGRAM = "telegram.codiceAttivazione";

/** Parola d'ordine per /attiva: quella scelta nel gestionale, altrimenti la variabile d'ambiente. */
export async function codiceAttivazioneTelegram(): Promise<string> {
  const riga = await prisma.impostazione.findUnique({ where: { chiave: CHIAVE_CODICE_TELEGRAM } });
  return riga?.valore || process.env.TELEGRAM_SETUP_CODE || "";
}

// --- Link d'invito per collegare un nuovo gruppo -----------------------------
// Il titolare genera dal gestionale un link t.me/<bot>?startgroup=<token>: aprendolo
// sceglie il gruppo, Telegram aggiunge il bot e scrive "/start <token>" nel gruppo,
// e il bot lo attiva da solo. Il token vale una volta sola e scade dopo 30 minuti.
export const CHIAVE_INVITO_TELEGRAM = "telegram.invito";
const DURATA_INVITO_MS = 30 * 60 * 1000;

export type InvitoTelegram = { token: string; scade: number; sostituisci: boolean };

export async function creaInvitoTelegram(sostituisci: boolean): Promise<InvitoTelegram> {
  const { randomBytes } = await import("node:crypto");
  const invito: InvitoTelegram = {
    token: randomBytes(18).toString("base64url"), // solo A-Z a-z 0-9 _ - (richiesto da Telegram)
    scade: Date.now() + DURATA_INVITO_MS,
    sostituisci,
  };
  await prisma.impostazione.upsert({
    where: { chiave: CHIAVE_INVITO_TELEGRAM },
    create: { chiave: CHIAVE_INVITO_TELEGRAM, valore: JSON.stringify(invito) },
    update: { valore: JSON.stringify(invito) },
  });
  return invito;
}

export async function leggiInvitoTelegram(): Promise<InvitoTelegram | null> {
  const riga = await prisma.impostazione.findUnique({ where: { chiave: CHIAVE_INVITO_TELEGRAM } });
  if (!riga) return null;
  try {
    const v = JSON.parse(riga.valore) as InvitoTelegram;
    return typeof v.token === "string" && v.scade > Date.now() ? v : null;
  } catch {
    return null;
  }
}

/** Consuma il token (una volta sola, anche con due richieste contemporanee). */
export async function usaInvitoTelegram(token: string): Promise<InvitoTelegram | null> {
  const inv = await leggiInvitoTelegram();
  if (!inv || inv.token.length !== token.length) return null;
  const { timingSafeEqual } = await import("node:crypto");
  if (!timingSafeEqual(Buffer.from(inv.token), Buffer.from(token))) return null;
  const tolto = await prisma.impostazione.deleteMany({
    where: { chiave: CHIAVE_INVITO_TELEGRAM, valore: JSON.stringify(inv) },
  });
  return tolto.count === 1 ? inv : null;
}

export async function annullaInvitoTelegram() {
  await prisma.impostazione.deleteMany({ where: { chiave: CHIAVE_INVITO_TELEGRAM } });
}
