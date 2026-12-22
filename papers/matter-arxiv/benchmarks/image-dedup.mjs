import { Database } from "bun:sqlite";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { AutomatonDebuggerStore } from "../../../packages/debugger/debugger-service/src/nl-automaton-compiler.ts";
import { StateImageStore } from "../../../packages/debugger/debugger-service/src/state-image-store.ts";
import { collectEnvironment, finish } from "./lib.mjs";

const IMAGE_COUNTS = [1, 10, 50, 100];
const STEP_EVENTS = ["start", "next", "next", "next"];

function buildDefinition() {
  return {
    name: "Structured Moore Machine",
    machineKind: "moore",
    initialState: "Q1",
    states: [
      { id: "Q1", label: "Q1", kind: "initial", output: "0", description: "Automaton state Q1", breakpointTools: [] },
      { id: "Q2", label: "Q2", kind: "normal", output: "0", description: "Automaton state Q2", breakpointTools: [] },
      { id: "Q3", label: "Q3", kind: "gate", output: "pause:Bash", description: "Automaton state Q3", breakpointTools: ["Bash"] },
      { id: "Q4", label: "Q4", kind: "accept", output: "1", description: "Automaton state Q4", breakpointTools: [] },
    ],
    transitions: [
      { from: "Q1", to: "Q2", event: "start", breakpoint: false },
      { from: "Q2", to: "Q3", event: "next", breakpoint: false },
      { from: "Q3", to: "Q4", event: "next", breakpoint: false },
      { from: "Q4", to: "Q1", event: "next", breakpoint: false },
    ],
  };
}

function measureDatabase(db, dbPath) {
  db.exec("PRAGMA wal_checkpoint(TRUNCATE);");
  const pageSize = db.query("PRAGMA page_size").get().page_size;
  const pageCount = db.query("PRAGMA page_count").get().page_count;
  const dbBytes = pageSize * pageCount;
  const fileBytes = fs.existsSync(dbPath) ? fs.statSync(dbPath).size : 0;
  const walPath = `${dbPath}-wal`;
  const shmPath = `${dbPath}-shm`;
  const walBytes = fs.existsSync(walPath) ? fs.statSync(walPath).size : 0;
  const shmBytes = fs.existsSync(shmPath) ? fs.statSync(shmPath).size : 0;

  const stateImages = db
    .query(
      `SELECT COUNT(*) AS imageRows,
              COALESCE(SUM(size_bytes), 0) AS logicalLayerBytes,
              COALESCE(SUM(length(manifest_json)), 0) AS manifestJsonBytes,
              COALESCE(SUM(length(automaton_json)), 0) AS automatonJsonBytes,
              COALESCE(SUM(length(frames_json)), 0) AS framesJsonBytes
       FROM state_images`,
    )
    .get();
  const layerRows = db
    .query(
      `SELECT kind, COUNT(*) AS rows, COALESCE(SUM(size_bytes), 0) AS contentBytes
       FROM state_image_layers
       GROUP BY kind
       ORDER BY kind`,
    )
    .all();
  const layerTotals = db
    .query("SELECT COUNT(*) AS rows, COALESCE(SUM(size_bytes), 0) AS contentBytes FROM state_image_layers")
    .get();
  const configDigestCount = db
    .query("SELECT COUNT(DISTINCT layer_digest) AS count FROM state_image_layers WHERE kind = 'config'")
    .get().count;

  return {
    pageSize,
    pageCount,
    dbBytes,
    fileBytes,
    walBytes,
    shmBytes,
    totalFilesystemBytes: fileBytes + walBytes + shmBytes,
    stateImages: {
      rows: stateImages.imageRows,
      logicalLayerBytes: stateImages.logicalLayerBytes,
      manifestJsonBytes: stateImages.manifestJsonBytes,
      automatonJsonBytes: stateImages.automatonJsonBytes,
      framesJsonBytes: stateImages.framesJsonBytes,
    },
    layers: {
      rows: layerTotals.rows,
      contentBytes: layerTotals.contentBytes,
      byKind: Object.fromEntries(layerRows.map((row) => [row.kind, { rows: row.rows, contentBytes: row.contentBytes }])),
      distinctConfigDigests: configDigestCount,
    },
  };
}

