// Operazioni di magazzino usate dal bot Telegram: un movimento, il suo contrario
// e la memoria dei soprannomi. Sempre dentro una transazione, con la giacenza
// già bloccata da `bloccaGiacenze`.

import type { Movimento, Prisma } from "@prisma/client";
import { normalizzaTermine, pulisciTermine } from "@/lib/consumi";

type Tx = Prisma.TransactionClient;
export type TipoMovimento = "SCARICO" | "CARICO" | "RETTIFICA";
export type EsitoMovimento = { id: string; qtaPrima: number; qtaDopo: number };

/** Stato della riga Telegram per ogni tipo di movimento. */
export const STATO_RIGA: Record<TipoMovimento, string> = {
  SCARICO: "APPLICATA",
  CARICO: "CARICATA",
  RETTIFICA: "CONTATA",
};
/** Stati di una riga che ha toccato il magazzino. */
export const STATI_FATTI = Object.values(STATO_RIGA);

const arrotonda = (n: number) => Math.round(n * 1000) / 1000;

/** Esegue un movimento. Per RETTIFICA `qta` è la giacenza contata. */
export async function muovi(
  tx: Tx,
  giac: Map<string, number>,
  productId: string,
  tipo: TipoMovimento,
  qta: number,
  note: string,
): Promise<EsitoMovimento> {
  const qtaPrima = giac.get(productId) ?? 0;
  const qtaDopo = arrotonda(
    tipo === "SCARICO" ? Math.max(0, qtaPrima - qta) : tipo === "CARICO" ? qtaPrima + qta : qta,
  );
  const quantita = tipo === "RETTIFICA" ? arrotonda(Math.abs(qtaDopo - qtaPrima)) : qta;
  const mov = await tx.movimento.create({
    data: { productId, tipo, quantita, qtaPrima, qtaDopo, note },
    select: { id: true },
  });
  await tx.product.update({ where: { id: productId }, data: { quantita: qtaDopo } });
  giac.set(productId, qtaDopo);
  return { id: mov.id, qtaPrima, qtaDopo };
}

/**
 * Disfa un movimento e lo cancella. Si restituisce solo ciò che era stato
 * davvero spostato (la giacenza non scende sotto 0). Se dopo c'è stato un
 * conteggio fisico, quello resta la verità: la giacenza non si tocca.
 */
export async function disfa(tx: Tx, giac: Map<string, number>, mov: Movimento): Promise<void> {
  const contatoDopo = await tx.movimento.count({
    where: { productId: mov.productId, tipo: "RETTIFICA", createdAt: { gt: mov.createdAt } },
  });
  const prima = giac.get(mov.productId);
  if (prima !== undefined && contatoDopo === 0) {
    const dopo = arrotonda(Math.max(0, prima + mov.qtaPrima - mov.qtaDopo));
    await tx.product.update({ where: { id: mov.productId }, data: { quantita: dopo } });
    giac.set(mov.productId, dopo);
  }
  await tx.movimento.delete({ where: { id: mov.id } });
}

/**
 * Impara un soprannome. Si memorizza senza la parola d'imballo: "bt aperol"
 * vale anche per "aperol".
 */
export async function imparaSoprannome(tx: Tx, scritto: string, productId: string): Promise<string | null> {
  const termine = normalizzaTermine(pulisciTermine(scritto).pulito);
  if (!termine || termine.length > 80) return null;
  await tx.alias.upsert({
    where: { termine },
    create: { termine, productId },
    update: { productId, usi: { increment: 1 } },
  });
  return termine;
}
