import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth";
import { prisma } from "@/lib/prisma";
import { codiceAttivazioneTelegram } from "@/lib/impostazioni";
import { telegramConfigurato } from "@/lib/telegram";
import { ImpostazioniClient } from "./impostazioni-client";

export const dynamic = "force-dynamic";

export default async function ImpostazioniPage() {
  const user = await getSession();
  if (!user || user.role !== "ADMIN") redirect("/");
  const [codice, gruppi, perChat, ultimi, righeStato] = await Promise.all([
    codiceAttivazioneTelegram(),
    prisma.telegramChat.findMany({ orderBy: { createdAt: "asc" } }),
    prisma.telegramMessaggio.groupBy({ by: ["chatId"], _count: { _all: true }, _max: { createdAt: true } }),
    prisma.telegramMessaggio.findMany({
      orderBy: { createdAt: "desc" },
      take: 25,
      include: { righe: { select: { stato: true, termine: true, qta: true } } },
    }),
    prisma.telegramRiga.groupBy({ by: ["stato"], _count: { _all: true } }),
  ]);
  const stat = new Map(perChat.map((c) => [c.chatId, c]));
  const titoli = new Map(gruppi.map((g) => [g.chatId, g.titolo]));
  return (
    <ImpostazioniClient
      nome={user.name}
      botConfigurato={telegramConfigurato()}
      codiceIniziale={codice}
      gruppiIniziali={gruppi.map((g) => ({
        id: g.id,
        chatId: g.chatId,
        titolo: g.titolo,
        createdAt: g.createdAt.toISOString(),
        messaggi: stat.get(g.chatId)?._count._all ?? 0,
        ultimoMessaggio: stat.get(g.chatId)?._max.createdAt?.toISOString() ?? null,
      }))}
      attivita={ultimi.map((m) => ({
        id: m.id,
        gruppo: titoli.get(m.chatId) ?? "gruppo non più attivo",
        mittente: m.mittente,
        testo: m.testo.slice(0, 200),
        annullato: m.annullato,
        createdAt: m.createdAt.toISOString(),
        scaricate: m.righe.filter((r) => r.stato === "APPLICATA").length,
        inAttesa: m.righe.filter((r) => r.stato === "IN_ATTESA").length,
        saltate: m.righe.filter((r) => r.stato === "SALTATA").length,
      }))}
      totaliRighe={Object.fromEntries(righeStato.map((r) => [r.stato, r._count._all]))}
    />
  );
}
