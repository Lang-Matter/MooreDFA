// windows-hide-guard: exempt-test-fixture
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { AutomatonDebuggerStore } from "../src/nl-automaton-compiler.ts";
import {
  MAX_SM_BYTES,
  SM_VALIDATION_OPTIONS,
  SM_VERSION,
  canonicalSmText,
  exportSmDocument,
  importSmDocument,
  importSmText,
  parseSmImportRequestBody,
  smDocumentFromAutomaton,
  smDocumentFromDefinition,
  smIdentity,
  validateImageRef,
  validateSmBytes,
  validateSmDocument,
  validateSmText,
  type SmDocument,
  type SmValidationResult,
} from "../src/sm-filetype.ts";
import { startDebuggerServer, type RunningDebuggerServer } from "../server.ts";

const DEBUGGER_ROOT = resolve(import.meta.dir, "..");
const CLI_PATH = join(DEBUGGER_ROOT, "cli.ts");

const MOORE_MACHINE_B: SmDocument = {
  sm: "0.1",
  name: "Moore Machine B (Classic 1956)",
  machineKind: "moore",
  initialState: "Q1",
  states: [
    { id: "Q1", kind: "initial", output: "0", label: "Q1" },
    { id: "Q2", kind: "normal", output: "1", label: "Q2" },
    { id: "Q3", kind: "normal", output: "0", label: "Q3" },
    { id: "Q4", kind: "accept", output: "1", label: "Q4" },
  ],
  transitions: [
    { from: "Q1", to: "Q2", event: "0" },
    { from: "Q1", to: "Q3", event: "1" },
    { from: "Q2", to: "Q4", event: "0" },
    { from: "Q2", to: "Q2", event: "1" },
    { from: "Q3", to: "Q3", event: "0" },
    { from: "Q3", to: "Q4", event: "1" },
    { from: "Q4", to: "Q4", event: "0" },
    { from: "Q4", to: "Q4", event: "1" },
  ],
  extensions: {
    moore: {
      c4: { level: "automaton" },
      formatOwner: "Agentic-Resources/moore-automata",
      proposal: "sm-v0",
    },
  },
};

const MOORE_MACHINE_B_TEXT = JSON.stringify(MOORE_MACHINE_B, null, 2);
const MOORE_MACHINE_B_WITHOUT_EXTENSIONS = {
  sm: MOORE_MACHINE_B.sm,
  name: MOORE_MACHINE_B.name,
  machineKind: MOORE_MACHINE_B.machineKind,
  initialState: MOORE_MACHINE_B.initialState,
  states: MOORE_MACHINE_B.states,
  transitions: MOORE_MACHINE_B.transitions,
};

function minimalDoc(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    sm: "0.1",
    name: "Minimal Moore",
    machineKind: "moore",
    initialState: "Q1",
    states: [
      { id: "Q1", kind: "initial", output: "0" },
      { id: "Q2", kind: "accept", output: "1" },
    ],
    transitions: [{ from: "Q1", to: "Q2", event: "complete" }],
    ...overrides,
  };
}

function expectInvalid(result: SmValidationResult, code: string, path?: string): void {
  expect(result.valid).toBe(false);
  expect(result.errors.length).toBeGreaterThan(0);
  expect(
    result.errors.some((error) => error.code === code && (path === undefined || error.path === path)),
  ).toBe(true);
}

let currentAuthHeaders: Record<string, string> = {};

