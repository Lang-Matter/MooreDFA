import { atomicWriteJson } from "../../opencode/lib/store.ts";

const [filePath, writer, countRaw] = process.argv.slice(2);
if (!filePath || !writer) {
  console.error("usage: store-worker.ts <filePath> <writer> <count>");
  process.exit(2);
}
const count = Number.parseInt(countRaw ?? "25", 10);
for (let idx = 0; idx < count; idx++) {
  atomicWriteJson(filePath, { writer, seq: idx });
}
