import { Database } from "bun:sqlite";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { AutomatonDebuggerStore, AutomatonStepFrame, CompiledAutomaton } from "./nl-automaton-compiler.ts";
import { LABEL_COMPACTNESS_BUDGETS, compactShortLabel } from "../../../core-model/src/index.ts";

export interface StateImageLayerDigest {
  kind: "config" | "state" | "frames";
  digest: string;
  sizeBytes: number;
}

export interface StateImageManifest {
  schema: 1;
  imageId: string;
  digest: string;
  automatonId: string;
  automatonName: string;
  currentState: string;
  stepCount: number;
  frozen: boolean;
  source: string;
  parentImageId: string | null;
  note: string;
  createdAt: string;
  layers: StateImageLayerDigest[];
}

export interface StateImageRecord {
  imageId: string;
  digest: string;
  automatonId: string;
  automatonName: string;
  shortLabel: string;
  badgeCode: string;
  currentState: string;
  stepCount: number;
  frozen: boolean;
  source: string;
  parentImageId: string | null;
  note: string;
  createdAt: string;
  sizeBytes: number;
  manifest: StateImageManifest;
  automaton: CompiledAutomaton;
  frames: AutomatonStepFrame[];
}

export interface StateImageSummary {
  imageId: string;
  digest: string;
  automatonId: string;
  automatonName: string;
  shortLabel: string;
  badgeCode: string;
  currentState: string;
  stepCount: number;
  frozen: boolean;
  source: string;
  parentImageId: string | null;
  note: string;
  createdAt: string;
  sizeBytes: number;
  layers: StateImageLayerDigest[];
}

export interface StateImageExport {
  schema: 1;
  imageId: string;
  digest: string;
  manifest: StateImageManifest;
  automaton: CompiledAutomaton;
  frames: AutomatonStepFrame[];
}

interface BuiltImageContent {
  config: {
    name: string;
    sourceNaturalLanguage: string;
    initialState: string;
    acceptStates: string[];
    states: CompiledAutomaton["states"];
    transitions: CompiledAutomaton["transitions"];
    mermaid: string;
    liveness: CompiledAutomaton["liveness"];
  };
  state: { currentState: string; stepCount: number; frozen: boolean };
  frames: AutomatonStepFrame[];
}

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      out[key] = canonical((value as Record<string, unknown>)[key]);
    }
    return out;
  }
  return value;
}

function sha256Hex(value: unknown): string {
  return crypto.createHash("sha256").update(JSON.stringify(canonical(value))).digest("hex");
}

function buildLayers(
  automaton: CompiledAutomaton,
  frames: AutomatonStepFrame[],
): { content: BuiltImageContent; layers: StateImageLayerDigest[]; digest: string; imageId: string } {
  const content: BuiltImageContent = {
    config: {
      name: automaton.name,
      sourceNaturalLanguage: automaton.sourceNaturalLanguage,
      initialState: automaton.initialState,
      acceptStates: automaton.acceptStates,
      states: automaton.states,
      transitions: automaton.transitions,
      mermaid: automaton.mermaid,
      liveness: automaton.liveness,
    },
    state: {
      currentState: automaton.currentState,
      stepCount: automaton.stepCount,
      frozen: Boolean(automaton.frozen),
    },
    frames: [...frames].sort((a, b) => a.stepIndex - b.stepIndex),
  };
  const layers: StateImageLayerDigest[] = [
    {
      kind: "config",
      digest: `sha256:${sha256Hex({ kind: "config", content: content.config })}`,
      sizeBytes: Buffer.byteLength(JSON.stringify(canonical(content.config))),
    },
    {
      kind: "state",
      digest: `sha256:${sha256Hex({ kind: "state", content: content.state })}`,
      sizeBytes: Buffer.byteLength(JSON.stringify(canonical(content.state))),
    },
    {
      kind: "frames",
      digest: `sha256:${sha256Hex({ kind: "frames", content: content.frames })}`,
      sizeBytes: Buffer.byteLength(JSON.stringify(canonical(content.frames))),
    },
  ];
  const digest = `sha256:${sha256Hex({ layers: layers.map((layer) => layer.digest) })}`;
  const imageId = `img-${digest.slice("sha256:".length, "sha256:".length + 12)}`;
  return { content, layers, digest, imageId };
}

