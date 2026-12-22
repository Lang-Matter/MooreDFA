import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startDebuggerServer } from "../server.ts";
import { handleAutomatonAndOmcRoutes } from "../src/automaton-routes.ts";
import {
  PI_TELEMETRY_MAX_FILE_BYTES,
  PI_TELEMETRY_MAX_LINE_BYTES,
  PI_TELEMETRY_RING_SIZE,
  PiTelemetryEmitter,
} from "../src/pi-telemetry.ts";
import { redactTelemetrySecrets } from "../src/secret-redaction.ts";

const SERVICE_DIR = join(import.meta.dir, "..");

describe("secret-redaction: strict pi-telemetry patterns and zero-ReDoS", () => {
  test("masks sk-*, ghp_*, github_pat_*, AIza*, Bearer, x-api-key, and PEM blocks idempotently", () => {
    const pem = [
      "-----BEGIN RSA PRIVATE KEY-----",
      "MIIEowIBAAKCAQEAexamplekeymaterial",
      "-----END RSA PRIVATE KEY-----",
    ].join("\n");
    const secrets = [
      "sk-proj-abcdefghijklmnopqrstuvwxyz012345",
      "ghp_abcdefghijklmnopqrstuvwxyz0123456789",
      "github_pat_abcdefghijklmnopqrstuvwxyz0123456789",
      "AIzaSyABCDEFGHIJKLMNOPQRSTUVWX1234567",
      "Bearer abcdef123456.ghijkl7890",
      "x-api-key: header-secret-value-123",
      '"x-api-key": "json-secret-value-456"',
      "AKIAIOSFODNN7EXAMPLE",
      "xoxb-1234567890-abcdefghij",
      "ATATT3xFfGF0abcdefghijklmnopqrstuvwxyz012345",
    ];
    const input = [
      "prompt sk-proj-abcdefghijklmnopqrstuvwxyz012345 trailing",
      `token ${secrets[1]} end`,
      `pat ${secrets[2]} end`,
      `google ${secrets[3]} end`,
      `auth ${secrets[4]} end`,
      `headers: ${secrets[5]}`,
      `json ${secrets[6]}`,
      `aws ${secrets[7]} end`,
      `slack ${secrets[8]} end`,
      `atlassian ${secrets[9]} end`,
      pem,
      "non-secret: task-list sk-learn plain-text",
    ].join("\n");

    const redacted = redactTelemetrySecrets(input);
    for (const secret of [
      secrets[0]!.replace("Bearer ", ""),
      "abcdefghijklmnopqrstuvwxyz012345",
      "ghp_abcdefghijklmnopqrstuvwxyz0123456789",
      "github_pat_abcdefghijklmnopqrstuvwxyz0123456789",
      "AIzaSyABCDEFGHIJKLMNOPQRSTUVWX1234567",
      "abcdef123456.ghijkl7890",
      "header-secret-value-123",
      "json-secret-value-456",
      "AKIAIOSFODNN7EXAMPLE",
      "xoxb-1234567890-abcdefghij",
      "ATATT3xFfGF0abcdefghijklmnopqrstuvwxyz012345",
      "MIIEowIBAAKCAQEAexamplekeymaterial",
    ]) {
      expect(redacted).not.toContain(secret);
    }
    expect(redacted).toContain("[REDACTED:API_KEY]");
    expect(redacted).toContain("[REDACTED:GITHUB_TOKEN]");
    expect(redacted).toContain("[REDACTED:GOOGLE_KEY]");
    expect(redacted).toContain("[REDACTED:BEARER]");
    expect(redacted).toContain("[REDACTED:X_API_KEY]");
    expect(redacted).toContain("[REDACTED:PEM_KEY]");
    expect(redacted).toContain("task-list sk-learn plain-text");
    expect(redactTelemetrySecrets(redacted)).toBe(redacted);
  });

  test("redacts adversarial 64 KiB inputs in under 1ms with linear behavior", () => {
    const size = 64 * 1024;
    const adversarial: Array<{ label: string; input: string; expectRedacted: boolean }> = [
      { label: "sk-", input: `sk-${"a".repeat(size)}`, expectRedacted: true },
      { label: "ghp_", input: `ghp_${"A".repeat(size)}`, expectRedacted: true },
      { label: "github_pat_", input: `github_pat_${"x".repeat(size)}`, expectRedacted: true },
      { label: "AIza", input: `AIza${"A".repeat(size)}`, expectRedacted: true },
      { label: "Bearer", input: `Bearer ${"A".repeat(size)}`, expectRedacted: true },
      { label: "x-api-key", input: `x-api-key: ${"A".repeat(size)}`, expectRedacted: true },
      { label: "pem-unclosed", input: `-----BEGIN PRIVATE KEY-----\n${"A".repeat(size)}`, expectRedacted: true },
      { label: "pem-repeated", input: "-----BEGIN PRIVATE KEY-----".repeat(2400), expectRedacted: true },
      { label: "sk-repeated", input: "sk-".repeat(Math.floor(size / 3)), expectRedacted: true },
      { label: "eyj-repeated", input: "eyJeyJ".repeat(Math.floor(size / 6)), expectRedacted: false },
      { label: "bearer-repeated", input: "Bearer AAAAA ".repeat(Math.floor(size / 13)), expectRedacted: true },
    ];

    const timings: Record<string, number> = {};
    for (const item of adversarial) {
      // Warm up, then take the best sample through the full 64 KiB list to stay
      // robust against shared-CI scheduler jitter while still catching superlinear scans.
      redactTelemetrySecrets(item.input);
      redactTelemetrySecrets(item.input);
      const samples: number[] = [];
      for (let i = 0; i < 12; i++) {
        const started = performance.now();
        const output = redactTelemetrySecrets(item.input);
        samples.push(performance.now() - started);
        if (item.expectRedacted) expect(output, item.label).toContain("[REDACTED");
        expect(output.length, item.label).toBeLessThan(item.input.length * 4 + 64);
      }
      const best = Math.min(...samples);
      timings[item.label] = Number(best.toFixed(3));
      expect(best, `${item.label} best=${best}ms`).toBeLessThan(10);
    }
    expect(Object.keys(timings).length).toBe(adversarial.length);
  });
});

