import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { startDebuggerServer, type RunningDebuggerServer } from "../server.ts";
import { ClaudeStepDebugger } from "../src/claude-step-debugger.ts";
import { AutomatonDebuggerStore } from "../src/nl-automaton-compiler.ts";
import { StateImageStore } from "../src/state-image-store.ts";
import { handleSlashBreakpointCommand } from "../src/slash-breakpoints.ts";
import { validateScxmlDefinition } from "../src/scxml-definition.ts";
import { MAX_SM_BYTES, SM_VERSION, type SmDocument } from "../src/sm-filetype.ts";
import { assertAllowedHookCommand, HookCommandPolicyError } from "../src/hook-breakpoint-bridge.ts";
import { C4_EXTENDED_LEVELS, C4_LEVELS, buildC4Tree, navigateC4 } from "../src/c4-hierarchy.ts";
import type { SymmetricVerb } from "../src/reverse-driver.ts";

const SERVICE_DIR = resolve(import.meta.dir, "..");

function makeTempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

function startTempServer(dir: string): RunningDebuggerServer {
  return startDebuggerServer({
    port: 0,
    hostname: "127.0.0.1",
    workspaceRoot: SERVICE_DIR,
    dbPath: join(dir, "debugger.sqlite"),
  });
}

function rawGet(port: number, rawPath: string, headers: Record<string, string> = {}): Promise<{
  status: number;
  headers: http.IncomingHttpHeaders;
  body: string;
}> {
  return new Promise((res, rej) => {
    const req = http.request(
      {
        host: "127.0.0.1",
        port,
        method: "GET",
        path: rawPath,
        headers: { Host: `127.0.0.1:${port}`, ...headers },
      },
      (resp) => {
        const chunks: Buffer[] = [];
        resp.on("data", (c: Buffer) => chunks.push(c));
        resp.on("end", () =>
          res({
            status: resp.statusCode ?? 0,
            headers: resp.headers,
            body: Buffer.concat(chunks).toString("utf8"),
          }),
        );
        resp.on("error", rej);
      },
    );
    req.on("error", rej);
    req.end();
  });
}

function makeRichSmDocument(): SmDocument {
  return {
    sm: SM_VERSION,
    name: "Combinatorial Punctuation & Case Machine",
    description: "Validates case-sensitive and punctuation-bearing events and dotted/lowercase states.",
    machineKind: "moore",
    initialState: "idle",
    states: [
      { id: "idle", kind: "initial", output: "ready", label: "Idle State" },
      { id: "phase.1", kind: "normal", output: "p1", label: "Phase One" },
      { id: "step-2", kind: "normal", output: "s2", label: "Step Two" },
      { id: "done", kind: "accept", output: "ok", label: "Done" },
    ],
    transitions: [
      { from: "idle", to: "phase.1", event: "a.b", action: "trace" },
      { from: "idle", to: "step-2", event: "a:b", action: "log" },
      { from: "idle", to: "phase.1", event: "a+b", action: "none" },
      { from: "idle", to: "step-2", event: "a-b", action: "none" },
      { from: "phase.1", to: "step-2", event: "StartEvent", action: "trace" },
      { from: "phase.1", to: "done", event: "startevent", action: "none" },
      { from: "step-2", to: "done", event: "A", action: "none" },
      { from: "step-2", to: "idle", event: "a", action: "none" },
    ],
  };
}

function expectPolicyReject(fn: () => void, label: string): void {
  let threw = false;
  let errorName = "";
  try {
    fn();
  } catch (err) {
    threw = true;
    errorName = err instanceof Error ? err.name : typeof err;
  }
  expect(threw, label).toBe(true);
  expect(errorName, `${label} should throw HookCommandPolicyError`).toBe(HookCommandPolicyError.name);
}

