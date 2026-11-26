// Svuota il magazzino e lo ripopola dall'inventario unico (prisma/dati/inventario-unico.json,
// ricavato da Piano_B_Inventario_Unico_Quantita.xlsx con categorie, fornitori e
// prezzi recuperati dal catalogo precedente).
//
// Cancella: articoli, movimenti, bolle, soprannomi (alias), memoria delle bolle.
// Conserva: utenti, impostazioni, gruppi Telegram attivati.
// FARE PRIMA UN BACKUP:  node prisma/backup.mjs backup.json
//
// Uso:  node prisma/importa-inventario.mjs [file.json] [--dry-run]
import { PrismaClient } from "@prisma/client";
import fs from "node:fs";

const file = process.argv.slice(2).find((a) => !a.startsWith("--")) ?? new URL("./dati/inventario-unico.json", import.meta.url);
const dry = process.argv.includes("--dry-run");
const righe = JSON.parse(fs.readFileSync(file, "utf8"));
if (!Array.isArray(righe) || righe.length < 100) throw new Error("File vuoto o troppo corto: non tocco il magazzino.");

const n = (v, d = 0) => (typeof v === "number" && Number.isFinite(v) ? v : d);
const s = (v, max) => (typeof v === "string" && v.trim() ? v.replace(/\s+/g, " ").trim().slice(0, max) : null);
const prodotti = righe
  .map((r) => ({
    prodotto: s(r.prodotto, 160),
    categoria: s(r.categoria, 40) ?? "CUCINA",
    tipologia: s(r.tipologia, 40),
    zona: s(r.zona, 60),
    fornitore: s(r.fornitore, 120),
    prezzoUnit: Math.max(0, n(r.prezzoUnit)),
    ivaRate: [0, 4, 5, 10, 22].includes(r.ivaRate) ? r.ivaRate : 22,
    quantita: Math.max(0, n(r.quantita)),
    unita: s(r.unita, 20),
    sogliaMin: Math.max(0, n(r.sogliaMin)),
  }))
  .filter((p) => p.prodotto);

const conta = {};
for (const p of prodotti) conta[p.categoria] = (conta[p.categoria] ?? 0) + 1;
console.log("Da importare:", prodotti.length, conta, "· con quantità:", prodotti.filter((p) => p.quantita > 0).length);
if (dry) process.exit(0);

const db = new PrismaClient();
const prima = await db.product.count();
await db.$transaction(
  async (tx) => {
    await tx.telegramRiga.updateMany({ data: { productId: null, movimentoId: null } });
    await tx.alias.deleteMany();
    await tx.abbinamentoBolla.deleteMany();
    await tx.movimento.deleteMany();
    await tx.product.deleteMany();
    await tx.invioBolla.deleteMany();
    await tx.bolla.deleteMany();
    for (let i = 0; i < prodotti.length; i += 500)
      await tx.product.createMany({ data: prodotti.slice(i, i + 500) });
  },
  { timeout: 180_000, maxWait: 20_000 },
);
console.log(`Magazzino svuotato (${prima} articoli prima) e ripopolato: ${await db.product.count()} articoli.`);
await db.$disconnect();