function escapeLikePattern(value: string): string {
  return value.replace(/[\\%_]/g, "\\$&");
}

function safeJsonParse<T>(raw: unknown): { ok: true; value: T } | { ok: false } {
  if (typeof raw !== "string") return { ok: false };
  try {
    return { ok: true, value: JSON.parse(raw) as T };
  } catch {
    return { ok: false };
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

const DANGEROUS_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const MAX_IMPORT_FRAMES = 50_000;
const MAX_IMPORT_STATES = 2_000;
const MAX_IMPORT_TRANSITIONS = 10_000;
const DIGEST_RE = /^sha256:[0-9a-f]{64}$/;
const IMAGE_ID_RE = /^img-[0-9a-f]{12}$/;
const HEX_PREFIX_RE = /^[0-9a-f]{4,64}$/i;
const IMAGE_HEX_PREFIX_RE = /^[0-9a-f]{4,12}$/i;

function hasDangerousKeys(value: unknown, seen = new Set<object>(), depth = 0): boolean {
  if (depth > 32) return true;
  if (!value || typeof value !== "object") return false;
  if (seen.has(value as object)) return true;
  seen.add(value as object);
  if (Array.isArray(value)) {
    for (const item of value) {
      if (hasDangerousKeys(item, seen, depth + 1)) return true;
    }
  } else {
    for (const key of Object.keys(value as Record<string, unknown>)) {
      if (DANGEROUS_KEYS.has(key)) return true;
      if (hasDangerousKeys((value as Record<string, unknown>)[key], seen, depth + 1)) return true;
    }
  }
  seen.delete(value as object);
  return false;
}

function clampImageLimit(limit: number, fallback = 100, max = 500): number {
  if (!Number.isFinite(limit) || limit < 1) return fallback;
  return Math.min(max, Math.floor(limit));
}

function validateImportedPayload(payload: unknown): { automaton: CompiledAutomaton; frames: AutomatonStepFrame[] } {
  if (!isPlainObject(payload)) {
    throw new Error("Image payload must be a JSON object");
  }
  if (hasDangerousKeys(payload)) {
    throw new Error("Image payload contains forbidden prototype keys");
  }
  if (payload.schema !== undefined && payload.schema !== 1) {
    throw new Error(`Unsupported image schema "${String(payload.schema)}" (expected 1)`);
  }
  if (payload.manifest !== undefined && !isPlainObject(payload.manifest)) {
    throw new Error("Image payload manifest must be an object");
  }
  if (payload.digest !== undefined && (typeof payload.digest !== "string" || !DIGEST_RE.test(payload.digest))) {
    throw new Error("Image payload digest must match sha256:<64 hex>");
  }
  if (payload.imageId !== undefined && (typeof payload.imageId !== "string" || !IMAGE_ID_RE.test(payload.imageId))) {
    throw new Error("Image payload imageId must match img-<12 hex>");
  }
  if (!isPlainObject(payload.automaton) || !Array.isArray(payload.frames)) {
    throw new Error("Image payload requires automaton and frames");
  }
  const aut = payload.automaton;
  for (const field of ["automatonId", "name", "initialState", "currentState"] as const) {
    if (typeof aut[field] !== "string" || !String(aut[field]).trim()) {
      throw new Error(`Image automaton.${field} must be a non-empty string`);
    }
  }
  if (typeof aut.sourceNaturalLanguage !== "string") {
    throw new Error("Image automaton.sourceNaturalLanguage must be a string");
  }
  if (typeof aut.mermaid !== "string") {
    throw new Error("Image automaton.mermaid must be a string");
  }
  if (!isPlainObject(aut.liveness)) {
    throw new Error("Image automaton.liveness must be an object");
  }
  if (typeof aut.stepCount !== "number" || !Number.isInteger(aut.stepCount) || aut.stepCount < 0) {
    throw new Error("Image automaton.stepCount must be a non-negative integer");
  }
  if (!Array.isArray(aut.acceptStates) || !aut.acceptStates.every((s) => typeof s === "string")) {
    throw new Error("Image automaton.acceptStates must be an array of strings");
  }
  if (!Array.isArray(aut.states) || aut.states.length === 0 || aut.states.length > MAX_IMPORT_STATES) {
    throw new Error(`Image automaton.states must contain 1..${MAX_IMPORT_STATES} state objects`);
  }
  const normalizedStates = aut.states.map((state) => {
    if (
      !isPlainObject(state) ||
      typeof state.id !== "string" ||
      !state.id.trim() ||
      typeof state.kind !== "string" ||
      typeof state.output !== "string"
    ) {
      throw new Error("Each image state must be an object with string id, kind, and output");
    }
    if (state.breakpointTools !== undefined) {
      if (!Array.isArray(state.breakpointTools) || !state.breakpointTools.every((t) => typeof t === "string")) {
        throw new Error(`Image state "${state.id}" breakpointTools must be an array of strings`);
      }
      return { ...state, breakpointTools: [...state.breakpointTools] };
    }
    return { ...state, breakpointTools: [] as string[] };
  });
  if (!Array.isArray(aut.transitions) || aut.transitions.length > MAX_IMPORT_TRANSITIONS) {
    throw new Error(`Image automaton.transitions must be an array of at most ${MAX_IMPORT_TRANSITIONS} entries`);
  }
  for (const tr of aut.transitions) {
    if (
      !isPlainObject(tr) ||
      typeof tr.from !== "string" ||
      typeof tr.to !== "string" ||
      typeof tr.event !== "string"
    ) {
      throw new Error("Each image transition must be an object with string from, to, and event");
    }
  }
  if (payload.frames.length > MAX_IMPORT_FRAMES) {
    throw new Error(`Image frames exceeds maximum of ${MAX_IMPORT_FRAMES} entries`);
  }
  for (const frame of payload.frames) {
    if (
      !isPlainObject(frame) ||
      typeof frame.stepIndex !== "number" ||
      !Number.isInteger(frame.stepIndex) ||
      frame.stepIndex < 0 ||
      typeof frame.fromState !== "string" ||
      typeof frame.toState !== "string" ||
      typeof frame.event !== "string" ||
      typeof frame.timestamp !== "string" ||
      !frame.timestamp.trim()
    ) {
      throw new Error("Each image frame must have integer stepIndex and non-empty string fromState, toState, event, timestamp");
    }
  }
  return {
    automaton: { ...aut, states: normalizedStates } as unknown as CompiledAutomaton,
    frames: payload.frames as unknown as AutomatonStepFrame[],
  };
}

export class StateImageStore {
  private db: Database;
  private ownsDb: boolean;

  constructor(source: Database | string) {
    this.ownsDb = typeof source === "string";
    if (typeof source === "string") {
      if (source !== ":memory:") {
        fs.mkdirSync(path.dirname(source), { recursive: true });
      }
      this.db = new Database(source);
      this.db.exec("PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;");
    } else {
      this.db = source;
    }
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS state_images (
        image_id TEXT PRIMARY KEY,
        digest TEXT NOT NULL UNIQUE,
        automaton_id TEXT NOT NULL,
        automaton_name TEXT NOT NULL,
        current_state TEXT NOT NULL,
        step_count INTEGER NOT NULL,
        frozen INTEGER NOT NULL,
        source TEXT NOT NULL,
        parent_image_id TEXT,
        note TEXT NOT NULL,
        created_at TEXT NOT NULL,
        size_bytes INTEGER NOT NULL,
        manifest_json TEXT NOT NULL,
        automaton_json TEXT NOT NULL,
        frames_json TEXT NOT NULL
      );
    `);
  }

  private rowToRecord(r: any): StateImageRecord | null {
    const manifest = safeJsonParse<StateImageManifest>(r.manifest_json);
    const automaton = safeJsonParse<CompiledAutomaton>(r.automaton_json);
    const frames = safeJsonParse<AutomatonStepFrame[]>(r.frames_json);
    if (!manifest.ok || !automaton.ok || !frames.ok) return null;
    if (!isPlainObject(manifest.value) || !isPlainObject(automaton.value) || !Array.isArray(frames.value)) {
      return null;
    }
    return {
      imageId: r.image_id,
      digest: r.digest,
      automatonId: r.automaton_id,
      automatonName: r.automaton_name,
      shortLabel: compactShortLabel(r.automaton_name || r.image_id, LABEL_COMPACTNESS_BUDGETS.shortLabelMaxLen),
      badgeCode: compactShortLabel(r.current_state || r.automaton_name || r.image_id, LABEL_COMPACTNESS_BUDGETS.badgeCodeMaxLen),
      currentState: r.current_state,
      stepCount: r.step_count,
      frozen: Boolean(r.frozen),
      source: r.source,
      parentImageId: r.parent_image_id ?? null,
      note: r.note,
      createdAt: r.created_at,
      sizeBytes: r.size_bytes,
      manifest: manifest.value,
      automaton: automaton.value,
      frames: frames.value,
    };
  }

  private rowToSummary(r: any): StateImageSummary | null {
    const parsed = safeJsonParse<StateImageManifest>(r.manifest_json);
    if (!parsed.ok || !isPlainObject(parsed.value)) return null;
    return {
      imageId: r.image_id,
      digest: r.digest,
      automatonId: r.automaton_id,
      automatonName: r.automaton_name,
      shortLabel: compactShortLabel(r.automaton_name || r.image_id, LABEL_COMPACTNESS_BUDGETS.shortLabelMaxLen),
      badgeCode: compactShortLabel(r.current_state || r.automaton_name || r.image_id, LABEL_COMPACTNESS_BUDGETS.badgeCodeMaxLen),
      currentState: r.current_state,
      stepCount: r.step_count,
      frozen: Boolean(r.frozen),
      source: r.source,
      parentImageId: r.parent_image_id ?? null,
      note: r.note,
      createdAt: r.created_at,
      sizeBytes: r.size_bytes,
      layers: Array.isArray(parsed.value.layers) ? parsed.value.layers : [],
    };
  }

  private persistImage(record: StateImageRecord): { created: boolean; storedImageId: string } {
    const tx = this.db.transaction(() => {
      const existingByDigest = this.db
        .query("SELECT image_id, digest FROM state_images WHERE digest = ?1")
        .get(record.digest) as { image_id: string; digest: string } | null;
      if (existingByDigest) {
        return { created: false, storedImageId: existingByDigest.image_id };
      }
      const existingById = this.db
        .query("SELECT image_id, digest FROM state_images WHERE image_id = ?1")
        .get(record.imageId) as { image_id: string; digest: string } | null;
      if (existingById && existingById.digest !== record.digest) {
        throw new Error(
          `Image ID collision detected for ${record.imageId} (existing digest ${existingById.digest}, new digest ${record.digest})`,
        );
      }
      this.db
        .query(
          `INSERT INTO state_images
           (image_id, digest, automaton_id, automaton_name, current_state, step_count, frozen, source, parent_image_id, note, created_at, size_bytes, manifest_json, automaton_json, frames_json)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15)`,
        )
        .run(
          record.imageId,
          record.digest,
          record.automatonId,
          record.automatonName,
          record.currentState,
          record.stepCount,
          record.frozen ? 1 : 0,
          record.source,
          record.parentImageId,
          record.note,
          record.createdAt,
          record.sizeBytes,
          JSON.stringify(record.manifest),
          JSON.stringify(record.automaton),
          JSON.stringify(record.frames),
        );
      return { created: true, storedImageId: record.imageId };
    });
    return tx.immediate();
  }

  createImage(
    store: AutomatonDebuggerStore,
    automatonId: string,
    opts?: { note?: string; parentImageId?: string | null; source?: string },
  ): { image: StateImageRecord; created: boolean } {
    const automaton = store.getAutomaton(automatonId);
    if (!automaton) throw new Error(`Automaton ${automatonId} not found`);
    const frames = store.listAllFrames(automatonId);
    const built = buildLayers(automaton, frames);
    const now = new Date().toISOString();
    const manifest: StateImageManifest = {
      schema: 1,
      imageId: built.imageId,
      digest: built.digest,
      automatonId: automaton.automatonId,
      automatonName: automaton.name,
      currentState: automaton.currentState,
      stepCount: automaton.stepCount,
      frozen: Boolean(automaton.frozen),
      source: opts?.source?.trim() || "live-automaton",
      parentImageId: opts?.parentImageId ?? null,
      note: opts?.note?.trim() || `State image at ${automaton.currentState} (step ${automaton.stepCount})`,
      createdAt: now,
      layers: built.layers,
    };
    const sizeBytes = built.layers.reduce((sum, layer) => sum + layer.sizeBytes, 0);
    const record: StateImageRecord = {
      imageId: built.imageId,
      digest: built.digest,
      automatonId: automaton.automatonId,
      automatonName: automaton.name,
      shortLabel: compactShortLabel(automaton.name || built.imageId, LABEL_COMPACTNESS_BUDGETS.shortLabelMaxLen),
      badgeCode: compactShortLabel(automaton.currentState || automaton.name || built.imageId, LABEL_COMPACTNESS_BUDGETS.badgeCodeMaxLen),
      currentState: automaton.currentState,
      stepCount: automaton.stepCount,
      frozen: Boolean(automaton.frozen),
      source: manifest.source,
      parentImageId: manifest.parentImageId,
      note: manifest.note,
      createdAt: now,
      sizeBytes,
      manifest,
      automaton,
      frames,
    };
    const persisted = this.persistImage(record);
    const stored = this.getImage(persisted.storedImageId);
    if (!stored) {
      throw new Error(`State image ${persisted.storedImageId} could not be read back after persistence`);
    }
    return { image: stored, created: persisted.created };
  }

  listImages(limit = 100): StateImageSummary[] {
    const safeLimit = clampImageLimit(limit, 100, 500);
    const rows = this.db
      .query("SELECT * FROM state_images ORDER BY created_at DESC, rowid DESC LIMIT ?1")
      .all(safeLimit) as any[];
    const summaries: StateImageSummary[] = [];
    for (const row of rows) {
      const summary = this.rowToSummary(row);
      if (summary) summaries.push(summary);
    }
    return summaries;
  }

  getImage(ref: string): StateImageRecord | null {
    const raw = String(ref ?? "").trim();
    if (!raw) return null;
    const exact = this.db.query("SELECT * FROM state_images WHERE image_id = ?1 OR digest = ?1").get(raw) as any;
    if (exact) return this.rowToRecord(exact);
    if (raw.startsWith("sha256:")) {
      const hex = raw.slice("sha256:".length);
      if (!HEX_PREFIX_RE.test(hex)) return null;
      const pattern = `sha256:${escapeLikePattern(hex.toLowerCase())}%`;
      const row = this.db
        .query("SELECT * FROM state_images WHERE digest LIKE ?1 ESCAPE '\\' ORDER BY created_at DESC, rowid DESC LIMIT 1")
        .get(pattern) as any;
      return row ? this.rowToRecord(row) : null;
    }
    if (raw.startsWith("img-")) {
      const hex = raw.slice("img-".length);
      if (!IMAGE_HEX_PREFIX_RE.test(hex)) return null;
      const pattern = `img-${escapeLikePattern(hex.toLowerCase())}%`;
      const row = this.db
        .query("SELECT * FROM state_images WHERE image_id LIKE ?1 ESCAPE '\\' ORDER BY created_at DESC, rowid DESC LIMIT 1")
        .get(pattern) as any;
      return row ? this.rowToRecord(row) : null;
    }
    return null;
  }

  inspectImage(ref: string): {
    image: StateImageRecord;
    verified: boolean;
    computedDigest: string;
    declaredDigest: string;
    layerCount: number;
    sizeBytes: number;
  } {
    const record = this.getImage(ref);
    if (!record) throw new Error(`Image ${ref} not found`);
    const built = buildLayers(record.automaton, record.frames);
    const declared = record.manifest.digest;
    return {
      image: record,
      verified: built.digest === declared && built.layers.every((layer, index) => layer.digest === record.manifest.layers[index]?.digest),
      computedDigest: built.digest,
      declaredDigest: declared,
      layerCount: record.manifest.layers.length,
      sizeBytes: record.sizeBytes,
    };
  }

  exportImage(ref: string): StateImageExport {
    const record = this.getImage(ref);
    if (!record) throw new Error(`Image ${ref} not found`);
    return {
      schema: 1,
      imageId: record.imageId,
      digest: record.digest,
      manifest: record.manifest,
      automaton: record.automaton,
      frames: record.frames,
    };
  }

  importImage(payload: Partial<StateImageExport>): { image: StateImageRecord; created: boolean } {
    const { automaton, frames } = validateImportedPayload(payload);
    const built = buildLayers(automaton, frames);
    const declaredDigest = payload.digest || payload.manifest?.digest || built.digest;
    if (declaredDigest !== built.digest) {
      throw new Error(`Image digest mismatch: declared ${declaredDigest}, computed ${built.digest}`);
    }
    if (payload.imageId && payload.imageId !== built.imageId) {
      throw new Error(`Image id mismatch: declared ${payload.imageId}, computed ${built.imageId}`);
    }
    const now = new Date().toISOString();
    const manifest: StateImageManifest = {
      schema: 1,
      imageId: built.imageId,
      digest: built.digest,
      automatonId: automaton.automatonId,
      automatonName: automaton.name,
      currentState: automaton.currentState,
      stepCount: automaton.stepCount,
      frozen: Boolean(automaton.frozen),
      source: typeof payload.manifest?.source === "string" && payload.manifest.source.trim()
        ? payload.manifest.source.trim()
        : "imported",
      parentImageId: typeof payload.manifest?.parentImageId === "string" ? payload.manifest.parentImageId : null,
      note: typeof payload.manifest?.note === "string" && payload.manifest.note.trim()
        ? payload.manifest.note.trim()
        : `Imported image at ${automaton.currentState}`,
      createdAt: now,
      layers: built.layers,
    };
    const record: StateImageRecord = {
      imageId: built.imageId,
      digest: built.digest,
      automatonId: automaton.automatonId,
      automatonName: automaton.name,
      shortLabel: compactShortLabel(automaton.name || built.imageId, LABEL_COMPACTNESS_BUDGETS.shortLabelMaxLen),
      badgeCode: compactShortLabel(automaton.currentState || automaton.name || built.imageId, LABEL_COMPACTNESS_BUDGETS.badgeCodeMaxLen),
      currentState: automaton.currentState,
      stepCount: automaton.stepCount,
      frozen: Boolean(automaton.frozen),
      source: manifest.source,
      parentImageId: manifest.parentImageId,
      note: manifest.note,
      createdAt: now,
      sizeBytes: built.layers.reduce((sum, layer) => sum + layer.sizeBytes, 0),
      manifest,
      automaton,
      frames: built.content.frames,
    };
    const persisted = this.persistImage(record);
    const stored = this.getImage(persisted.storedImageId);
    if (!stored) {
      throw new Error(`Imported image ${persisted.storedImageId} could not be read back`);
    }
    return { image: stored, created: persisted.created };
  }

  reloadImage(
    store: AutomatonDebuggerStore,
    ref: string,
    opts?: { mode?: "new" | "in-place"; automatonId?: string; preserveFrozen?: boolean },
  ): {
    image: StateImageRecord;
    automaton: CompiledAutomaton;
    frames: AutomatonStepFrame[];
    mode: "new" | "in-place";
    previousAutomaton: CompiledAutomaton | null;
    framesRestored: number;
    imageAutomatonId: string;
  } {
    const record = this.getImage(ref);
    if (!record) throw new Error(`Image ${ref} not found`);
    const loaded = store.loadAutomatonImage(record.automaton, record.frames, opts);
    return { image: record, ...loaded };
  }

  close() {
    if (this.ownsDb) {
      this.db.close(false);
    }
  }
}
