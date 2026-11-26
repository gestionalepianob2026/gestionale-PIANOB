// Copia di sicurezza completa del database in un file JSON.
// Uso:  node prisma/backup.mjs <file.json>
import { PrismaClient } from "@prisma/client";
import fs from "node:fs";

const file = process.argv[2] ?? `backup-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-")}.json`;
const db = new PrismaClient();
const tabelle = ["user", "product", "alias", "abbinamentoBolla", "bolla", "invioBolla", "movimento", "impostazione", "telegramChat", "telegramMessaggio", "telegramRiga"];
const out = { creato: new Date().toISOString() };
for (const t of tabelle) {
  try {
    out[t] = await db[t].findMany();
  } catch (e) {
    out[t] = { errore: String(e.message ?? e).slice(0, 200) };
  }
}
fs.writeFileSync(file, JSON.stringify(out));
console.log(`Backup in ${file}:`, Object.fromEntries(tabelle.map((t) => [t, Array.isArray(out[t]) ? out[t].length : "errore"])));
await db.$disconnect();