function postJson(url: string, body: unknown): Promise<Response> {
  return fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json", origin: "http://127.0.0.1:4132", ...currentAuthHeaders },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

describe(".sm v0 spec validation", () => {
  test("accepts valid v0 documents with events, actions, labels, descriptions, images, and allowlisted moore metadata", () => {
    const doc = minimalDoc({
      description: "Valid Moore machine",
      initialState: "idle",
      events: ["start", "finish"],
      states: [
        { id: "idle", kind: "initial", output: "0", label: "Idle", description: "Waiting" },
        { id: "done", kind: "accept", output: "1", label: "Done" },
      ],
      transitions: [
        { from: "idle", to: "done", event: "start", action: "trace", label: "start", description: "Begin" },
        { from: "idle", to: "idle", event: "finish", action: "log" },
      ],
      images: [`sha256:${"a".repeat(64)}`, "img-state01"],
      extensions: {
        moore: {
          c4: { level: "automaton" },
          harness: { family: "opencode" },
          imageRef: `sha256:${"b".repeat(64)}`,
        },
      },
    });
    expect(validateSmDocument(doc)).toEqual({ valid: true, errors: [] });
    expect(validateSmText(JSON.stringify(doc))).toEqual({ valid: true, errors: [] });
    expect(validateSmBytes(new TextEncoder().encode(JSON.stringify(doc)))).toEqual({ valid: true, errors: [] });
    expect(SM_VALIDATION_OPTIONS.version).toBe(SM_VERSION);
    expect(SM_VALIDATION_OPTIONS.allowedExtensionNamespaces).toEqual(["*"]);
    expect(SM_VALIDATION_OPTIONS.importOptionKeys).toEqual(["dryRun"]);
  });

  test("rejects spec violations with enumerated error codes and JSONPath-like paths", () => {
    expectInvalid(validateSmDocument(null), "ROOT_NOT_OBJECT", "$");
    expectInvalid(validateSmText("{not json"), "INVALID_JSON", "$");
    expectInvalid(validateSmDocument(minimalDoc({ sm: "0.2" })), "UNSUPPORTED_VERSION", "$.sm");
    expectInvalid(validateSmDocument(minimalDoc({ machineKind: "mealy" })), "INVALID_MACHINE_KIND", "$.machineKind");
    expectInvalid(validateSmDocument(minimalDoc({ name: "" })), "INVALID_VALUE", "$.name");
    expectInvalid(validateSmDocument(minimalDoc({ author: "someone" })), "UNKNOWN_FIELD", "$.author");

    const missingVersion = minimalDoc();
    delete missingVersion.sm;
    expectInvalid(validateSmDocument(missingVersion), "MISSING_FIELD", "$.sm");

    const missingTarget = minimalDoc();
    delete (missingTarget.transitions as Array<Record<string, unknown>>)[0]!.to;
    expectInvalid(validateSmDocument(missingTarget), "MISSING_FIELD", "$.transitions[0].to");

    const badGuard = minimalDoc();
    (badGuard.states as Array<Record<string, unknown>>)[0]!.guard = "x > 0";
    expectInvalid(validateSmDocument(badGuard), "UNKNOWN_FIELD", "$.states[0].guard");

    const badAction = minimalDoc();
    (badAction.transitions as Array<Record<string, unknown>>)[0]!.action = "print('hi')";
    expectInvalid(validateSmDocument(badAction), "UNKNOWN_ACTION", "$.transitions[0].action");
  });

  test("rejects state-set, transition, event, extension, and duplicate-member violations", () => {
    const badId = minimalDoc({ states: [{ id: "1bad", kind: "initial", output: "0" }], transitions: [] });
    expectInvalid(validateSmDocument(badId), "INVALID_STATE_ID", "$.states[0].id");

    const duplicateState = minimalDoc({
      states: [
        { id: "Q1", kind: "initial", output: "0" },
        { id: "Q1", kind: "accept", output: "1" },
      ],
    });
    expectInvalid(validateSmDocument(duplicateState), "DUPLICATE_STATE_ID", "$.states[1].id");

    const badKind = minimalDoc({
      states: [{ id: "Q1", kind: "weird", output: "0" }],
      transitions: [],
    });
    expectInvalid(validateSmDocument(badKind), "INVALID_STATE_KIND", "$.states[0].kind");

    const missingInitial = minimalDoc({
      states: [
        { id: "Q1", kind: "normal", output: "0" },
        { id: "Q2", kind: "accept", output: "1" },
      ],
    });
    expectInvalid(validateSmDocument(missingInitial), "MISSING_INITIAL_STATE", "$.states");

    const duplicateInitial = minimalDoc({
      states: [
        { id: "Q1", kind: "initial", output: "0" },
        { id: "Q2", kind: "initial", output: "1" },
      ],
    });
    expectInvalid(validateSmDocument(duplicateInitial), "DUPLICATE_INITIAL_STATE", "$.states");

    expectInvalid(validateSmDocument(minimalDoc({ initialState: "Q9" })), "UNKNOWN_INITIAL_STATE", "$.initialState");

    const initialMismatch = minimalDoc({
      states: [
        { id: "Q1", kind: "normal", output: "0" },
        { id: "Q2", kind: "initial", output: "1" },
      ],
      initialState: "Q1",
    });
    expectInvalid(validateSmDocument(initialMismatch), "INITIAL_STATE_KIND_MISMATCH", "$.initialState");

    const badRef = minimalDoc({
      transitions: [{ from: "Q1", to: "Q9", event: "complete" }],
    });
    expectInvalid(validateSmDocument(badRef), "UNKNOWN_STATE_REF", "$.transitions[0].to");

    const badEvent = minimalDoc({
      transitions: [{ from: "Q1", to: "Q2", event: "bad event" }],
    });
    expectInvalid(validateSmDocument(badEvent), "INVALID_EVENT_NAME", "$.transitions[0].event");

    const duplicateEvent = minimalDoc({ events: ["start", "start"] });
    expectInvalid(validateSmDocument(duplicateEvent), "DUPLICATE_EVENT", "$.events[1]");

    const undeclaredEvent = minimalDoc({
      events: ["start"],
      transitions: [{ from: "Q1", to: "Q2", event: "complete" }],
    });
    expectInvalid(validateSmDocument(undeclaredEvent), "UNDECLARED_EVENT", "$.transitions[0].event");

    const duplicateTransition = minimalDoc({
      transitions: [
        { from: "Q1", to: "Q2", event: "complete" },
        { from: "Q1", to: "Q1", event: "complete" },
      ],
    });
    expectInvalid(validateSmDocument(duplicateTransition), "DUPLICATE_TRANSITION", "$.transitions[1]");

    expectInvalid(
      validateSmDocument(minimalDoc({ extensions: { "Bad Space": {} } })),
      "INVALID_EXTENSION_NAMESPACE",
      "$.extensions.Bad Space",
    );
    expectInvalid(
      validateSmDocument(minimalDoc({ extensions: { "sm.core": {} } })),
      "INVALID_EXTENSION_NAMESPACE",
      "$.extensions.sm.core",
    );
    expect(
      validateSmDocument(minimalDoc({ extensions: { "com.example.harness": { family: "opencode" } } })),
    ).toEqual({ valid: true, errors: [] });
    expectInvalid(
      validateSmDocument(minimalDoc({ extensions: { moore: "not-an-object" } })),
      "INVALID_EXTENSION_VALUE",
      "$.extensions.moore",
    );

    const duplicateRaw =
      '{"sm":"0.1","sm":"0.1","name":"X","machineKind":"moore","initialState":"Q1","states":[{"id":"Q1","kind":"initial","output":"0"}],"transitions":[]}';
    expectInvalid(validateSmText(duplicateRaw), "DUPLICATE_FIELD", "$.sm");
  });
});

describe(".sm v0 import security rules", () => {
  test("rejects executable payloads and event-handler keys anywhere in the document", () => {
    expectInvalid(validateSmDocument(minimalDoc({ exec: "whoami" })), "FORBIDDEN_EXECUTABLE_KEY", "$.exec");

    const stateHook = minimalDoc();
    (stateHook.states as Array<Record<string, unknown>>)[0]!.hooks = { onEnter: "rm -rf /" };
    expectInvalid(validateSmDocument(stateHook), "FORBIDDEN_EXECUTABLE_KEY", "$.states[0].hooks");

    expectInvalid(
      validateSmDocument(minimalDoc({ extensions: { moore: { hooks: ["echo pwned"] } } })),
      "FORBIDDEN_EXECUTABLE_KEY",
      "$.extensions.moore.hooks",
    );
    expectInvalid(
      validateSmDocument(minimalDoc({ extensions: { moore: { harness: { onTransition: "doStuff" } } } })),
      "FORBIDDEN_EXECUTABLE_KEY",
      "$.extensions.moore.harness.onTransition",
    );
    expectInvalid(
      validateSmDocument(minimalDoc({ extensions: { moore: { on_load: "payload()" } } })),
      "FORBIDDEN_EXECUTABLE_KEY",
      "$.extensions.moore.on_load",
    );

    const protoRaw =
      '{"sm":"0.1","name":"X","machineKind":"moore","initialState":"Q1","states":[{"id":"Q1","kind":"initial","output":"0"}],"transitions":[],"__proto__":{"polluted":true}}';
    expectInvalid(validateSmText(protoRaw), "FORBIDDEN_EXECUTABLE_KEY", "$.__proto__");

    const constructorRaw = JSON.stringify(
      minimalDoc({ extensions: { moore: { constructor: { prototype: { polluted: true } } } } }),
    );
    expectInvalid(validateSmText(constructorRaw), "FORBIDDEN_EXECUTABLE_KEY", "$.extensions.moore.constructor");
  });

  test("enforces the image-ref grammar and blocks URL/UNC metadata values", () => {
    expect(validateImageRef(`sha256:${"a".repeat(64)}`)).toBeNull();
    expect(validateImageRef("img-state01")).toBeNull();
    expect(validateImageRef("img-DeadBeef123")).toBeNull();
    expect(validateImageRef(`sha256:${"A".repeat(64)}`)).not.toBeNull();
    expect(validateImageRef("data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=")).toContain("data: URLs are forbidden");
    expect(validateImageRef("file:///etc/passwd")).not.toBeNull();
    expect(validateImageRef("https://evil.example/payload.png")).not.toBeNull();
    expect(validateImageRef("../../secrets/state.bin")).not.toBeNull();
    expect(validateImageRef("..\\..\\secrets\\state.bin")).not.toBeNull();
    expect(validateImageRef("/absolute/path/image")).not.toBeNull();
    expect(validateImageRef("img-../escape")).not.toBeNull();
    expect(validateImageRef("img-")).not.toBeNull();

    expectInvalid(
      validateSmDocument(minimalDoc({ images: ["data:image/svg+xml;base64,PHN2Zz48L3N2Zz4="] })),
      "INVALID_IMAGE_REF",
      "$.images[0]",
    );
    expectInvalid(
      validateSmDocument(minimalDoc({ images: ["../../secrets/state.bin"] })),
      "INVALID_IMAGE_REF",
      "$.images[0]",
    );
    expectInvalid(
      validateSmDocument(minimalDoc({ extensions: { moore: { stateImage: "data:text/plain;base64,aGk=" } } })),
      "INVALID_IMAGE_REF",
      "$.extensions.moore.stateImage",
    );
    expect(validateSmDocument(minimalDoc({ images: [`sha256:${"a".repeat(64)}`] })).valid).toBe(true);

    for (const value of [
      "https://evil.example/payload.js",
      "http://169.254.169.254/latest/meta-data",
      "file:///etc/passwd",
      "\\\\server\\share\\payload",
      "javascript:alert(1)",
    ]) {
      expectInvalid(
        validateSmDocument(minimalDoc({ extensions: { moore: { source: value } } })),
        "FORBIDDEN_URL_VALUE",
        "$.extensions.moore.source",
      );
    }
    expectInvalid(
      validateSmDocument(minimalDoc({ extensions: { moore: { "https://evil.example": "x" } } })),
      "FORBIDDEN_URL_KEY",
      "$.extensions.moore.https://evil.example",
    );
  });

  test("enforces size, structural, UTF-8, and node/depth caps", () => {
    const oversizedText = JSON.stringify(minimalDoc({ name: "x".repeat(MAX_SM_BYTES) }));
    expectInvalid(validateSmText(oversizedText), "SIZE_LIMIT_EXCEEDED", "$");
    expectInvalid(validateSmBytes(new TextEncoder().encode(" ".repeat(MAX_SM_BYTES + 1))), "SIZE_LIMIT_EXCEEDED", "$");
    expectInvalid(validateSmBytes(new Uint8Array([0xff, 0xfe])), "INVALID_UTF8", "$");

    expectInvalid(
      validateSmDocument(minimalDoc({ extensions: { moore: { note: "x".repeat(5000) } } })),
      "STRING_TOO_LONG",
      "$.extensions.moore.note",
    );

    let deep: unknown = "leaf";
    for (let i = 0; i < 20; i += 1) deep = { a: deep };
    expectInvalid(
      validateSmDocument(minimalDoc({ extensions: { moore: { deep } } })),
      "DEPTH_LIMIT_EXCEEDED",
    );

    const manyStates = Array.from({ length: 1001 }, (_, index) => ({
      id: `S${index}`,
      kind: index === 0 ? "initial" : "normal",
      output: "0",
    }));
    expectInvalid(
      validateSmDocument(minimalDoc({ initialState: "S0", states: manyStates, transitions: [] })),
      "SIZE_LIMIT_EXCEEDED",
      "$.states",
    );
  });

  test("enumerates import options and rejects unknown or malformed options", () => {
    const rawDoc = parseSmImportRequestBody(MOORE_MACHINE_B_TEXT);
    expect(rawDoc.ok).toBe(true);
    if (rawDoc.ok) {
      expect(rawDoc.request.kind).toBe("document");
      expect(rawDoc.request.dryRun).toBe(false);
    }

    const textEnvelope = parseSmImportRequestBody(JSON.stringify({ sm: MOORE_MACHINE_B_TEXT, dryRun: true }));
    expect(textEnvelope.ok).toBe(true);
    if (textEnvelope.ok) {
      expect(textEnvelope.request.kind).toBe("text");
      expect(textEnvelope.request.dryRun).toBe(true);
    }

    const docEnvelope = parseSmImportRequestBody(JSON.stringify({ document: MOORE_MACHINE_B, dryRun: false }));
    expect(docEnvelope.ok).toBe(true);
    if (docEnvelope.ok) expect(docEnvelope.request.kind).toBe("document");

    const unknownOption = parseSmImportRequestBody(JSON.stringify({ sm: MOORE_MACHINE_B_TEXT, mode: "loose" }));
    expect(unknownOption.ok).toBe(false);
    if (!unknownOption.ok) expectInvalid({ valid: false, errors: unknownOption.errors }, "UNKNOWN_OPTION", "$.mode");

    const executableOption = parseSmImportRequestBody(JSON.stringify({ sm: MOORE_MACHINE_B_TEXT, exec: "whoami" }));
    expect(executableOption.ok).toBe(false);
    if (!executableOption.ok) {
      expectInvalid({ valid: false, errors: executableOption.errors }, "FORBIDDEN_EXECUTABLE_KEY", "$.exec");
    }

    const badOption = parseSmImportRequestBody(JSON.stringify({ sm: MOORE_MACHINE_B_TEXT, dryRun: "yes" }));
    expect(badOption.ok).toBe(false);
    if (!badOption.ok) expectInvalid({ valid: false, errors: badOption.errors }, "INVALID_OPTION", "$.dryRun");

    const conflicting = parseSmImportRequestBody(
      JSON.stringify({ sm: MOORE_MACHINE_B_TEXT, text: MOORE_MACHINE_B_TEXT }),
    );
    expect(conflicting.ok).toBe(false);
    if (!conflicting.ok) expectInvalid({ valid: false, errors: conflicting.errors }, "INVALID_OPTION");

    const oversized = parseSmImportRequestBody(" ".repeat(MAX_SM_BYTES + 1));
    expect(oversized.ok).toBe(false);
    if (!oversized.ok) expectInvalid({ valid: false, errors: oversized.errors }, "SIZE_LIMIT_EXCEEDED", "$");
  });
});

describe(".sm import/export round-trip (Moore Machine B)", () => {
  test("imports, compiles, exports canonically, and re-imports Moore Machine B with identical semantics", () => {
    const imported = importSmText(MOORE_MACHINE_B_TEXT);
    expect(imported.ok).toBe(true);
    if (!imported.ok) return;

    expect(imported.document).toEqual(MOORE_MACHINE_B);
    expect(imported.canonicalSm).toBe(canonicalSmText(MOORE_MACHINE_B));
    expect(imported.identity).toBe(createHash("sha256").update(imported.canonicalSm, "utf8").digest("hex"));
    expect(imported.identity).toMatch(/^[0-9a-f]{64}$/);
    expect(imported.canonicalSm).toContain(
      '"extensions":{"moore":{"c4":{"level":"automaton"},"formatOwner":"Agentic-Resources/moore-automata","proposal":"sm-v0"}}',
    );
    expect(imported.definition).toEqual({
      name: MOORE_MACHINE_B.name,
      machineKind: "moore",
      initialState: "Q1",
      states: [
        { id: "Q1", label: "Q1", kind: "initial", output: "0", description: "", breakpointTools: [] },
        { id: "Q2", label: "Q2", kind: "normal", output: "1", description: "", breakpointTools: [] },
        { id: "Q3", label: "Q3", kind: "normal", output: "0", description: "", breakpointTools: [] },
        { id: "Q4", label: "Q4", kind: "accept", output: "1", description: "", breakpointTools: [] },
      ],
      transitions: MOORE_MACHINE_B.transitions.map((transition) => ({ ...transition, breakpoint: false })),
      smMetadata: {
        extensions: MOORE_MACHINE_B.extensions,
        stateHasLabel: ["Q1", "Q2", "Q3", "Q4"],
      },
    });

    const store = new AutomatonDebuggerStore(":memory:");
    try {
      const automaton = store.compileStructuredAndSave(imported.definition);
      expect(automaton.name).toBe(MOORE_MACHINE_B.name);
      expect(automaton.initialState).toBe("Q1");
      expect(automaton.acceptStates).toEqual(["Q4"]);
      expect(automaton.states.map((state) => state.id)).toEqual(["Q1", "Q2", "Q3", "Q4"]);
      expect(automaton.transitions).toHaveLength(8);

      const exportedDoc = smDocumentFromAutomaton(automaton);
      expect(exportedDoc).toEqual(MOORE_MACHINE_B);
      expect(exportSmDocument(automaton)).toEqual(exportedDoc);
      expect(validateSmDocument(exportedDoc).valid).toBe(true);
      expect(smIdentity(exportedDoc)).toBe(imported.identity);

      const exportedText = canonicalSmText(exportedDoc);
      const reimported = importSmText(exportedText);
      expect(reimported.ok).toBe(true);
      if (!reimported.ok) return;
      expect(reimported.definition.states).toEqual(imported.definition.states);
      expect(reimported.definition.transitions).toEqual(imported.definition.transitions);
      expect(reimported.identity).toBe(imported.identity);
      expect(canonicalSmText(smDocumentFromAutomaton(store.compileStructuredAndSave(reimported.definition)))).toBe(
        exportedText,
      );
    } finally {
      store.close();
    }

    expect(exportSmDocument(imported.definition)).toEqual(MOORE_MACHINE_B);
    expect(MOORE_MACHINE_B_WITHOUT_EXTENSIONS.machineKind).toBe("moore");
  });

  test("canonical serialization is deterministic and order independent; spec actions round-trip", () => {
    const reordered: SmDocument = {
      extensions: {
        moore: {
          proposal: "sm-v0",
          formatOwner: "Agentic-Resources/moore-automata",
          c4: { level: "automaton" },
        },
      },
      transitions: MOORE_MACHINE_B.transitions
        .slice()
        .reverse()
        .map((transition) => ({ event: transition.event, to: transition.to, from: transition.from })),
      states: MOORE_MACHINE_B.states
        .slice()
        .reverse()
        .map((state) => ({ label: state.label, output: state.output, kind: state.kind, id: state.id })),
      initialState: MOORE_MACHINE_B.initialState,
      machineKind: MOORE_MACHINE_B.machineKind,
      name: MOORE_MACHINE_B.name,
      sm: MOORE_MACHINE_B.sm,
    };
    expect(validateSmDocument(reordered).valid).toBe(true);
    expect(canonicalSmText(reordered)).toBe(canonicalSmText(MOORE_MACHINE_B));
    expect(smIdentity(reordered)).toBe(smIdentity(MOORE_MACHINE_B));

    const actionsDoc = minimalDoc({
      initialState: "idle",
      events: ["start", "finish"],
      states: [
        { id: "idle", kind: "initial", output: "0" },
        { id: "done", kind: "accept", output: "1" },
      ],
      transitions: [
        { from: "idle", to: "done", event: "start", action: "trace" },
        { from: "idle", to: "idle", event: "finish", action: "breakpoint" },
      ],
    });
    const imported = importSmDocument(actionsDoc);
    expect(imported.ok).toBe(true);
    if (!imported.ok) return;
    expect(imported.definition.transitions[0]).toEqual({
      from: "idle",
      to: "done",
      event: "start",
      action: "trace",
      breakpoint: false,
    });
    expect(imported.definition.transitions[1]).toEqual({
      from: "idle",
      to: "idle",
      event: "finish",
      action: "breakpoint",
      breakpoint: true,
    });
    const exported = smDocumentFromDefinition(imported.definition);
    expect(exported.transitions).toEqual([
      { from: "idle", to: "done", event: "start", action: "trace" },
      { from: "idle", to: "idle", event: "finish", action: "breakpoint" },
    ]);
    expect(validateSmDocument(exported).valid).toBe(true);
  });
});

describe(".sm HTTP routes, agent manifest, and CLI", () => {
  let running: RunningDebuggerServer;
  let tempDir: string;

  beforeAll(() => {
    tempDir = mkdtempSync(join(tmpdir(), "moore-sm-import-"));
    running = startDebuggerServer({
      port: 0,
      hostname: "127.0.0.1",
      workspaceRoot: join(import.meta.dir, ".."),
      dbPath: join(tempDir, "debugger.sqlite"),
    });
    currentAuthHeaders = { ...running.authHeaders };
  });

  afterAll(() => {
    running.stop();
    rmSync(tempDir, { recursive: true, force: true });
  });

  test("imports .sm bodies, dry-runs envelopes, exports canonical JSON/raw, and surfaces manifest quick commands", async () => {
    const importRes = await fetch(`${running.url}/api/automaton/import-sm`, {
      method: "POST",
      headers: { "content-type": "application/sm+json", origin: "http://127.0.0.1:4132", ...running.authHeaders },
      body: MOORE_MACHINE_B_TEXT,
    });
    expect(importRes.status).toBe(201);
    const imported = (await importRes.json()) as Record<string, any>;
    expect(imported.ok).toBe(true);
    expect(imported.format).toBe("sm");
    expect(imported.version).toBe(SM_VERSION);
    expect(imported.source).toBe("sm");
    expect(imported.automaton.name).toBe("Moore Machine B (Classic 1956)");
    expect(imported.automaton.states.map((state: any) => state.id)).toEqual(["Q1", "Q2", "Q3", "Q4"]);
    expect(imported.automaton.acceptStates).toEqual(["Q4"]);
    expect(imported.automaton.transitions).toHaveLength(8);
    expect(imported.identity).toMatch(/^[0-9a-f]{64}$/);
    expect(imported.canonicalSm).toBe(canonicalSmText(MOORE_MACHINE_B));
    const automatonId = imported.automaton.automatonId as string;

    const exportRes = await fetch(`${running.url}/api/automaton/${automatonId}/export.sm`);
    expect(exportRes.status).toBe(200);
    const exported = (await exportRes.json()) as Record<string, any>;
    expect(exported.ok).toBe(true);
    expect(exported.format).toBe("sm");
    expect(exported.version).toBe(SM_VERSION);
    expect(exported.sm).toBe(canonicalSmText(exported.document));
    expect(exported.identity).toBe(smIdentity(exported.document));
    expect(validateSmText(exported.sm).valid).toBe(true);
    expect(JSON.parse(exported.sm).states).toHaveLength(4);

    const rawRes = await fetch(`${running.url}/api/automaton/${automatonId}/export.sm?raw=1`);
    expect(rawRes.status).toBe(200);
    expect(rawRes.headers.get("content-type")).toContain("application/sm+json");
    expect(rawRes.headers.get("content-disposition")).toContain(`${automatonId}.sm`);
    expect(await rawRes.text()).toBe(exported.sm);

    const missingRes = await fetch(`${running.url}/api/automaton/aut-does-not-exist/export.sm`);
    expect(missingRes.status).toBe(404);
    const missing = (await missingRes.json()) as Record<string, any>;
    expect(missing.ok).toBe(false);
    expect(missing.error).toBe("Automaton not found");

    const listBefore = (await fetch(`${running.url}/api/automaton/list`).then((r) => r.json())) as Record<string, any>;
    const dryRes = await postJson(`${running.url}/api/automaton/import-sm`, {
      document: MOORE_MACHINE_B,
      dryRun: true,
    });
    expect(dryRes.status).toBe(200);
    const dry = (await dryRes.json()) as Record<string, any>;
    expect(dry.ok).toBe(true);
    expect(dry.dryRun).toBe(true);
    expect(dry.automaton).toBeUndefined();
    expect(dry.identity).toBe(imported.identity);
    const listAfter = (await fetch(`${running.url}/api/automaton/list`).then((r) => r.json())) as Record<string, any>;
    expect(listAfter.automatons.length).toBe(listBefore.automatons.length);

    const manifestRes = await fetch(`${running.url}/api/automaton/agent-manifest`);
    expect(manifestRes.status).toBe(200);
    const manifest = (await manifestRes.json()) as Record<string, any>;
    expect(manifest.quickCommands.smImport).toContain("/api/automaton/import-sm");
    expect(manifest.quickCommands.smImport).toContain("dryRun");
    expect(manifest.quickCommands.smExport).toContain(`/api/automaton/${manifest.activeAutomatonId}/export.sm`);

    const objectManifest = (await fetch(`${running.url}/api/moore/object-manifest`).then((r) => r.json())) as Record<
      string,
      any
    >;
    expect(objectManifest.schemaVersion).toBe("1.1.0");
    expect(objectManifest.subObjects).toHaveLength(7);
    expect(objectManifest.ring1Companions).toHaveLength(4);
  });

  test("returns clear 400 errors for invalid payloads, unknown options, executable payloads, and oversize bodies", async () => {
    const invalidJson = await fetch(`${running.url}/api/automaton/import-sm`, {
      method: "POST",
      headers: { "content-type": "application/sm+json", ...running.authHeaders },
      body: "{not json",
    });
    expect(invalidJson.status).toBe(400);
    const invalidJsonBody = (await invalidJson.json()) as Record<string, any>;
    expect(invalidJsonBody.ok).toBe(false);
    expect(invalidJsonBody.code).toBe("INVALID_JSON");
    expect(invalidJsonBody.errors[0].code).toBe("INVALID_JSON");

    const unknownOptionRes = await postJson(`${running.url}/api/automaton/import-sm`, {
      sm: MOORE_MACHINE_B_TEXT,
      mode: "loose",
    });
    expect(unknownOptionRes.status).toBe(400);
    const unknownOption = (await unknownOptionRes.json()) as Record<string, any>;
    expect(unknownOption.ok).toBe(false);
    expect(unknownOption.code).toBe("UNKNOWN_OPTION");
    expect(unknownOption.errors.some((error: any) => error.code === "UNKNOWN_OPTION" && error.path === "$.mode")).toBe(
      true,
    );

    const executableRes = await postJson(
      `${running.url}/api/automaton/import-sm`,
      minimalDoc({ exec: "whoami" }),
    );
    expect(executableRes.status).toBe(400);
    const executable = (await executableRes.json()) as Record<string, any>;
    expect(executable.ok).toBe(false);
    expect(executable.code).toBe("FORBIDDEN_EXECUTABLE_KEY");
    expect(executable.errors.some((error: any) => error.code === "FORBIDDEN_EXECUTABLE_KEY")).toBe(true);

    const versionRes = await postJson(`${running.url}/api/automaton/import-sm`, minimalDoc({ sm: "0.2" }));
    expect(versionRes.status).toBe(400);
    const version = (await versionRes.json()) as Record<string, any>;
    expect(version.errors.some((error: any) => error.code === "UNSUPPORTED_VERSION")).toBe(true);

    const thirdPartyExtensionRes = await postJson(
      `${running.url}/api/automaton/import-sm`,
      minimalDoc({ extensions: { "com.example.harness": { family: "opencode" } } }),
    );
    expect(thirdPartyExtensionRes.status).toBe(201);
    const reservedExtensionRes = await postJson(
      `${running.url}/api/automaton/import-sm`,
      minimalDoc({ extensions: { "sm.core": { family: "opencode" } } }),
    );
    expect(reservedExtensionRes.status).toBe(400);
    const reservedExtension = (await reservedExtensionRes.json()) as Record<string, any>;
    expect(reservedExtension.errors.some((error: any) => error.code === "INVALID_EXTENSION_NAMESPACE")).toBe(true);

    const oversizedRes = await fetch(`${running.url}/api/automaton/import-sm`, {
      method: "POST",
      headers: { "content-type": "application/json", ...running.authHeaders },
      body: JSON.stringify({ sm: "x".repeat(MAX_SM_BYTES + 16) }),
    });
    expect(oversizedRes.status).toBe(400);
    const oversized = (await oversizedRes.json()) as Record<string, any>;
    expect(oversized.ok).toBe(false);
    expect(oversized.code).toBe("SIZE_LIMIT_EXCEEDED");
  });

  test("CLI sm.import and sm.export round-trip a .sm file through the routes", async () => {
    const runCli = async (args: string[]) => {
      const proc = Bun.spawn([process.execPath, CLI_PATH, ...args], {
        env: { ...process.env, DEBUGGER_BASE_URL: running.url, DEBUGGER_TOKEN_FILE: running.tokenFile },
        stdin: "ignore",
        stdout: "pipe",
        stderr: "pipe",
      });
      const [stdout, stderr, exitCode] = await Promise.all([
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
        proc.exited,
      ]);
      return { exitCode, stdout, stderr };
    };

    const inputPath = join(tempDir, "moore-machine-b.sm");
    writeFileSync(inputPath, MOORE_MACHINE_B_TEXT, "utf8");

    const importRun = await runCli(["sm.import", "--file", inputPath]);
    expect(importRun.exitCode).toBe(0);
    const imported = JSON.parse(importRun.stdout) as Record<string, any>;
    expect(imported.ok).toBe(true);
    expect(imported.automaton.name).toBe("Moore Machine B (Classic 1956)");
    expect(imported.automaton.states).toHaveLength(4);
    expect(imported.identity).toMatch(/^[0-9a-f]{64}$/);
    const automatonId = imported.automaton.automatonId as string;

    const outPath = join(tempDir, "exported-moore-machine-b.sm");
    const exportRun = await runCli(["sm.export", "--automatonId", automatonId, "--out", outPath]);
    expect(exportRun.exitCode).toBe(0);
    const exported = JSON.parse(exportRun.stdout) as Record<string, any>;
    expect(exported.ok).toBe(true);
    expect(exported.format).toBe("sm");
    expect(exported.sm).toBe(canonicalSmText(exported.document));
    expect(readFileSync(outPath, "utf8")).toBe(exported.sm);
    expect(validateSmText(readFileSync(outPath, "utf8")).valid).toBe(true);

    const dryRun = await runCli(["sm.import", "--file", inputPath, "--dryRun"]);
    expect(dryRun.exitCode).toBe(0);
    const dryBody = JSON.parse(dryRun.stdout) as Record<string, any>;
    expect(dryBody.ok).toBe(true);
    expect(dryBody.dryRun).toBe(true);

    const badPath = join(tempDir, "exec-payload.sm");
    writeFileSync(badPath, JSON.stringify(minimalDoc({ exec: "whoami" })), "utf8");
    const badRun = await runCli(["sm.import", "--file", badPath]);
    expect(badRun.exitCode).toBe(1);
    const bad = JSON.parse(badRun.stdout) as Record<string, any>;
    expect(bad.ok).toBe(false);
    expect(bad.errors.some((error: any) => error.code === "FORBIDDEN_EXECUTABLE_KEY")).toBe(true);

    const unknownRun = await runCli(["sm.import", "--file", inputPath, "--mode", "loose"]);
    expect(unknownRun.exitCode).toBe(2);
    expect(unknownRun.stderr).toContain("Unknown option");
  }, 20000);
});
