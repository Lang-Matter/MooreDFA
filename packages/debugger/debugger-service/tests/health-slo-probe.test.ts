import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { HealthSloProbe } from "../src/health-slo-probe.ts";
import { UiLivestreamHub } from "../src/livestream-hub.ts";
import { startDebuggerServer } from "../server.ts";

const SERVICE_DIR = resolve(import.meta.dir, "..");

function snapshotDisk(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (!existsSync(dir)) return out;
  const walk = (current: string) => {
    for (const entry of readdirSync(current, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const full = join(current, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile()) {
        const st = statSync(full);
        const hash = createHash("sha256").update(readFileSync(full)).digest("hex");
        out[full.slice(dir.length)] = `${st.size}:${st.mtimeMs}:${hash}`;
      }
    }
  };
  walk(dir);
  return out;
}

function p95NearestRank(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.ceil(sorted.length * 0.95) - 1] ?? 0;
}

describe("HealthSloProbe", () => {
  test("is <= 60 non-blank LOC with four 128-slot rings and exact trailing-128 p95/max/count", () => {
    const source = readFileSync(join(SERVICE_DIR, "src", "health-slo-probe.ts"), "utf8");
    const nonBlankLoc = source.split("\n").filter((line) => line.trim().length > 0).length;
    expect(nonBlankLoc).toBeLessThanOrEqual(60);
    expect(source).toContain("new Float64Array(CAPACITY)");
    expect(source).toContain("const CAPACITY = 128");

    const probe = new HealthSloProbe();
    const empty = probe.snapshot();
    for (const bucket of ["health", "step_c4", "sqlite_ro", "ui_frame"] as const) {
      expect(empty[bucket]).toEqual({ p95: 0, max: 0, count: 0 });
    }
    expect(empty.sseClients).toBe(0);
    expect(empty.sseEvictions).toBe(0);
    expect(empty.zeroToleranceViolations).toBe(0);

    const samples = Array.from({ length: 200 }, (_, i) => (i % 100) / 10 + i * 0.001);
    for (const value of samples) probe.record("health", value);
    const trailing = samples.slice(-128);
    const health = probe.snapshot().health;
    expect(health.count).toBe(128);
    expect(health.max).toBe(Math.max(...trailing));
    expect(health.p95).toBe(p95NearestRank(trailing));
    expect(health.p95).not.toBe(p95NearestRank(samples));

    for (let i = 1; i <= 100; i += 1) probe.record("sqlite_ro", i);
    const sqlite = probe.snapshot().sqlite_ro;
    expect(sqlite).toEqual({ p95: 95, max: 100, count: 100 });
    expect(probe.snapshot().step_c4).toEqual({ p95: 0, max: 0, count: 0 });
    expect(probe.snapshot().ui_frame).toEqual({ p95: 0, max: 0, count: 0 });

    probe.record("step_c4", 12.5);
    probe.record("ui_frame", 4.25);
    expect(probe.snapshot().step_c4).toEqual({ p95: 12.5, max: 12.5, count: 1 });
    expect(probe.snapshot().ui_frame).toEqual({ p95: 4.25, max: 4.25, count: 1 });
  });

  test("counts zero-tolerance violations and merges external SSE hub counters", () => {
    const probe = new HealthSloProbe(() => ({ sseClients: 2, sseEvictions: 3 }));
    probe.record("health", Number.NaN);
    probe.record("health", -1);
    probe.recordZeroToleranceViolation();
    const snap = probe.snapshot();
    expect(snap.health).toEqual({ p95: 0, max: 0, count: 0 });
    expect(snap.zeroToleranceViolations).toBe(3);
    expect(snap.sseClients).toBe(2);
    expect(snap.sseEvictions).toBe(3);
  });

  test("snapshot stays under 10ms with pre-allocated rings on record", () => {
    const probe = new HealthSloProbe();
    for (let i = 0; i < 128; i += 1) {
      for (const bucket of ["health", "step_c4", "sqlite_ro", "ui_frame"] as const) {
        probe.record(bucket, (i * 37) % 100 + 0.5);
      }
    }
    for (let i = 0; i < 25; i += 1) probe.snapshot();
    const durations: number[] = [];
    for (let i = 0; i < 25; i += 1) {
      const started = performance.now();
      const snap = probe.snapshot();
      durations.push(performance.now() - started);
      expect(snap.health.count).toBe(128);
    }
    durations.sort((a, b) => a - b);
    expect(durations[Math.floor(durations.length / 2)]).toBeLessThan(10);
    expect(durations[0]).toBeLessThan(10);
  });

  test("source uses Float64Array rings and no Array/sort allocations in record()/snapshot()", () => {
    const src = readFileSync(new URL("../src/health-slo-probe.ts", import.meta.url), "utf8");
    expect(src).toContain("new Float64Array(CAPACITY)");
    const recordBody = src.slice(src.indexOf("record(bucket: SloBucket"), src.indexOf("recordZeroToleranceViolation()"));
    const snapshotBody = src.slice(src.indexOf("snapshot(): SloSnapshot"));
    for (const body of [recordBody, snapshotBody]) {
      expect(body).not.toMatch(/new\s+Array\b/);
      expect(body).not.toContain(".sort(");
    }
  });

  test("UiLivestreamHub exposes live client and eviction counters", async () => {
    const dir = mkdtempSync(join(tmpdir(), "i101-hub-"));
    const hub = new UiLivestreamHub(dir);
    try {
      expect(hub.clientCount).toBe(0);
      expect(hub.evictionCount).toBe(0);
      const ac = new AbortController();
      const response = hub.createSseResponse({}, ac.signal);
      const reader = response.body!.getReader();
      const hello = new TextDecoder().decode((await reader.read()).value);
      expect(hello).toContain("event: hello");
      expect(hub.clientCount).toBe(1);
      ac.abort();
      await reader.cancel().catch(() => {});
      expect(hub.clientCount).toBe(0);
      expect(hub.evictionCount).toBe(1);
    } finally {
      hub.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("/api/health and /api/health?slo=1", () => {
  test("bare health stays redacted; slo snapshot requires cookie/Bearer, exposes rings, and writes zero bytes", async () => {
    const dir = mkdtempSync(join(tmpdir(), "i101-slo-http-"));
    const running = startDebuggerServer({
      port: 0,
      hostname: "127.0.0.1",
      workspaceRoot: SERVICE_DIR,
      dbPath: join(dir, "debugger.sqlite"),
    });
    try {
      const bare = await fetch(`${running.url}/api/health`);
      expect(bare.status).toBe(200);
      expect(bare.headers.get("access-control-allow-origin")).toBeNull();
      const bareText = await bare.text();
      expect(bareText).not.toContain("sqlitePath");
      const bareBody = JSON.parse(bareText) as Record<string, unknown>;
      expect(bareBody.ok).toBe(true);
      expect(bareBody.service).toBe("service:debugger");
      expect(bareBody.port).toBe(running.port);
      expect(bareBody.dbHealthy).toBe(true);
      expect(bareBody.health).toBeUndefined();
      expect(bareBody.step_c4).toBeUndefined();

      const unauth = await fetch(`${running.url}/api/health?slo=1`);
      expect(unauth.status).toBe(401);

      const wrongCookie = await fetch(`${running.url}/api/health?slo=1`, {
        headers: { cookie: `moore_session=${"0".repeat(64)}` },
      });
      expect(wrongCookie.status).toBe(401);

      const queryToken = await fetch(`${running.url}/api/health?slo=1&token=${running.token}`);
      expect(queryToken.status).toBe(401);

      const foreignCookie = await fetch(`${running.url}/api/health?slo=1`, {
        headers: { cookie: running.sessionCookie, origin: "https://evil.example" },
      });
      expect(foreignCookie.status).toBe(403);
      expect(foreignCookie.headers.get("access-control-allow-origin")).toBeNull();

      const foreignBearer = await fetch(`${running.url}/api/health?slo=1`, {
        headers: { ...running.authHeaders, origin: "https://evil.example" },
      });
      expect(foreignBearer.status).toBe(403);

      const root = await fetch(`${running.url}/`);
      expect(root.status).toBe(200);
      expect(root.headers.get("set-cookie")).toBe(
        `moore_session=${running.token}; HttpOnly; SameSite=Strict; Path=/`,
      );

      const c4 = await fetch(`${running.url}/api/c4/tree?mode=full`, { headers: running.authHeaders });
      expect(c4.status).toBe(200);
      await fetch(`${running.url}/api/health`);

      const adminBefore = await fetch(`${running.url}/api/health?slo=1`, { headers: running.authHeaders });
      expect(adminBefore.status).toBe(200);
      const adminBody = (await adminBefore.json()) as Record<string, any>;
      expect(adminBody.ok).toBe(true);
      for (const bucket of ["health", "step_c4", "sqlite_ro", "ui_frame"]) {
        expect(typeof adminBody[bucket]?.p95).toBe("number");
        expect(typeof adminBody[bucket]?.max).toBe("number");
        expect(typeof adminBody[bucket]?.count).toBe("number");
        expect(adminBody[bucket].count).toBeGreaterThan(0);
        expect(adminBody[bucket].p95).toBeLessThanOrEqual(adminBody[bucket].max);
      }
      expect(adminBody.sseClients).toBe(0);
      expect(adminBody.sseEvictions).toBe(0);
      expect(adminBody.zeroToleranceViolations).toBeGreaterThanOrEqual(1);

      const diskBefore = snapshotDisk(dir);
      for (let i = 0; i < 5; i += 1) {
        const viaCookie = await fetch(`${running.url}/api/health?slo=1`, {
          headers: { cookie: running.sessionCookie, origin: running.url },
        });
        expect(viaCookie.status).toBe(200);
        expect(viaCookie.headers.get("access-control-allow-origin")).toBe(running.url);
        expect(viaCookie.headers.get("access-control-allow-origin")).not.toBe("*");
        const body = (await viaCookie.json()) as Record<string, any>;
        expect(body.buckets).toBeUndefined();
        expect(body.health.count).toBeGreaterThan(0);
      }
      const diskAfter = snapshotDisk(dir);
      expect(diskAfter).toEqual(diskBefore);
    } finally {
      running.stop();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
