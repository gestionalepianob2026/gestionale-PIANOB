// Memoria dell'agente Telegram: conversazione del gruppo, regole dette dalle
// persone e lezioni imparate dagli errori corretti.

import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";

const GIORNI_CONVERSAZIONE = 180;
const MAX_REGOLE = 150;
const MAX_LEZIONI = 150;

type VoceChat = {
  chatId: string;
  messageId: number;
  testo: string;
  daBot?: boolean;
  mittente?: string | null;
  rispondeA?: number | null;
  scaricoId?: string | null;
};

/** Annota un messaggio. Ritorna false se c'era già (Telegram lo ha rimandato). */
export async function annota(v: VoceChat): Promise<boolean> {
  const r = await prisma.telegramChatLog.createMany({
    data: [{ ...v, testo: v.testo.slice(0, 4000) }],
    skipDuplicates: true,
  });
  return r.count > 0;
}

/** Annota un messaggio mandato dal bot (`risposta` = esito di inviaMessaggio). */
export async function annotaBot(
  chatId: string,
  risposta: unknown,
  html: string,
  opzioni: { rispondeA?: number; scaricoId?: string | null } = {},
): Promise<void> {
  const messageId = (risposta as { message_id?: number } | null)?.message_id;
  if (!messageId) return;
  const testo = html
    .replace(/<[^>]+>/g, "")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
  try {
    await annota({ chatId, messageId, testo, daBot: true, ...opzioni });
  } catch (e) {
    console.error("[telegram] memoria non salvata", e);
  }
}

/** Dimentica le chiacchiere più vecchie di sei mesi (regole e lezioni restano). */
export async function pulisciConversazione(): Promise<void> {
  await prisma.telegramChatLog.deleteMany({
    where: { createdAt: { lt: new Date(Date.now() - GIORNI_CONVERSAZIONE * 24 * 3600 * 1000) } },
  });
}

/** Salva una cosa imparata. Ripeterla la "rinfresca" invece di duplicarla. */
export async function impara(
  tx: Prisma.TransactionClient,
  tipo: "REGOLA" | "LEZIONE",
  testo: string,
  autore: string | null,
): Promise<void> {
  const t = testo.replace(/\s+/g, " ").trim().slice(0, 400);
  if (!t) return;
  await tx.telegramRicordo.upsert({
    where: { testo: t },
    create: { tipo, testo: t, autore },
    update: { autore, updatedAt: new Date() },
  });
}

/** Le cose imparate, dalla più vecchia alla più recente (a parità, vale l'ultima). */
export async function leggiRicordi() {
  const leggi = (tipo: string, take: number) =>
    prisma.telegramRicordo.findMany({ where: { tipo }, orderBy: { updatedAt: "desc" }, take });
  const [regole, lezioni] = await Promise.all([leggi("REGOLA", MAX_REGOLE), leggi("LEZIONE", MAX_LEZIONI)]);
  return { regole: regole.reverse(), lezioni: lezioni.reverse() };
}

/** Blocco di testo con le cose imparate, per le istruzioni all'AI. */
export async function ricordiPerAI(): Promise<string> {
  const { regole, lezioni } = await leggiRicordi();
  return (
    (regole.length ? `REGOLE DEL LOCALE dette dal gruppo (valgono come verità):\n${regole.map((r) => `- ${r.testo}`).join("\n")}\n\n` : "") +
    (lezioni.length ? `ERRORI GIÀ FATTI E CORRETTI DALLE PERSONE (non ripeterli):\n${lezioni.map((r) => `- ${r.testo}`).join("\n")}\n\n` : "")
  );
}
