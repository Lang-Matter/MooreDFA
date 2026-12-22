import { BacklogStore } from "../../src/backlog-store.ts";
import { ReviewSettingsStore } from "../../src/review-settings-store.ts";

const [kind, dataDir, prefix, countRaw] = process.argv.slice(2);
if (!kind || !dataDir || !prefix) {
  console.error("usage: json-store-worker.ts <backlog|review> <dataDir> <prefix> <count>");
  process.exit(2);
}
const count = Number.parseInt(countRaw ?? "25", 10);

if (kind === "backlog") {
  const store = new BacklogStore(dataDir, [dataDir]);
  await Promise.all(
    Array.from({ length: count }, (_, idx) =>
      store.upsert({ title: `${prefix}-${idx}`, body: `body-${idx}` }),
    ),
  );
} else if (kind === "review") {
  const store = new ReviewSettingsStore(dataDir, [dataDir]);
  await Promise.all(
    Array.from({ length: count }, (_, idx) => {
      const scopeId = `${prefix}-0000-4000-8000-${idx.toString(16).padStart(12, "0")}`;
      return store.upsertScope({
        scopeType: "session",
        scopeId,
        patch: { notes: `${prefix}-${idx}` },
      });
    }),
  );
} else {
  console.error(`unknown kind: ${kind}`);
  process.exit(2);
}
