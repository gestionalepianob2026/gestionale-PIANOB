// Prodotti che il locale vuole tenere come UN SOLO articolo, qualunque sia il
// formato o la variante scritta su fatture e messaggi (es. tutta la Coca Cola:
// 33 cl, vetro, lattina, normale o zero → «Coca Cola»).
// Vale per le bolle (sito e Telegram) e per lo scarico dei consumi.

import { normalizzaTermine } from "@/lib/consumi";

export const UNIFICATI: { nome: string; riconosci: RegExp }[] = [
  // "coca cola", "coca-cola", "cocacola", "coca zero", "coke", "coca 33"…
  { nome: "Coca Cola", riconosci: /\bcoca\s*cola\b|\bcoca\b|\bcoke\b/ },
];

/** Nome dell'articolo unico a cui va questo testo, oppure null. */
export function articoloUnificato(testo: string | null | undefined): string | null {
  const t = normalizzaTermine(testo ?? "");
  if (!t) return null;
  for (const u of UNIFICATI) if (u.riconosci.test(t)) return u.nome;
  return null;
}

/** Trova in un elenco l'articolo unico (per nome, senza badare a maiuscole e trattini). */
export function trovaUnificato<T extends { prodotto: string }>(prodotti: T[], nome: string): T | undefined {
  const n = normalizzaTermine(nome);
  return prodotti.find((p) => normalizzaTermine(p.prodotto) === n);
}