function measureCount(count) {
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "matter-bench-image-"));
  const dbPath = path.join(tempDir, "state-images.sqlite");
  const db = new Database(dbPath);
  try {
    db.exec("PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;");
    const store = new AutomatonDebuggerStore(db);
    const images = new StateImageStore(db);
    const automaton = store.compileStructuredAndSave(buildDefinition());
    const baseline = measureDatabase(db, dbPath);

    const createdImageIds = [];
    let allCreated = true;
    let allDistinct = true;
    for (let index = 0; index < count; index += 1) {
      const event = STEP_EVENTS[index % STEP_EVENTS.length];
      store.step(automaton.automatonId, { event });
      const { image, created } = images.createImage(store, automaton.automatonId, {
        note: `benchmark checkpoint ${index + 1}`,
      });
      if (!created) allCreated = false;
      createdImageIds.push(image.imageId);
    }
    allDistinct = new Set(createdImageIds).size === count;

    const duplicateResult = images.createImage(store, automaton.automatonId, {
      note: "duplicate creation probe",
    });
    const duplicateCreateReturnedCreatedFalse = duplicateResult.created === false;

    const listed = images.listImages(Math.max(100, count));
    const allConfigDigestsShared = new Set(
      listed.map((entry) => entry.layers.find((layer) => layer.kind === "config")?.digest ?? ""),
    ).size === 1;
    const firstImageId = createdImageIds[0];
    const lastImageId = createdImageIds[createdImageIds.length - 1];
    const firstInspect = firstImageId ? images.inspectImage(firstImageId) : null;
    const lastInspect = lastImageId ? images.inspectImage(lastImageId) : null;
    const allInspectedVerified = Boolean(firstInspect?.verified) && Boolean(lastInspect?.verified);

    const final = measureDatabase(db, dbPath);
    const naiveConfigLayerBytes = listed.reduce(
      (sum, entry) => sum + (entry.layers.find((layer) => layer.kind === "config")?.sizeBytes ?? 0),
      0,
    );
    const naiveAllLayerBytes = listed.reduce((sum, entry) => sum + entry.sizeBytes, 0);
    const storedConfigLayerBytes = final.layers.byKind.config?.contentBytes ?? 0;
    const storedUniqueLayerBytes = final.layers.contentBytes;
    const configSavingsBytes = naiveConfigLayerBytes - storedConfigLayerBytes;
    const allLayerSavingsBytes = naiveAllLayerBytes - storedUniqueLayerBytes;
    const uniqueStateLayerDigests = new Set(
      listed.map((entry) => entry.layers.find((layer) => layer.kind === "state")?.digest ?? ""),
    ).size;
    const uniqueFramesLayerDigests = new Set(
      listed.map((entry) => entry.layers.find((layer) => layer.kind === "frames")?.digest ?? ""),
    ).size;

    return {
      imagesPerMachine: count,
      baseline,
      final,
      deltaDbBytes: final.dbBytes - baseline.dbBytes,
      dbBytesPerImage: final.dbBytes / count,
      deltaBytesPerImage: (final.dbBytes - baseline.dbBytes) / count,
      allImagesCreatedDistinct: allCreated && allDistinct,
      listedImageCount: listed.length,
      duplicateCreateReturnedCreatedFalse,
      allConfigDigestsShared,
      distinctConfigDigests: final.layers.distinctConfigDigests,
      uniqueStateLayerDigests,
      uniqueFramesLayerDigests,
      allInspectedVerified,
      layerDeduplication: {
        naiveConfigLayerBytes,
        storedConfigLayerBytes,
        configSavingsBytes,
        configSavingsFractionOfNaiveConfig: naiveConfigLayerBytes === 0 ? 0 : configSavingsBytes / naiveConfigLayerBytes,
        naiveAllLayerBytes,
        storedUniqueLayerBytes,
        allLayerSavingsBytes,
        allLayerSavingsFractionOfNaiveLayers: naiveAllLayerBytes === 0 ? 0 : allLayerSavingsBytes / naiveAllLayerBytes,
        storedLayerTableContentBytes: storedUniqueLayerBytes,
        stateImagesMetadataJsonBytes:
          final.stateImages.manifestJsonBytes + final.stateImages.automatonJsonBytes + final.stateImages.framesJsonBytes,
      },
    };
  } finally {
    try {
      db.close(false);
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  }
}

export async function run() {
  const points = [];
  for (const count of IMAGE_COUNTS) points.push(measureCount(count));

  const allOk = points.every(
    (point) =>
      point.allImagesCreatedDistinct &&
      point.duplicateCreateReturnedCreatedFalse &&
      point.allConfigDigestsShared &&
      point.distinctConfigDigests === 1 &&
      point.allInspectedVerified &&
      point.listedImageCount === point.imagesPerMachine,
  );
  const hundred = points.find((point) => point.imagesPerMachine === 100);
  const result = {
    id: "M-IMAGE-DEDUP",
    title: "SQLite byte footprint across 1/10/50/100 State Images per machine with config-layer deduplication",
    status: "measured",
    ok: allOk,
    environment: collectEnvironment(),
    protocol: {
      implementation:
        "Real bun:sqlite SQLite file DB shared by AutomatonDebuggerStore and StateImageStore (same shared-connection pattern as packages/debugger/debugger-service/server.ts), temporary directory per image count.",
      machine: "4-state Structured Moore Machine (Q1 initial -> Q2 -> Q3 gate with Bash breakpoint tool -> Q4 accept -> Q1) stepped once per image to create distinct state/frames layers while keeping the config layer constant.",
      imageCounts: IMAGE_COUNTS,
      dbMeasurement:
        "PRAGMA wal_checkpoint(TRUNCATE) before PRAGMA page_size * PRAGMA page_count; file and sidecar sizes from fs.statSync; baseline measured after schema + automaton compilation and before any images.",
      assertions:
        "Every createImage returns created=true with a distinct imageId; a repeat createImage returns created=false; all images share one config layer digest; first and last images pass inspectImage verification.",
    },
    points,
    summary: {
      maxImagesPerMachine: 100,
      allOk,
      hundredImageConfigLayer: hundred
        ? {
            distinctConfigDigests: hundred.distinctConfigDigests,
            naiveConfigLayerBytes: hundred.layerDeduplication.naiveConfigLayerBytes,
            storedConfigLayerBytes: hundred.layerDeduplication.storedConfigLayerBytes,
            configSavingsBytes: hundred.layerDeduplication.configSavingsBytes,
            finalDbBytes: hundred.final.dbBytes,
            dbBytesPerImage: hundred.dbBytesPerImage,
          }
        : null,
    },
    caveats: [
      "SQLite page allocation means the 1-image delta over baseline can be zero even though image/layer rows exist; report both total dbBytes and baseline delta.",
      "Only state_image_layers rows are content-addressed/deduplicated; each state_images row still stores manifest_json, automaton_json, and full frames_json, so total DB bytes grow with frames and are dominated by per-image metadata/frames JSON at 50-100 images.",
      "Frames_json length grows with step count because each image snapshots all frames up to that step; this reflects the current StateImageStore schema and is not corrected by config-layer deduplication.",
    ],
  };
  return result;
}

if (import.meta.main) {
  await finish(await run());
}
