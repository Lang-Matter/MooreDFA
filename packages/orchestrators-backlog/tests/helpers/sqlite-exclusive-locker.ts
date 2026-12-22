import { Database } from "bun:sqlite";
import fs from "node:fs";

const [dbPath, holdMsRaw, signalPath] = process.argv.slice(2);
if (!dbPath || !signalPath) {
  console.error("usage: sqlite-exclusive-locker.ts <dbPath> <holdMs> <signalPath>");
  process.exit(2);
}
const holdMs = Number.parseInt(holdMsRaw ?? "500", 10);
const db = new Database(dbPath, { readwrite: true, create: false });
db.exec("BEGIN EXCLUSIVE");
fs.writeFileSync(signalPath, "locked", "utf8");
setTimeout(() => {
  try {
    db.exec("ROLLBACK");
  } catch {}
  try {
    db.close();
  } catch {}
  process.exit(0);
}, holdMs);