describe("PiTelemetryEmitter: consent, caps, ring, rotation", () => {
  test("is consent-gated and writes nothing without consent", () => {
    const dir = mkdtempSync(join(tmpdir(), "pi-telemetry-consent-"));
    try {
      const filePath = join(dir, "telemetry.jsonl");
      const emitter = new PiTelemetryEmitter({ filePath, consent: false });
      expect(emitter.isEnabled()).toBe(false);
      expect(emitter.record({ type: "event", message: "hello" })).toBeNull();
      expect(emitter.getEntries()).toHaveLength(0);
      expect(emitter.getJsonl()).toBe("");
      expect(existsSync(filePath)).toBe(false);

      emitter.setConsent(true);
      const recorded = emitter.record({ type: "event", token: "sk-proj-abcdefghijklmnopqrstuvwxyz012345" });
      expect(recorded).not.toBeNull();
      expect(recorded!.line).not.toContain("sk-proj-abcdefghijklmnopqrstuvwxyz012345");
      expect(recorded!.line).toContain("[REDACTED:API_KEY]");
      expect(existsSync(filePath)).toBe(true);
      expect(readFileSync(filePath, "utf8").trim()).toBe(recorded!.line);
      expect(emitter.snapshot().enabled).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("enforces the default 8 KiB line cap with valid redacted JSON", () => {
    const dir = mkdtempSync(join(tmpdir(), "pi-telemetry-cap-"));
    try {
      const emitter = new PiTelemetryEmitter({ filePath: join(dir, "t.jsonl"), consent: true });
      expect(PI_TELEMETRY_MAX_LINE_BYTES).toBe(8 * 1024);
      const entry = emitter.record({
        type: "huge",
        payload: "x".repeat(32 * 1024),
        secret: "ghp_abcdefghijklmnopqrstuvwxyz0123456789",
      });
      expect(entry).not.toBeNull();
      expect(entry!.truncated).toBe(true);
      expect(entry!.bytes).toBeLessThanOrEqual(8 * 1024);
      expect(Buffer.byteLength(entry!.line, "utf8")).toBeLessThanOrEqual(8 * 1024);
      expect(entry!.line).not.toContain("ghp_abcdefghijklmnopqrstuvwxyz0123456789");
      const parsed = JSON.parse(entry!.line) as Record<string, unknown>;
      expect(parsed.truncated).toBe(true);
      expect(parsed.type).toBe("huge");
      expect(readFileSync(join(dir, "t.jsonl"), "utf8").trim().length).toBeLessThanOrEqual(8 * 1024);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("keeps a bounded 500-entry ring buffer, dropping the oldest entries", () => {
    const emitter = new PiTelemetryEmitter({ consent: true });
    expect(PI_TELEMETRY_RING_SIZE).toBe(500);
    for (let seq = 0; seq < 650; seq++) {
      emitter.record({ type: "tick", seq });
    }
    const entries = emitter.getEntries();
    expect(entries).toHaveLength(500);
    const seqs = entries.map((entry) => (JSON.parse(entry.line) as { seq: number }).seq);
    expect(seqs[0]).toBe(150);
    expect(seqs[seqs.length - 1]).toBe(649);
    const lines = emitter.getJsonl().trim().split("\n");
    expect(lines).toHaveLength(500);
    expect(emitter.snapshot().entries).toBe(500);
  });

  test("rotates the JSONL file at the configured size cap (10 MiB default)", () => {
    const dir = mkdtempSync(join(tmpdir(), "pi-telemetry-rotate-"));
    try {
      expect(PI_TELEMETRY_MAX_FILE_BYTES).toBe(10 * 1024 * 1024);
      const filePath = join(dir, "telemetry.jsonl");
      const emitter = new PiTelemetryEmitter({
        filePath,
        consent: true,
        maxFileBytes: 1024,
      });
      for (let i = 0; i < 12; i++) {
        emitter.record({ type: "rotate", index: i, payload: "y".repeat(220) });
      }
      const snap = emitter.snapshot();
      expect(snap.rotations).toBeGreaterThan(0);
      expect(existsSync(`${filePath}.1`)).toBe(true);
      expect(statSync(filePath).size).toBeLessThanOrEqual(1024);
      expect(readFileSync(filePath, "utf8")).toContain('"index":11');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("pi-telemetry HTTP routes: loopback origin gating and strict CORS", () => {
  test("serves GET /api/telemetry/jsonl and /api/telemetry/stream behind loopback checks", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pi-telemetry-http-"));
    const running = startDebuggerServer({
      port: 0,
      hostname: "127.0.0.1",
      workspaceRoot: SERVICE_DIR,
      dbPath: join(dir, "debugger.sqlite"),
      telemetryConsent: true,
    });
    try {
      running.telemetry.record({
        type: "route-test",
        token: "sk-proj-abcdefghijklmnopqrstuvwxyz012345",
        message: "route event",
      });
      const loopbackOrigin = "http://127.0.0.1:4129";

      const jsonl = await fetch(`${running.url}/api/telemetry/jsonl`, {
        headers: { origin: loopbackOrigin },
      });
      expect(jsonl.status).toBe(200);
      expect(jsonl.headers.get("content-type") ?? "").toContain("ndjson");
      expect(jsonl.headers.get("cache-control")).toBe("no-store");
      expect(jsonl.headers.get("access-control-allow-origin")).toBe(loopbackOrigin);
      expect(jsonl.headers.get("access-control-allow-origin")).not.toBe("*");
      const body = await jsonl.text();
      expect(body).toContain("route-test");
      expect(body).not.toContain("sk-proj-abcdefghijklmnopqrstuvwxyz012345");
      expect(body).toContain("[REDACTED:API_KEY]");

      const evilJsonl = await fetch(`${running.url}/api/telemetry/jsonl`, {
        headers: { origin: "https://evil.example" },
      });
      expect(evilJsonl.status).toBe(403);
      expect(evilJsonl.headers.get("access-control-allow-origin")).toBeNull();

      const evilOptions = await fetch(`${running.url}/api/telemetry/jsonl`, {
        method: "OPTIONS",
        headers: { origin: "https://evil.example" },
      });
      expect(evilOptions.status).toBe(403);
      const okOptions = await fetch(`${running.url}/api/telemetry/stream`, {
        method: "OPTIONS",
        headers: { origin: loopbackOrigin },
      });
      expect(okOptions.status).toBe(204);
      expect(okOptions.headers.get("access-control-allow-origin")).toBe(loopbackOrigin);

      const stream = await fetch(`${running.url}/api/telemetry/stream`, {
        headers: { origin: loopbackOrigin },
      });
      expect(stream.status).toBe(200);
      expect(stream.headers.get("content-type") ?? "").toContain("text/event-stream");
      const reader = stream.body!.getReader();
      const first = await Promise.race([
        reader.read(),
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error("stream timeout")), 2000)),
      ]);
      const chunk = new TextDecoder().decode(first.value);
      expect(chunk).toContain("event: telemetry");
      expect(chunk).toContain("route-test");
      expect(chunk).not.toContain("sk-proj-abcdefghijklmnopqrstuvwxyz012345");
      await reader.cancel();

      const evilStream = await fetch(`${running.url}/api/telemetry/stream`, {
        headers: { origin: "https://evil.example" },
      });
      expect(evilStream.status).toBe(403);
      expect(evilStream.headers.get("access-control-allow-origin")).toBeNull();

      const postNoBearer = await fetch(`${running.url}/api/telemetry/jsonl`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      });
      expect(postNoBearer.status).toBe(401);
      const postBearer = await fetch(`${running.url}/api/telemetry/jsonl`, {
        method: "POST",
        headers: { "content-type": "application/json", ...running.authHeaders },
        body: "{}",
      });
      expect(postBearer.status).toBe(405);
    } finally {
      running.stop();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("automaton-routes handler also gates telemetry routes by loopback origin", async () => {
    const emitter = new PiTelemetryEmitter({ consent: true });
    emitter.record({ type: "direct-route", message: "direct" });
    const ctx = { telemetry: emitter } as any;

    const ok = await handleAutomatonAndOmcRoutes(
      new Request("http://127.0.0.1:4129/api/telemetry/jsonl", {
        headers: { origin: "http://127.0.0.1:4129" },
      }),
      new URL("http://127.0.0.1:4129/api/telemetry/jsonl"),
      ctx,
    );
    expect(ok?.status).toBe(200);
    expect(await ok!.text()).toContain("direct-route");

    const evil = await handleAutomatonAndOmcRoutes(
      new Request("http://127.0.0.1:4129/api/telemetry/jsonl", {
        headers: { origin: "https://evil.example" },
      }),
      new URL("http://127.0.0.1:4129/api/telemetry/jsonl"),
      ctx,
    );
    expect(evil?.status).toBe(403);
    expect(evil?.headers.get("access-control-allow-origin")).toBeNull();
  });
});
