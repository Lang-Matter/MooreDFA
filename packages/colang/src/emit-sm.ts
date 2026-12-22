import { ColangCompileError, FORBIDDEN_VALUE_SCHEME_RE, isForbiddenKey, type SmDocumentOut } from "./types.ts";
import type { ColangAst } from "./parser.ts";
import type { VerifiedColang } from "./verify.ts";

const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
  0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
  0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
  0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

export function sha256Hex(input: string): string {
  const data = new TextEncoder().encode(input);
  const len = data.length;
  const padded = new Uint8Array((((len + 9 + 63) >> 6) << 6));
  padded.set(data);
  padded[len] = 0x80;
  const view = new DataView(padded.buffer);
  const bitLen = len * 8;
  view.setUint32(padded.length - 8, Math.floor(bitLen / 0x100000000), false);
  view.setUint32(padded.length - 4, bitLen >>> 0, false);
  const h = new Uint32Array([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
  const w = new Uint32Array(64);
  for (let off = 0; off < padded.length; off += 64) {
    for (let i = 0; i < 16; i += 1) w[i] = view.getUint32(off + i * 4, false);
    for (let i = 16; i < 64; i += 1) {
      const x = w[i - 15]!;
      const y = w[i - 2]!;
      w[i] = (w[i - 16]! + (((x >>> 7) | (x << 25)) ^ ((x >>> 18) | (x << 14)) ^ (x >>> 3)) + w[i - 7]! + (((y >>> 17) | (y << 15)) ^ ((y >>> 19) | (y << 13)) ^ (y >>> 10))) >>> 0;
    }
    let a = h[0]!, b = h[1]!, c = h[2]!, d = h[3]!, e = h[4]!, f = h[5]!, g = h[6]!, k = h[7]!;
    for (let i = 0; i < 64; i += 1) {
      const s1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
      const t1 = (k + s1 + ((e & f) ^ (~e & g)) + SHA256_K[i]! + w[i]!) >>> 0;
      const s0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
      const t2 = (s0 + ((a & b) ^ (a & c) ^ (b & c))) >>> 0;
      k = g; g = f; f = e; e = (d + t1) >>> 0; d = c; c = b; b = a; a = (t1 + t2) >>> 0;
    }
    h[0] = (h[0]! + a) >>> 0; h[1] = (h[1]! + b) >>> 0; h[2] = (h[2]! + c) >>> 0; h[3] = (h[3]! + d) >>> 0;
    h[4] = (h[4]! + e) >>> 0; h[5] = (h[5]! + f) >>> 0; h[6] = (h[6]! + g) >>> 0; h[7] = (h[7]! + k) >>> 0;
  }
  return [...h].map((value) => value.toString(16).padStart(8, "0")).join("");
}

const cmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

function serExt(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(serExt).join(",")}]`;
  const object = value as Record<string, unknown>;
  return `{${Object.keys(object).sort(cmp).map((key) => `${JSON.stringify(key)}:${serExt(object[key])}`).join(",")}}`;
}

export function canonicalSmText(doc: SmDocumentOut): string {
  const fields = [
    `"sm":${JSON.stringify(doc.sm)}`, `"name":${JSON.stringify(doc.name)}`,
    `"machineKind":${JSON.stringify(doc.machineKind)}`, `"initialState":${JSON.stringify(doc.initialState)}`,
  ];
  fields.push(`"events":[${doc.events.slice().sort(cmp).map((event) => JSON.stringify(event)).join(",")}]`);
  const states = doc.states.slice().sort((a, b) => cmp(a.id, b.id));
  fields.push(`"states":[${states.map((s) => `{"id":${JSON.stringify(s.id)},"kind":${JSON.stringify(s.kind)},"output":${JSON.stringify(s.output)}}`).join(",")}]`);
  const transitions = doc.transitions.slice().sort((a, b) => cmp(a.from, b.from) || cmp(a.event, b.event) || cmp(a.to, b.to));
  fields.push(`"transitions":[${transitions.map((t) => `{"from":${JSON.stringify(t.from)},"to":${JSON.stringify(t.to)},"event":${JSON.stringify(t.event)}${t.action !== undefined ? `,"action":${JSON.stringify(t.action)}` : ""}}`).join(",")}]`);
  const namespaces = Object.keys(doc.extensions).sort(cmp);
  fields.push(`"extensions":{${namespaces.map((ns) => `${JSON.stringify(ns)}:${serExt(doc.extensions[ns as keyof typeof doc.extensions])}`).join(",")}}`);
  return `{${fields.join(",")}}`;
}

function scanEmittedSafety(value: unknown, path: string): void {
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (/[\u0000-\u001F\u007F]/.test(value)) {
      throw new ColangCompileError("E_SM_VALIDATION", `Control characters forbidden at ${path}.`);
    }
    if (FORBIDDEN_VALUE_SCHEME_RE.test(trimmed) || trimmed.startsWith("\\\\") || trimmed.startsWith("//")) {
      throw new ColangCompileError("E_SM_VALIDATION", `Forbidden value at ${path}.`);
    }
    return;
  }
  if (value === null || typeof value !== "object") return;
  if (Array.isArray(value)) { value.forEach((item, index) => scanEmittedSafety(item, `${path}[${index}]`)); return; }
  for (const [key, child] of Object.entries(value)) {
    if (isForbiddenKey(key)) throw new ColangCompileError("E_SM_VALIDATION", `Forbidden key "${key}" at ${path}.`);
    scanEmittedSafety(child, `${path}.${key}`);
  }
}

export interface EmitResult { document: SmDocumentOut; canonicalSm: string; identity: string }

export function emitSmDocument(ast: ColangAst, verified: VerifiedColang): EmitResult {
  const states = ast.states.slice().sort((a, b) => cmp(a.id, b.id));
  const smStates = states.map((state) => ({
    id: state.id,
    kind: state.kind === "initial" ? ("initial" as const) : state.kind === "accept" ? ("accept" as const) : ("normal" as const),
    output: state.output,
  }));
  const transitions = ast.states
    .flatMap((state) => state.edges.map((edge) => ({
      from: state.id, to: edge.to, event: edge.event,
      ...(edge.action !== "none" ? { action: edge.action as "log" | "trace" | "breakpoint" } : {}),
    })))
    .sort((a, b) => cmp(a.from, b.from) || cmp(a.event, b.event) || cmp(a.to, b.to));
  const stateMeta: Record<string, unknown> = {};
  for (const state of states) {
    if (state.kind === "gate" || state.kind === "error" || state.pause.length > 0) {
      stateMeta[state.id] = { kind: state.kind, ...(state.pause.length > 0 ? { breakpointTools: [...state.pause] } : {}) };
    }
  }
  const moore: Record<string, unknown> = { outputAlphabet: ast.outputs.slice().sort(cmp) };
  if (Object.keys(verified.meta).length > 0) moore.meta = { ...verified.meta };
  if (Object.keys(stateMeta).length > 0) moore.stateMeta = stateMeta;
  const document: SmDocumentOut = {
    sm: "0.1", name: ast.name, machineKind: "moore",
    initialState: ast.states.find((state) => state.kind === "initial")!.id,
    events: ast.alphabet.slice().sort(cmp), states: smStates, transitions, extensions: { moore },
  };
  scanEmittedSafety(document, "$");
  const canonicalSm = canonicalSmText(document);
  return { document, canonicalSm, identity: sha256Hex(canonicalSm) };
}
