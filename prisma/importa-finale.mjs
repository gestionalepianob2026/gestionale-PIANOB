// Svuota il magazzino e importa i prodotti già classificati (da FINALE_con_prezzi.xlsx).
// Uso:  node prisma/importa-finale.mjs <file.json> [--dry-run]
// Categorie: CUCINA, STRUZZICHERIA, CAFFETTERIA, BEVANDE, ALCOLICI, VINI, CARTOPLASTICA.
// La sottocategoria va nel campo "tipologia". Giacenze a 0 (il file non ha quantità).
import { PrismaClient } from "@prisma/client";
import fs from "node:fs";

const file = process.argv[2];
const dry = process.argv.includes("--dry-run");
if (!file) throw new Error("Manca il file JSON");
const righe = JSON.parse(fs.readFileSync(file, "utf8"));

const OK = new Set(["CUCINA", "STRUZZICHERIA", "CAFFETTERIA", "BEVANDE", "ALCOLICI", "VINI", "CARTOPLASTICA"]);
const pulisci = (s) =>
  String(s)
    .replace(/\s*\[[^\]]*\]\s*$/, "")
    .replace(/\s+/g, " ")
    .trim();

// Numero sicuro: "12,50" → 12.5; vuoto/non numerico → valore di riserva
// (un NaN finirebbe nel database e falserebbe tutti i totali).
const numero = (v, riserva) => {
  if (v == null || v === "") return riserva;
  const n = Number(String(v).replace(",", "."));
  return Number.isFinite(n) ? n : riserva;
};
// IVA come frazione (0.22) o già in percentuale (22).
const aliquota = (v) => {
  const n = numero(v, 0.22);
  return n > 1 ? Math.round(n * 10) / 10 : Math.round(n * 1000) / 10;
};

const prodotti = righe
  .filter((r) => OK.has(r.cat))
  .map((r) => ({
    prodotto: pulisci(r.nome),
    categoria: r.cat,
    tipologia: r.sub || null,
    fornitore: r.forn ? String(r.forn).trim() : null,
    prezzoUnit: Math.max(0, numero(r.net, 0)),
    ivaRate: aliquota(r.iva),
    quantita: Math.max(0, numero(r.qta, 0)),
    sogliaMin: 0,
  }))
  .filter((p) => p.prodotto.length > 1);

const conta = {};
for (const p of prodotti) conta[p.categoria] = (conta[p.categoria] ?? 0) + 1;
console.log("Da importare:", prodotti.length, conta);
if (dry) process.exit(0);
// Il magazzino viene svuotato: se il file non contiene articoli validi (es.
// categorie scritte in modo diverso) ci si ferma invece di cancellare tutto.
if (prodotti.length === 0) throw new Error("Nessun articolo valido nel file: magazzino NON toccato.");

const db = new PrismaClient();
const prima = await db.product.count();
await db.$transaction(
  async (tx) => {
    await tx.telegramRiga.updateMany({ data: { productId: null } });
    await tx.alias.deleteMany();
    await tx.movimento.deleteMany();
    await tx.product.deleteMany();
    await tx.product.createMany({ data: prodotti });
  },
  { timeout: 120000 },
);
console.log(`Magazzino svuotato (${prima} prodotti) e importati ${await db.product.count()}.`);
await db.$disconnect();