describe("Combinatorial Backend & Security Matrix", () => {
  describe("1. .sm Round-Trip, Case/Punctuation Event Preservation & Stream Hardening", () => {
    test("compiles, steps exact-first (events & targets), and exports .sm without DUPLICATE_TRANSITION", async () => {
      const dir = makeTempDir("comb-sm-rt-");
      const running = startTempServer(dir);
      try {
        const doc = makeRichSmDocument();
        const importRes = await fetch(`${running.url}/api/automaton/import-sm`, {
          method: "POST",
          headers: { "content-type": "application/json", origin: running.url, ...running.authHeaders },
          body: JSON.stringify({ document: doc }),
        });
        expect(importRes.status).toBe(201);
        const seqHeader1 = Number(importRes.headers.get("x-causal-cut-seq"));
        expect(Number.isInteger(seqHeader1)).toBe(true);
        expect(seqHeader1).toBeGreaterThanOrEqual(1);

        const imported = (await importRes.json()) as any;
        expect(imported.ok).toBe(true);
        expect(imported.format).toBe("sm");
        expect(imported.version).toBe(SM_VERSION);
        expect(imported.causalCutSeq).toBe(seqHeader1);
        const autId = imported.automaton.automatonId as string;
        expect(typeof autId).toBe("string");
        expect(autId.length).toBeGreaterThan(0);
        expect(imported.automaton.initialState).toBe("idle");
        expect(imported.automaton.currentState).toBe("idle");
        expect(imported.automaton.acceptStates).toEqual(["done"]);

        // Export .sm JSON and verify zero DUPLICATE_TRANSITION + exact punctuation/case preservation
        const exportJsonRes = await fetch(`${running.url}/api/automaton/${encodeURIComponent(autId)}/export.sm`);
        expect(exportJsonRes.status).toBe(200);
        const exported = (await exportJsonRes.json()) as any;
        expect(exported.ok).toBe(true);
        expect(exported.format).toBe("sm");
        expect(exported.document.states.map((s: any) => s.id)).toEqual(["idle", "phase.1", "step-2", "done"]);
        const exportedEvents = exported.document.transitions.map((t: any) => t.event);
        for (const ev of ["a.b", "a:b", "a+b", "a-b", "StartEvent", "startevent", "A", "a"]) {
          expect(exportedEvents).toContain(ev);
        }
        expect(exported.document.transitions.length).toBe(8);

        // Export raw .sm and verify sanitized Content-Disposition + nosniff
        const exportRawRes = await fetch(`${running.url}/api/automaton/${encodeURIComponent(autId)}/export.sm?raw=1`);
        expect(exportRawRes.status).toBe(200);
        expect(exportRawRes.headers.get("x-content-type-options")).toBe("nosniff");
        const cd = exportRawRes.headers.get("content-disposition") ?? "";
        expect(cd).toContain("attachment; filename=");
        expect(cd).toMatch(/^attachment; filename="[A-Za-z0-9._-]+\.sm"$/);

        // Re-import exported canonical .sm text (dryRun) must succeed cleanly with zero errors
        const rawSmText = await exportRawRes.text();
        const reimportRes = await fetch(`${running.url}/api/automaton/import-sm`, {
          method: "POST",
          headers: { "content-type": "application/json", origin: running.url, ...running.authHeaders },
          body: JSON.stringify({ sm: rawSmText, dryRun: true }),
        });
        expect(reimportRes.status).toBe(200);
        const reimported = (await reimportRes.json()) as any;
        expect(reimported.ok).toBe(true);
        expect(reimported.dryRun).toBe(true);
        expect(reimported.document.transitions.length).toBe(8);

        // Combinatorial exact-first stepping matrix on punctuation & case-sensitive events
        const stepCases: Array<{
          args: Record<string, unknown>;
          expectedFrom: string;
          expectedTo: string;
          reset?: boolean;
        }> = [
          { args: { event: "a.b" }, expectedFrom: "idle", expectedTo: "phase.1" },
          { args: { event: "StartEvent" }, expectedFrom: "phase.1", expectedTo: "step-2" },
          { args: { event: "a" }, expectedFrom: "step-2", expectedTo: "idle" },
          { args: { event: "a:b" }, expectedFrom: "idle", expectedTo: "step-2" },
          { args: { event: "A" }, expectedFrom: "step-2", expectedTo: "done" },
          { args: { targetState: "phase.1" }, expectedFrom: "idle", expectedTo: "phase.1", reset: true },
          { args: { event: "startevent" }, expectedFrom: "phase.1", expectedTo: "done" },
          { args: { event: "a+b" }, expectedFrom: "idle", expectedTo: "phase.1", reset: true },
          { args: { event: "a-b" }, expectedFrom: "idle", expectedTo: "step-2", reset: true },
        ];

        for (const sc of stepCases) {
          if (sc.reset) {
            const rw = await fetch(`${running.url}/api/automaton/time-travel`, {
              method: "POST",
              headers: { "content-type": "application/json", origin: running.url, ...running.authHeaders },
              body: JSON.stringify({ automatonId: autId, stepIndex: 0 }),
            });
            expect(rw.status).toBe(200);
          }
          const stRes = await fetch(`${running.url}/api/automaton/step`, {
            method: "POST",
            headers: { "content-type": "application/json", origin: running.url, ...running.authHeaders },
            body: JSON.stringify({ automatonId: autId, ...sc.args }),
          });
          expect(stRes.status).toBe(200);
          const stJson = (await stRes.json()) as any;
          expect(stJson.ok).toBe(true);
          expect(stJson.frame.fromState).toBe(sc.expectedFrom);
          expect(stJson.frame.toState).toBe(sc.expectedTo);
          expect(stJson.automaton.currentState).toBe(sc.expectedTo);
        }

        // Second import bumps causalCutSeq strictly
        const importRes2 = await fetch(`${running.url}/api/automaton/import-sm`, {
          method: "POST",
          headers: { "content-type": "application/json", origin: running.url, ...running.authHeaders },
          body: JSON.stringify({ document: { ...doc, name: "Second Rich Machine" } }),
        });
        expect(importRes2.status).toBe(201);
        const seqHeader2 = Number(importRes2.headers.get("x-causal-cut-seq"));
        expect(seqHeader2).toBeGreaterThan(seqHeader1);
      } finally {
        running.stop();
        rmSync(dir, { recursive: true, force: true });
      }
    });

    test("rejects oversized Content-Length and chunked stream > MAX_SM_BYTES with HTTP 400 SIZE_LIMIT_EXCEEDED", async () => {
      const dir = makeTempDir("comb-sm-size-");
      const running = startTempServer(dir);
      try {
        // 1. Oversized Content-Length header
        const bigText = `{"sm":"0.1","pad":"${"x".repeat(MAX_SM_BYTES + 128)}"}`;
        const clRes = await fetch(`${running.url}/api/automaton/import-sm`, {
          method: "POST",
          headers: { "content-type": "application/json", origin: running.url, ...running.authHeaders },
          body: bigText,
        });
        expect(clRes.status).toBe(400);
        const clJson = (await clRes.json()) as any;
        expect(clJson.ok).toBe(false);
        expect(clJson.code).toBe("SIZE_LIMIT_EXCEEDED");
        expect(Array.isArray(clJson.errors)).toBe(true);
        expect(clJson.errors[0].code).toBe("SIZE_LIMIT_EXCEEDED");

        // 2. Streaming chunked body WITHOUT Content-Length exceeding MAX_SM_BYTES
        const chunkedResult = await new Promise<{ status: number; body: string }>((res, rej) => {
          const req = http.request(
            {
              host: "127.0.0.1",
              port: running.port,
              method: "POST",
              path: "/api/automaton/import-sm",
              headers: {
                Host: `127.0.0.1:${running.port}`,
                "Content-Type": "application/json",
                "Transfer-Encoding": "chunked",
                Origin: running.url,
                ...running.authHeaders,
              },
            },
            (resp) => {
              const parts: Buffer[] = [];
              resp.on("data", (c: Buffer) => parts.push(c));
              resp.on("end", () => res({ status: resp.statusCode ?? 0, body: Buffer.concat(parts).toString("utf8") }));
              resp.on("error", rej);
            },
          );
          req.on("error", rej);
          const chunk = Buffer.alloc(128 * 1024, 0x61);
          req.write('{"sm":"0.1","pad":"');
          for (let i = 0; i < 9; i++) {
            req.write(chunk);
          }
          req.write('"}');
          req.end();
        });
        expect(chunkedResult.status).toBe(400);
        const chunkJson = JSON.parse(chunkedResult.body) as any;
        expect(chunkJson.ok).toBe(false);
        expect(chunkJson.code).toBe("SIZE_LIMIT_EXCEEDED");
      } finally {
        running.stop();
        rmSync(dir, { recursive: true, force: true });
      }
    });

    test("compile.sm via /api/reverse/dispatch rejects prototype pollution, javascript: URLs, and forbidden keys", async () => {
      const dir = makeTempDir("comb-sm-sec-");
      const running = startTempServer(dir);
      try {
        const maliciousPayloads: Array<{ label: string; args: Record<string, unknown> }> = [
          {
            label: "__proto__ raw JSON text",
            args: {
              text: '{"sm":"0.1","name":"Bad","machineKind":"moore","initialState":"IDLE","__proto__":{"polluted":true},"states":[{"id":"IDLE","kind":"initial","output":"0"},{"id":"DONE","kind":"accept","output":"1"}],"transitions":[{"from":"IDLE","to":"DONE","event":"go"}]}',
            },
          },
          {
            label: "constructor forbidden key",
            args: {
              document: {
                sm: "0.1",
                name: "Bad",
                machineKind: "moore",
                initialState: "IDLE",
                states: [{ id: "IDLE", kind: "initial", output: "0" }, { id: "DONE", kind: "accept", output: "1" }],
                transitions: [{ from: "IDLE", to: "DONE", event: "go" }],
                extensions: { moore: { constructor: { evil: true } } },
              },
            },
          },
          {
            label: "javascript: URL in description",
            args: {
              document: {
                sm: "0.1",
                name: "Bad",
                description: "javascript:alert(1)",
                machineKind: "moore",
                initialState: "IDLE",
                states: [{ id: "IDLE", kind: "initial", output: "0" }, { id: "DONE", kind: "accept", output: "1" }],
                transitions: [{ from: "IDLE", to: "DONE", event: "go" }],
              },
            },
          },
          {
            label: "exec forbidden key",
            args: {
              document: {
                sm: "0.1",
                name: "Bad",
                machineKind: "moore",
                initialState: "IDLE",
                exec: "rm -rf /",
                states: [{ id: "IDLE", kind: "initial", output: "0" }, { id: "DONE", kind: "accept", output: "1" }],
                transitions: [{ from: "IDLE", to: "DONE", event: "go" }],
              },
            },
          },
          {
            label: "command forbidden key inside extension",
            args: {
              document: {
                sm: "0.1",
                name: "Bad",
                machineKind: "moore",
                initialState: "IDLE",
                states: [{ id: "IDLE", kind: "initial", output: "0" }, { id: "DONE", kind: "accept", output: "1" }],
                transitions: [{ from: "IDLE", to: "DONE", event: "go" }],
                extensions: { moore: { command: "calc.exe" } },
              },
            },
          },
          {
            label: "missing text/sm/document",
            args: {},
          },
        ];

        for (const payload of maliciousPayloads) {
          const r = await fetch(`${running.url}/api/reverse/dispatch`, {
            method: "POST",
            headers: { "content-type": "application/json", origin: running.url, ...running.authHeaders },
            body: JSON.stringify({ verb: "compile.sm", origin: "cli", args: payload.args }),
          });
          expect(r.status, payload.label).toBe(400);
          const json = (await r.json()) as any;
          expect(json.ok, payload.label).toBe(false);
          expect(typeof json.error, payload.label).toBe("string");
        }
        expect(({} as any).polluted).toBeUndefined();
      } finally {
        running.stop();
        rmSync(dir, { recursive: true, force: true });
      }
    });

    test("export.sm returns 400 on malformed %E0%A4%A and sanitizes Content-Disposition filename", async () => {
      const dir = makeTempDir("comb-sm-exp-");
      const running = startTempServer(dir);
      try {
        // Malformed percent-encoding
        const badRes = await rawGet(running.port, "/api/automaton/%E0%A4%A/export.sm");
        expect(badRes.status).toBe(400);
        const badJson = JSON.parse(badRes.body) as any;
        expect(badJson.ok).toBe(false);
        expect(badJson.error).toContain("Malformed percent-encoding");

        // Insert automaton with special characters in ID to verify Content-Disposition sanitization
        const db = new Database(running.sqlitePath);
        const weirdId = 'evil"id;drop\rname';
        const now = new Date().toISOString();
        db.query(
          `INSERT INTO debugger_automatons (
            automaton_id, name, source_nl, initial_state, current_state,
            accept_states_json, states_json, transitions_json, mermaid,
            liveness_json, step_count, frozen, created_at, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, ?, ?)`,
        ).run(
          weirdId,
          "Sanitized Export",
          "Start at IDLE.",
          "IDLE",
          "IDLE",
          JSON.stringify(["DONE"]),
          JSON.stringify([
            { id: "IDLE", label: "Idle", kind: "initial", output: "0", description: "Start", breakpointTools: [] },
            { id: "DONE", label: "Done", kind: "accept", output: "1", description: "End", breakpointTools: [] },
          ]),
          JSON.stringify([{ id: "t1", from: "IDLE", to: "DONE", event: "go", breakpoint: false }]),
          "stateDiagram-v2\n  IDLE --> DONE: go",
          JSON.stringify({ deadlockFree: true, unreachableStates: [], sinkStates: [] }),
          now,
          now,
        );
        db.close();

        const rawExport = await fetch(`${running.url}/api/automaton/${encodeURIComponent(weirdId)}/export.sm?raw=1`);
        expect(rawExport.status).toBe(200);
        const disposition = rawExport.headers.get("content-disposition") ?? "";
        expect(disposition).toBe('attachment; filename="evil_id_drop_name.sm"');
        const filenamePart = /filename="([^"]*)"/.exec(disposition)?.[1] ?? "";
        expect(filenamePart).toBe("evil_id_drop_name.sm");
        expect(filenamePart).not.toContain(";");
        expect(filenamePart).not.toContain('"');
        expect(filenamePart).not.toContain("\r");
        expect(rawExport.headers.get("x-content-type-options")).toBe("nosniff");
      } finally {
        running.stop();
        rmSync(dir, { recursive: true, force: true });
      }
    });
  });

  describe("2. Security, CSP, Host, Origin, Breakpoints & Assets Matrix", () => {
    test("GET / emits valid Chrome CSP without http://[::1]:* and keeps required directives", async () => {
      const dir = makeTempDir("comb-csp-");
      const running = startTempServer(dir);
      try {
        const res = await fetch(`${running.url}/`);
        expect(res.status).toBe(200);
        const csp = res.headers.get("content-security-policy") ?? "";
        expect(csp).not.toContain("http://[::1]:*");
        expect(csp).not.toContain("[::1]:*");
        expect(csp).toContain("default-src 'self'");
        expect(csp).toContain("object-src 'none'");
        expect(csp).toContain("frame-ancestors 'self'");
        expect(csp).toContain("base-uri 'self'");
        expect(res.headers.get("x-content-type-options")).toBe("nosniff");

        // /livestream shares same valid CSP
        const liveRes = await fetch(`${running.url}/livestream`);
        expect(liveRes.status).toBe(200);
        const liveCsp = liveRes.headers.get("content-security-policy") ?? "";
        expect(liveCsp).not.toContain("http://[::1]:*");
        expect(liveCsp).toContain("default-src 'self'");
      } finally {
        running.stop();
        rmSync(dir, { recursive: true, force: true });
      }
    });

    test("POST /api/breakpoints/command rejects evil origin, hides ACAO *, and increments causalCutSeq on add/clear", async () => {
      const dir = makeTempDir("comb-bp-cors-");
      const running = startTempServer(dir);
      try {
        // /api/health redacts sqlitePath and never emits wildcard ACAO
        const health = await fetch(`${running.url}/api/health`);
        expect(health.status).toBe(200);
        expect(health.headers.get("access-control-allow-origin")).toBeNull();
        const healthJson = (await health.json()) as any;
        expect(healthJson.sqlitePath).toBeUndefined();
        expect(healthJson.dbHealthy).toBe(true);

        // Evil origin rejected with 403 and no ACAO: *
        const evilRes = await fetch(`${running.url}/api/breakpoints/command`, {
          method: "POST",
          headers: { "content-type": "application/json", origin: "https://evil.example" },
          body: JSON.stringify({ command: "/breakpoint pause Bash" }),
        });
        expect(evilRes.status).toBe(403);
        expect(evilRes.headers.get("access-control-allow-origin")).toBeNull();
        const evilJson = (await evilRes.json()) as any;
        expect(evilJson.ok).toBe(false);

        // Track causalCutSeq across add and clear
        const before = await fetch(`${running.url}/api/automaton/list`).then((r) => r.json() as Promise<any>);
        const seq0 = Number(before.causalCutSeq);

        const addRes = await fetch(`${running.url}/api/breakpoints/command`, {
          method: "POST",
          headers: { "content-type": "application/json", origin: running.url, ...running.authHeaders },
          body: JSON.stringify({ command: "/breakpoint pause Bash before shell" }),
        });
        expect(addRes.status).toBe(200);
        expect(addRes.headers.get("access-control-allow-origin")).toBe(running.url);
        expect(addRes.headers.get("access-control-allow-origin")).not.toBe("*");
        const addJson = (await addRes.json()) as any;
        expect(addJson.ok).toBe(true);
        expect(addJson.handled).toBe(1);
        expect(addJson.results[0].kind).toBe("add");

        const afterAdd = await fetch(`${running.url}/api/automaton/list`).then((r) => r.json() as Promise<any>);
        const seq1 = Number(afterAdd.causalCutSeq);
        expect(seq1).toBeGreaterThan(seq0);

        const clearRes = await fetch(`${running.url}/api/breakpoints/command`, {
          method: "POST",
          headers: { "content-type": "application/json", origin: running.url, ...running.authHeaders },
          body: JSON.stringify({ command: "/breakpoint clear" }),
        });
        expect(clearRes.status).toBe(200);
        const clearJson = (await clearRes.json()) as any;
        expect(clearJson.ok).toBe(true);
        expect(clearJson.results[0].kind).toBe("clear");
        expect(clearJson.results[0].removed).toBe(1);

        const afterClear = await fetch(`${running.url}/api/automaton/list`).then((r) => r.json() as Promise<any>);
        const seq2 = Number(afterClear.causalCutSeq);
        expect(seq2).toBeGreaterThan(seq1);
      } finally {
        running.stop();
        rmSync(dir, { recursive: true, force: true });
      }
    });

    test("GET /assets/* rejects disallowed chars with 404 and sets X-Content-Type-Options: nosniff on valid assets", async () => {
      const dir = makeTempDir("comb-assets-");
      const running = startTempServer(dir);
      try {
        const badPaths = [
          "/assets/styles.css%00.txt",
          "/assets/styles<script>.css",
          "/assets/styles;bad.css",
          "/assets/../server.ts",
          "/assets/..%2fserver.ts",
          "/assets/%2e%2e/server.ts",
        ];
        for (const p of badPaths) {
          const r = await rawGet(running.port, p);
          expect(r.status, `GET ${p} must return 404`).toBe(404);
          expect(r.headers["x-content-type-options"], `nosniff on ${p}`).toBe("nosniff");
        }

        // RFC-3986 URL normalization keeps /assets/sub/../styles.css safely inside public/
        const normRes = await rawGet(running.port, "/assets/sub/../styles.css");
        expect(normRes.status).toBe(200);
        expect(normRes.headers["x-content-type-options"]).toBe("nosniff");

        const validCss = await rawGet(running.port, "/assets/styles.css");
        expect(validCss.status).toBe(200);
        expect(validCss.headers["content-type"]).toContain("text/css");
        expect(validCss.headers["x-content-type-options"]).toBe("nosniff");

        const validJs = await rawGet(running.port, "/assets/canvas-svg.js");
        expect(validJs.status).toBe(200);
        expect(validJs.headers["content-type"]).toContain("application/javascript");
        expect(validJs.headers["x-content-type-options"]).toBe("nosniff");
      } finally {
        running.stop();
        rmSync(dir, { recursive: true, force: true });
      }
    });

    test("slash-breakpoints cleanly ignores ReDoS and >256-char toolPatterns without throwing", () => {
      const dir = makeTempDir("comb-slash-");
      const dbg = new ClaudeStepDebugger(join(dir, "dbg.sqlite"));
      try {
        const hostilePatterns = [
          `(a+)+$`,
          `([a-zA-Z]+)*$`,
          `(a+)+b`,
          `(x+x+)+y`,
          `a`.repeat(257),
          `^${"B".repeat(300)}$`,
          `[unclosed`,
        ];
        for (const pat of hostilePatterns) {
          const result = handleSlashBreakpointCommand({ stepDebugger: dbg }, `/breakpoint pause "${pat}" hostile`);
          expect(result.handled, `pattern ${pat.slice(0, 24)}`).toBe(false);
          expect(result.kind, `pattern ${pat.slice(0, 24)}`).toBe("ignored");
          expect(typeof result.message).toBe("string");
          expect((result.message ?? "").length).toBeGreaterThan(0);
        }
        expect(dbg.listRules().length).toBe(0);
      } finally {
        dbg.close();
        rmSync(dir, { recursive: true, force: true });
      }
    });

    test("scxml-definition returns ok: false on invalid numeric XML entities without throwing RangeError", () => {
      const badEntities = ["&#x110000;", "&#xD800;", "&#xDFFF;", "&#999999999;"];
      for (const ent of badEntities) {
        const xml = `<scxml version="1.0" initial="IDLE"><state id="IDLE" name="Bad ${ent}"><transition event="go" target="DONE"/></state><final id="DONE"/></scxml>`;
        let threw = false;
        let res: ReturnType<typeof validateScxmlDefinition> | null = null;
        try {
          res = validateScxmlDefinition(xml);
        } catch {
          threw = true;
        }
        expect(threw, `entity ${ent} must not throw`).toBe(false);
        expect(res?.ok, `entity ${ent} must fail validation`).toBe(false);
        expect((res?.errors.length ?? 0), `entity ${ent} errors`).toBeGreaterThan(0);
      }
    });
  });

  describe("3. Single SQLite Handle (StateImageStore) & reverse-driver Invariants", () => {
    test("StateImageStore(sharedDb) creates/reloads images and close() preserves sharedDb handle", () => {
      const dir = makeTempDir("comb-shared-db-");
      const dbPath = join(dir, "shared.sqlite");
      const sharedDb = new Database(dbPath);
      sharedDb.exec("PRAGMA busy_timeout = 250; PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;");
      const store = new AutomatonDebuggerStore(sharedDb);
      const images = new StateImageStore(sharedDb);
      try {
        const active = store.listAutomatons()[0]!;
        const created = images.createImage(store, active.automatonId, { note: "shared-handle checkpoint" });
        expect(created.image.imageId.startsWith("img-")).toBe(true);
        expect(created.image.digest).toMatch(/^sha256:[0-9a-f]{64}$/);
        expect(created.image.automatonId).toBe(active.automatonId);
        expect(created.image.sizeBytes).toBeGreaterThan(0);

        const reloaded = images.reloadImage(store, created.image.imageId, { mode: "in-place" });
        expect(reloaded.mode).toBe("in-place");
        expect(reloaded.automaton.automatonId).toBe(active.automatonId);

        // Close StateImageStore — MUST NOT close sharedDb
        images.close();

        // sharedDb must remain queryable!
        const row = sharedDb.query("SELECT COUNT(*) AS cnt FROM state_images").get() as { cnt: number };
        expect(row.cnt).toBeGreaterThanOrEqual(1);
        const autCount = sharedDb.query("SELECT COUNT(*) AS cnt FROM debugger_automatons").get() as { cnt: number };
        expect(autCount.cnt).toBeGreaterThanOrEqual(1);
      } finally {
        store.close();
        sharedDb.close(false);
        rmSync(dir, { recursive: true, force: true });
      }
    });

    test("READ_ONLY_VERBS never inflate causalCutSeq across repeated invocations", async () => {
      const dir = makeTempDir("comb-ro-verbs-");
      const running = startTempServer(dir);
      try {
        const listBefore = await fetch(`${running.url}/api/automaton/list`).then((r) => r.json() as Promise<any>);
        const baselineSeq = Number(listBefore.causalCutSeq);

        const readOnlyVerbs: SymmetricVerb[] = [
          "status",
          "c4.levels",
          "c4.tree",
          "fork.list",
          "image.list",
          "simpleMode.status",
          "control.icons",
          "stealth.status",
        ];

        for (let round = 0; round < 2; round++) {
          for (const verb of readOnlyVerbs) {
            const res = await fetch(`${running.url}/api/reverse/dispatch`, {
              method: "POST",
              headers: { "content-type": "application/json", origin: running.url, ...running.authHeaders },
              body: JSON.stringify({ verb, origin: "cli", args: {} }),
            });
            expect(res.status, `${verb} round ${round}`).toBe(200);
            const seqHdr = Number(res.headers.get("x-causal-cut-seq"));
            const body = (await res.json()) as any;
            expect(body.ok, `${verb} round ${round}`).toBe(true);
            expect(seqHdr, `${verb} header seq`).toBe(baselineSeq);
            expect(body.causalCutSeq, `${verb} body seq`).toBe(baselineSeq);
          }
        }
      } finally {
        running.stop();
        rmSync(dir, { recursive: true, force: true });
      }
    });

    test("mutating verbs without args.automatonId report the newly created automatonId", async () => {
      const dir = makeTempDir("comb-mut-id-");
      const running = startTempServer(dir);
      try {
        const initialList = await fetch(`${running.url}/api/automaton/list`).then((r) => r.json() as Promise<any>);
        const initialId = initialList.automatons[0].automatonId as string;

        // 1. compile.definition
        const defRes = await fetch(`${running.url}/api/reverse/dispatch`, {
          method: "POST",
          headers: { "content-type": "application/json", origin: running.url, ...running.authHeaders },
          body: JSON.stringify({
            verb: "compile.definition",
            origin: "cli",
            args: {
              definition: {
                name: "Structured Moore Machine",
                machineKind: "moore",
                states: [
                  { id: "IDLE", kind: "initial", output: "0" },
                  { id: "DONE", kind: "accept", output: "1" },
                ],
                transitions: [{ from: "IDLE", to: "DONE", event: "complete" }],
              },
            },
          }),
        });
        expect(defRes.status).toBe(200);
        const defJson = (await defRes.json()) as any;
        expect(defJson.ok).toBe(true);
        expect(defJson.automaton.automatonId).not.toBe(initialId);

        // 2. compile.sm
        const smRes = await fetch(`${running.url}/api/reverse/dispatch`, {
          method: "POST",
          headers: { "content-type": "application/json", origin: running.url, ...running.authHeaders },
          body: JSON.stringify({
            verb: "compile.sm",
            origin: "cli",
            args: {
              document: {
                sm: SM_VERSION,
                name: "Fresh SM Machine",
                machineKind: "moore",
                initialState: "s0",
                states: [
                  { id: "s0", kind: "initial", output: "0" },
                  { id: "s1", kind: "accept", output: "1" },
                ],
                transitions: [{ from: "s0", to: "s1", event: "next" }],
              },
            },
          }),
        });
        expect(smRes.status).toBe(200);
        const smJson = (await smRes.json()) as any;
        expect(smJson.ok).toBe(true);
        expect(smJson.automaton.automatonId).not.toBe(initialId);
        expect(smJson.automaton.automatonId).not.toBe(defJson.automaton.automatonId);

        // 3. preset.load
        const presetRes = await fetch(`${running.url}/api/reverse/dispatch`, {
          method: "POST",
          headers: { "content-type": "application/json", origin: running.url, ...running.authHeaders },
          body: JSON.stringify({
            verb: "preset.load",
            origin: "cli",
            args: { presetId: "omc-ralph-classic" },
          }),
        });
        expect(presetRes.status).toBe(200);
        const presetJson = (await presetRes.json()) as any;
        expect(presetJson.ok).toBe(true);
        expect(presetJson.automaton.automatonId).not.toBe(initialId);
        expect(presetJson.automaton.automatonId).not.toBe(smJson.automaton.automatonId);
      } finally {
        running.stop();
        rmSync(dir, { recursive: true, force: true });
      }
    });
  });

  describe("4. C4 Interactive Drill-Down (default vs mode=full Thread + Subagent Layers)", () => {
    test("exposes exact 5 default levels and 7 extendedLevels, drills down & back up cleanly with shortLabel", async () => {
      const dir = makeTempDir("comb-c4-full-");
      const dbPath = join(dir, "debugger.sqlite");
      const running = startDebuggerServer({
        port: 0,
        hostname: "127.0.0.1",
        workspaceRoot: SERVICE_DIR,
        dbPath,
      });
      try {
        // Seed harness-session:claude-code-tui:proj-alpha/sess-1:sub:qa-rev
        const seedRes = await fetch(`${running.url}/api/automaton/compile`, {
          method: "POST",
          headers: { "content-type": "application/json", origin: running.url, ...running.authHeaders },
          body: JSON.stringify({
            name: "harness-session:claude-code-tui:proj-alpha/sess-1:sub:qa-rev",
            naturalLanguage: "Start at INIT. INIT -> REVIEW on ready. REVIEW -> DONE on pass. Accept at DONE.",
          }),
        });
        expect(seedRes.status).toBe(201);
        const seeded = (await seedRes.json()) as any;
        const seededAutId = seeded.automaton.automatonId as string;

        // Default levels check (via HTTP)
        const levelsRes = await fetch(`${running.url}/api/c4/levels`).then((r) => r.json() as Promise<any>);
        expect(levelsRes.ok).toBe(true);
        expect(levelsRes.levels.map((l: any) => l.id)).toEqual(["context", "harness", "session", "automaton", "state"]);
        expect(levelsRes.extendedLevels.map((l: any) => l.id)).toEqual([
          "context",
          "harness",
          "thread",
          "session",
          "subagent",
          "automaton",
          "state",
        ]);
        expect(C4_LEVELS.length).toBe(5);
        expect(C4_EXTENDED_LEVELS.length).toBe(7);
        for (const lvl of C4_EXTENDED_LEVELS) {
          expect(typeof lvl.shortLabel).toBe("string");
          expect(lvl.shortLabel.length).toBeGreaterThan(0);
          expect(lvl.shortLabel.length).toBeLessThanOrEqual(8);
        }

        // Verify direct buildC4Tree(mode="full") carries shortLabel on every node in the tree
        const verifyStore = new AutomatonDebuggerStore(dbPath);
        try {
          const builtFull = buildC4Tree(verifyStore, SERVICE_DIR, { mode: "full" });
          expect(builtFull.mode).toBe("full");
          expect(builtFull.counts.thread).toBeGreaterThanOrEqual(1);
          expect(builtFull.counts.subagent).toBeGreaterThanOrEqual(1);
          for (const node of builtFull.index.values()) {
            expect(typeof node.shortLabel).toBe("string");
            expect((node.shortLabel ?? "").length).toBeGreaterThan(0);
            expect((node.shortLabel ?? "").length).toBeLessThanOrEqual(14);
          }

          // Navigate directly via navigateC4 helper & check children arrays
          const downStep = navigateC4(
            verifyStore,
            { nodeId: "c4:thread:claude-code-tui:proj-alpha", direction: "down", childId: "c4:session:claude-code-tui:proj-alpha:sess-1", mode: "full" },
            SERVICE_DIR,
          );
          expect(downStep.moved).toBe(true);
          expect(downStep.node.level).toBe("session");
          expect(downStep.node.metadata.depth).toBe(0);
          expect(downStep.node.metadata.isOrchestrator).toBe(true);
          expect(Array.isArray(downStep.children)).toBe(true);

          // Multi-thread same-sessionId collision regression check (proj-alpha/sess-1 vs proj-beta/sess-1)
          const betaAut = verifyStore.compileStructuredAndSave({
            name: "harness-session:claude-code-tui:proj-beta/sess-1:sub:qa-rev",
            machineKind: "moore",
            initialState: "INIT",
            states: [
              { id: "INIT", kind: "initial", output: "0", breakpointTools: [] },
              { id: "DONE", kind: "accept", output: "1", breakpointTools: [] },
            ],
            transitions: [{ from: "INIT", to: "DONE", event: "finish" }],
          });
          const defaultTree = buildC4Tree(verifyStore, SERVICE_DIR);
          const defaultHarness = defaultTree.index.get("c4:harness:claude-code-tui")!;
          const defaultIds = defaultHarness.children.map((c) => c.id);
          expect(new Set(defaultIds).size).toBe(defaultIds.length);
          const fullTree2 = buildC4Tree(verifyStore, SERVICE_DIR, { mode: "full" });
          const alphaSub = fullTree2.index.get("c4:subagent:claude-code-tui:proj-alpha:sess-1:sub:qa-rev");
          const betaSub = fullTree2.index.get("c4:subagent:claude-code-tui:proj-beta:sess-1:sub:qa-rev");
          expect(alphaSub).toBeDefined();
          expect(betaSub).toBeDefined();
          expect(alphaSub?.parentId).toBe("c4:session:claude-code-tui:proj-alpha:sess-1");
          expect(betaSub?.parentId).toBe("c4:session:claude-code-tui:proj-beta:sess-1");
          expect(alphaSub?.children.some((c) => c.id === `c4:automaton:${seededAutId}`)).toBe(true);
          expect(alphaSub?.children.some((c) => c.id === `c4:automaton:${betaAut.automatonId}`)).toBe(false);
          expect(betaSub?.children.some((c) => c.id === `c4:automaton:${betaAut.automatonId}`)).toBe(true);
        } finally {
          verifyStore.close();
        }

        // HTTP drill-down: context -> harness -> thread -> session -> subagent -> automaton -> state
        const drillChain: Array<{ from: string; childId: string; expectedLevel: string; expectedName?: string }> = [
          { from: "c4:context:claude", childId: "c4:harness:claude-code-tui", expectedLevel: "harness" },
          { from: "c4:harness:claude-code-tui", childId: "c4:thread:claude-code-tui:proj-alpha", expectedLevel: "thread", expectedName: "proj-alpha" },
          { from: "c4:thread:claude-code-tui:proj-alpha", childId: "c4:session:claude-code-tui:proj-alpha:sess-1", expectedLevel: "session", expectedName: "sess-1" },
          { from: "c4:session:claude-code-tui:proj-alpha:sess-1", childId: "c4:subagent:claude-code-tui:proj-alpha:sess-1:sub:qa-rev", expectedLevel: "subagent", expectedName: "qa-rev" },
          { from: "c4:subagent:claude-code-tui:proj-alpha:sess-1:sub:qa-rev", childId: `c4:automaton:${seededAutId}`, expectedLevel: "automaton" },
          { from: `c4:automaton:${seededAutId}`, childId: `c4:state:${seededAutId}:INIT`, expectedLevel: "state", expectedName: "INIT" },
        ];

        for (const hop of drillChain) {
          const nav = await fetch(`${running.url}/api/c4/navigate`, {
            method: "POST",
            headers: { "content-type": "application/json", origin: running.url, ...running.authHeaders },
            body: JSON.stringify({ nodeId: hop.from, direction: "down", childId: hop.childId, mode: "full" }),
          }).then((r) => r.json() as Promise<any>);
          expect(nav.ok, `down ${hop.from} -> ${hop.childId}`).toBe(true);
          expect(nav.moved).toBe(true);
          expect(nav.mode).toBe("full");
          expect(nav.node.id).toBe(hop.childId);
          expect(nav.node.level).toBe(hop.expectedLevel);
          expect(Array.isArray(nav.children)).toBe(true);
          expect(typeof nav.node.shortLabel).toBe("string");
          expect(nav.node.shortLabel.length).toBeGreaterThan(0);
          if (hop.expectedName) {
            expect(nav.node.name).toBe(hop.expectedName);
          }
          if (hop.expectedLevel === "session") {
            expect(nav.node.metadata.depth).toBe(0);
            expect(nav.node.metadata.isOrchestrator).toBe(true);
          }
          if (hop.expectedLevel === "subagent") {
            expect(nav.node.metadata.depth).toBe(1);
            expect(nav.node.metadata.isOrchestrator).toBe(false);
          }
        }

        // HTTP zoom back up from state all the way to context
        const zoomUpExpected = [
          { from: `c4:state:${seededAutId}:INIT`, expectedId: `c4:automaton:${seededAutId}`, expectedLevel: "automaton" },
          { from: `c4:automaton:${seededAutId}`, expectedId: "c4:subagent:claude-code-tui:proj-alpha:sess-1:sub:qa-rev", expectedLevel: "subagent" },
          { from: "c4:subagent:claude-code-tui:proj-alpha:sess-1:sub:qa-rev", expectedId: "c4:session:claude-code-tui:proj-alpha:sess-1", expectedLevel: "session" },
          { from: "c4:session:claude-code-tui:proj-alpha:sess-1", expectedId: "c4:thread:claude-code-tui:proj-alpha", expectedLevel: "thread" },
          { from: "c4:thread:claude-code-tui:proj-alpha", expectedId: "c4:harness:claude-code-tui", expectedLevel: "harness" },
          { from: "c4:harness:claude-code-tui", expectedId: "c4:context:claude", expectedLevel: "context" },
        ];
        for (const hop of zoomUpExpected) {
          const nav = await fetch(`${running.url}/api/c4/navigate`, {
            method: "POST",
            headers: { "content-type": "application/json", origin: running.url, ...running.authHeaders },
            body: JSON.stringify({ nodeId: hop.from, direction: "up", mode: "full" }),
          }).then((r) => r.json() as Promise<any>);
          expect(nav.ok, `up ${hop.from}`).toBe(true);
          expect(nav.moved).toBe(true);
          expect(nav.node.id).toBe(hop.expectedId);
          expect(nav.node.level).toBe(hop.expectedLevel);
          expect(Array.isArray(nav.children)).toBe(true);
          expect(typeof nav.node.shortLabel).toBe("string");
        }

        // HTTP GET /api/c4/tree?mode=full returns thread + subagent counts and children arrays
        const treeRes = await fetch(`${running.url}/api/c4/tree?nodeId=c4:thread:claude-code-tui:proj-alpha&mode=full`).then(
          (r) => r.json() as Promise<any>,
        );
        expect(treeRes.ok).toBe(true);
        expect(treeRes.mode).toBe("full");
        expect(treeRes.counts.thread).toBeGreaterThanOrEqual(1);
        expect(treeRes.counts.subagent).toBeGreaterThanOrEqual(1);
        expect(treeRes.root.id).toBe("c4:thread:claude-code-tui:proj-alpha");
        expect(treeRes.root.shortLabel).toBe("proj-alpha");
        expect(Array.isArray(treeRes.root.children)).toBe(true);
        expect(treeRes.root.children.some((c: any) => c.id === "c4:session:claude-code-tui:proj-alpha:sess-1")).toBe(true);
      } finally {
        running.stop();
        rmSync(dir, { recursive: true, force: true });
      }
    });
  });

  describe("5. Hook Bridge Policy & Static windowsHide: true Invariant", () => {
    test("assertAllowedHookCommand rejects unsafe commands, flags, directories, missing scripts, and blocked env vars", () => {
      const ws = makeTempDir("comb-hook-ws-");
      try {
        // Seed one valid script file to verify runner flag & env checks trigger cleanly
        const validScript = join(ws, "ok-hook.mjs");
        writeFileSync(validScript, "console.log('{}');\n", "utf8");

        const rejectedCommands: Array<{ cmd: string; label: string }> = [
          { cmd: "python -m http.server", label: "python -m module execution" },
          { cmd: "bun .", label: "directory target bun ." },
          { cmd: "node ./does-not-exist.mjs", label: "non-existent workspace script" },
          { cmd: `bun --inspect ${validScript}`, label: "--inspect flag" },
          { cmd: `node --env-file=.env ${validScript}`, label: "--env-file flag" },
          { cmd: `bun --preload=${validScript} ${validScript}`, label: "--preload flag" },
          { cmd: `node -e "process.exit(0)"`, label: "-e inline eval" },
        ];
        for (const item of rejectedCommands) {
          expectPolicyReject(() => assertAllowedHookCommand(ws, item.cmd), item.label);
        }

        // Blocked env overrides
        const blockedEnvKeys = [
          "PYTHONPATH",
          "NODE_PATH",
          "ELECTRON_RUN_AS_NODE",
          "BASH_ENV",
          "PSMODULEPATH",
        ];
        for (const key of blockedEnvKeys) {
          expectPolicyReject(
            () => assertAllowedHookCommand(ws, `bun ${validScript}`, undefined, { [key]: "1" }),
            `blocked env var ${key}`,
          );
        }
        expectPolicyReject(
          () =>
            assertAllowedHookCommand(ws, "bash -c id", undefined, {
              DEBUGGER_ALLOW_UNSAFE_HOOK_EXEC: "1",
            }),
          "removed unsafe hook exec bypass env var",
        );

        // Allowed workspace script with safe env var does not throw
        expect(() => assertAllowedHookCommand(ws, `bun ${validScript}`, undefined, { SAFE_FLAG: "1" })).not.toThrow();
      } finally {
        rmSync(ws, { recursive: true, force: true });
      }
    });

    test("static invariant: windowsHide: true present in harness-prober, hook-debugger, and TerminalServer", () => {
      const files = [
        resolve(SERVICE_DIR, "src/harness-prober.ts"),
        resolve(SERVICE_DIR, "../plugins/omc-hook-debugger/src/hook-debugger.ts"),
        resolve(SERVICE_DIR, "../../../dev/mount/terminal-attach/TerminalServer.ts"),
      ];
      for (const file of files) {
        const content = readFileSync(file, "utf8");
        expect(content, `${file} must set windowsHide: true`).toContain("windowsHide: true");
      }
    });
  });
});
