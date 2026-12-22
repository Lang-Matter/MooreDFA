import { afterEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadConfig } from "../opencode/lib/config.ts";
import { AUTOSTART_LOCK_NAME, acquireAutostartLease } from "../opencode/lib/lease.ts";
import {
  buildSessionAutomaton,
  compactTimestamp,
  extractSessionId,
  mapOpenCodeEvent,
  normalizeOpenCodeEvent,
  sanitizeSessionId,
  slugify,
} from "../opencode/lib/mapping.ts";
import { createSidecarServer } from "../opencode/lib/sidecar.ts";
import { atomicWriteJson, listSessionStates, newSessionState, readSessionState, writeSessionState } from "../opencode/lib/store.ts";

const tempDirs: string[] = [];
function makeTmp(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {}
  }
});

describe("combinatorial: atomicWriteJson & session store", () => {
  test("25 rapid sequential & parallel same-ms writes leave zero .tmp files and valid JSON", async () => {
    const dir = makeTmp("moore-atomic-");
    const target = path.join(dir, "state.json");

    for (let i = 0; i < 15; i++) {
      atomicWriteJson(target, { seq: i, tag: `seq-${i}`, nested: { ok: true } });
      const parsed = JSON.parse(fs.readFileSync(target, "utf8")) as { seq: number; tag: string };
      expect(parsed.seq).toBe(i);
      expect(parsed.tag).toBe(`seq-${i}`);
    }

    await Promise.all(
      Array.from({ length: 12 }, (_, idx) =>
        Promise.resolve().then(() => atomicWriteJson(target, { wave: "parallel", idx })),
      ),
    );
    const finalParsed = JSON.parse(fs.readFileSync(target, "utf8")) as { wave: string; idx: number };
    expect(finalParsed.wave).toBe("parallel");
    expect(finalParsed.idx).toBeGreaterThanOrEqual(0);
    expect(finalParsed.idx).toBeLessThan(12);

    const leftovers = fs.readdirSync(dir).filter((f) => f.endsWith(".tmp"));
    expect(leftovers).toEqual([]);

    const s1 = newSessionState("ses_test1", "aut-1", "2026-12-21T00:00:00.000Z");
    writeSessionState(dir, s1);
    const read = readSessionState(dir, "ses_test1", "aut-1");
    expect(read?.sessionID).toBe("ses_test1");
    expect(listSessionStates(dir).length).toBe(1);
    expect(readSessionState(dir, "missing", "aut-x")).toBeNull();
  });
});

describe("combinatorial: sidecar sticky-preserve stealth cache", () => {
  test("initial 404 keeps false, true sticks across 500/unreachable, explicit 200 false clears", async () => {
    const originalFetch = globalThis.fetch;
    const dataDir = makeTmp("moore-stealth-");

    let mode: "404" | "true" | "500" | "throw" | "false" = "404";
    let fetchCalls = 0;

    globalThis.fetch = (async (input: string | URL | Request) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.endsWith("/api/stealth")) {
        fetchCalls++;
        if (mode === "404") return new Response("not found", { status: 404 });
        if (mode === "500") return new Response("boom", { status: 500 });
        if (mode === "throw") throw new Error("ECONNREFUSED");
        if (mode === "true") {
          return new Response(JSON.stringify({ ok: true, stealth: { enabled: true } }), {
            status: 200,
            headers: { "content-type": "application/json" },
          });
        }
        return new Response(JSON.stringify({ ok: true, stealth: { enabled: false } }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      return new Response("unexpected", { status: 404 });
    }) as typeof fetch;

    let clock = 10_000;
    const origDateNow = Date.now;
    Date.now = () => clock;

    const fakeMoore = {
      async dispatch(verb: string) {
        if (verb === "compile") {
          return { ok: true, automaton: { automatonId: "aut-stealth", name: "n", currentState: "IDLE", stepCount: 0 } };
        }
        return { ok: true, automaton: { automatonId: "aut-stealth", name: "n", currentState: "ACTIVE", stepCount: 1 } };
      },
    };
    const noopCapture = async () => {
      throw new Error("should not capture in stealth");
    };
    const fakePublisher = {
      async publish() {
        return { pushed: false, error: null };
      },
    };

    const config = loadConfig({
      MOORE_DATA_DIR: dataDir,
      MOORE_SIDECAR_PORT: "0",
      MOORE_BASE_URL: "http://127.0.0.1:49999",
      MOORE_PUBLISH: "local",
      MOORE_SCREENSHOTS_DISABLED: "1",
      MOORE_WATCHDOG_POLL_MS: "0",
    });

    const handle = createSidecarServer(config, {
      moore: fakeMoore as any,
      capture: noopCapture as any,
      publisher: fakePublisher as any,
      now: () => new Date(clock),
    });

    try {
      // 1. Initial 404 -> non-stealth (sidecar omits `stealth:true` and hits screenshotsDisabled gate)
      mode = "404";
      clock += 5000;
      const r1 = await handle.processEvent({ type: "prompt", sessionID: "ses_s1" });
      expect(Boolean(r1.stealth)).toBe(false);
      expect(r1.skippedCapture).not.toBe(true);
      expect(r1.captureError).toContain("MOORE_SCREENSHOTS_DISABLED");
      expect(fetchCalls).toBe(1);

      // 2. Explicit 200 true -> stealth true
      mode = "true";
      clock += 5000;
      const r2 = await handle.processEvent({ type: "prompt", sessionID: "ses_s1" });
      expect(r2.ok).toBe(true);
      expect(r2.stealth).toBe(true);
      expect(r2.skippedCapture).toBe(true);
      expect(fetchCalls).toBe(2);

      // 3. Subsequent 500 after TTL -> MUST preserve true (do NOT fail open!)
      mode = "500";
      clock += 5000;
      const r3 = await handle.processEvent({ type: "prompt", sessionID: "ses_s1" });
      expect(r3.stealth).toBe(true);
      expect(fetchCalls).toBe(3);

      // 4. Subsequent 404 while already true -> MUST preserve true!
      mode = "404";
      clock += 5000;
      const r4 = await handle.processEvent({ type: "prompt", sessionID: "ses_s1" });
      expect(r4.stealth).toBe(true);
      expect(fetchCalls).toBe(4);

      // 5. Subsequent network error / unreachable -> MUST preserve true!
      mode = "throw";
      clock += 5000;
      const r5 = await handle.processEvent({ type: "prompt", sessionID: "ses_s1" });
      expect(r5.stealth).toBe(true);
      expect(fetchCalls).toBe(5);

      // 6. Within 2500ms TTL cache hit -> preserves true without refetch
      clock += 500;
      const r6 = await handle.processEvent({ type: "prompt", sessionID: "ses_s1" });
      expect(r6.stealth).toBe(true);
      expect(fetchCalls).toBe(5);

      // 7. Explicit 200 false after TTL -> clears stealth to false
      mode = "false";
      clock += 5000;
      const r7 = await handle.processEvent({ type: "prompt", sessionID: "ses_s1" });
      expect(Boolean(r7.stealth)).toBe(false);
      expect(r7.skippedCapture).not.toBe(true);
      expect(r7.captureError).toContain("MOORE_SCREENSHOTS_DISABLED");
      expect(fetchCalls).toBe(6);

      // 8. Unmapped event returns accepted: false cleanly
      const r8 = await handle.processEvent({ type: "bogus.event", sessionID: "ses_s1" });
      expect(r8.ok).toBe(true);
      expect(r8.accepted).toBe(false);
    } finally {
      handle.stop();
      globalThis.fetch = originalFetch;
      Date.now = origDateNow;
    }
  });
});

describe("combinatorial: mapping.ts edge matrix", () => {
  test("event mappings, session ID sanitization, Windows reserved names, extractors, and timestamps", () => {
    const mapped: Array<{ type: string; stepEvent: string | null; change: boolean }> = [
      { type: "prompt", stepEvent: "prompt", change: true },
      { type: "tool.execute.after", stepEvent: "tool", change: true },
      { type: "tool", stepEvent: "tool", change: true },
      { type: "session.idle", stepEvent: "idle", change: true },
      { type: "idle", stepEvent: "idle", change: true },
      { type: "session.complete", stepEvent: "complete", change: true },
      { type: "complete", stepEvent: "complete", change: true },
      { type: "manual.capture", stepEvent: null, change: true },
    ];
    for (const tc of mapped) {
      const ev = normalizeOpenCodeEvent({ type: tc.type, sessionID: "ses_abc", tool: "Bash", reason: "snap" });
      const m = mapOpenCodeEvent(ev);
      expect(m).not.toBeNull();
      expect(m!.stepEvent).toBe(tc.stepEvent);
      expect(m!.change).toBe(tc.change);
    }
    expect(mapOpenCodeEvent(normalizeOpenCodeEvent({ type: "unknown.kind" }))).toBeNull();

    const reserved = ["CON", "prn", "AUX", "nul", "COM1", "com9", "LPT1", "lpt9"];
    for (const name of reserved) {
      const clean = sanitizeSessionId(name);
      expect(clean).toBe(`session_${name}`);
    }
    expect(sanitizeSessionId(null)).toBe("unknown");
    expect(sanitizeSessionId("   ")).toBe("unknown");
    expect(sanitizeSessionId("a/b\\c:d*e")).toBe("a_b_c_d_e");
    expect(sanitizeSessionId("x".repeat(200)).length).toBe(96);

    expect(slugify("  Hello, World!!  ")).toBe("hello-world");
    expect(slugify("***", "fb")).toBe("fb");
    expect(slugify("a".repeat(80)).length).toBe(40);

    const extractCases: Array<[unknown, string | null]> = [
      [null, null],
      ["str", null],
      [{ sessionID: "s1" }, "s1"],
      [{ sessionId: "s2" }, "s2"],
      [{ session_id: "s3" }, "s3"],
      [{ session: { id: "s4" } }, "s4"],
      [{ info: { sessionID: "s5" } }, "s5"],
      [{ info: { id: "ses_info123" } }, "ses_info123"],
      [{ info: { id: "not_ses" } }, null],
      [{ properties: { sessionID: "s6" } }, "s6"],
      [{ properties: { sessionId: "s7" } }, "s7"],
      [{ property: { sessionID: "s8" } }, "s8"],
      [{ path: { id: "s9" } }, "s9"],
      [{ id: "ses_root123" }, "ses_root123"],
      [{ id: "plain" }, null],
    ];
    for (const [input, expected] of extractCases) {
      expect(extractSessionId(input)).toBe(expected);
    }

    const aut = buildSessionAutomaton("CON");
    expect(aut.name).toBe("harness-session:opencode-tui:session_CON");
    expect(aut.naturalLanguage).toContain("Start at IDLE.");
    expect(aut.naturalLanguage).toContain("Accept at DONE.");

    const stamp = compactTimestamp("2026-12-21T03:04:05.067Z");
    expect(stamp).toBe("20261221-030405067");
  });
});

describe("combinatorial: lease.ts & config.ts edge matrix", () => {
  test("fresh, live, expired, and dead-pid lease acquisition", () => {
    const dir = makeTmp("moore-lease-");
    const t0 = 1_000_000;
    expect(acquireAutostartLease(dir, t0, process.pid, 15_000)).toBe(true);
    // Live own-pid inside lease window -> blocked
    expect(acquireAutostartLease(dir, t0 + 1_000, process.pid, 15_000)).toBe(false);
    // Expired age -> stolen & re-acquired
    expect(acquireAutostartLease(dir, t0 + 20_000, process.pid, 15_000)).toBe(true);

    // Dead PID inside lease window -> stolen immediately
    const lockDir = path.join(dir, AUTOSTART_LOCK_NAME);
    fs.writeFileSync(path.join(lockDir, "lease.json"), JSON.stringify({ pid: 99999999, at: t0 + 20_000 }), "utf8");
    expect(acquireAutostartLease(dir, t0 + 20_100, process.pid, 15_000)).toBe(true);

    // Corrupt lease.json -> stolen immediately
    fs.writeFileSync(path.join(lockDir, "lease.json"), "{corrupt", "utf8");
    expect(acquireAutostartLease(dir, t0 + 20_200, process.pid, 15_000)).toBe(true);
  });

  test("loadConfig combinatorial defaults, booleans, ports, modes, and watchdog edge cases", () => {
    const defaults = loadConfig({});
    expect(defaults.sidecarHost).toBe("127.0.0.1");
    expect(defaults.sidecarPort).toBe(4139);
    expect(defaults.publishMode).toBe("local");
    expect(defaults.screenshotRepo).toBe("");
    expect(defaults.screenshotsDisabled).toBe(true);
    expect(defaults.captureMode).toBe("moore");
    expect(defaults.sidecarAutostart).toBe(true);
    expect(defaults.disabled).toBe(false);
    expect(defaults.watchdogPollMs).toBe(30_000);
    expect(defaults.watchdogStallMs).toBe(60_000);

    const custom = loadConfig({
      MOORE_SIDECAR_HOST: "localhost",
      MOORE_SIDECAR_PORT: "0",
      MOORE_BASE_URL: "http://127.0.0.1:4129///",
      MOORE_CAPTURE_MODE: "BOTH",
      MOORE_PUBLISH: "local",
      MOORE_SIDECAR_AUTOSTART: "off",
      MOORE_OPENCODE_DISABLED: "yes",
      MOORE_WATCHDOG_POLL_MS: "0",
      MOORE_WATCHDOG_STALL_MS: "-5",
    });
    expect(custom.sidecarPort).toBe(0);
    expect(custom.mooreBaseUrl).toBe("http://127.0.0.1:4129");
    expect(custom.captureMode).toBe("both");
    expect(custom.publishMode).toBe("local");
    expect(custom.sidecarAutostart).toBe(false);
    expect(custom.disabled).toBe(true);
    expect(custom.watchdogPollMs).toBe(0);
    expect(custom.watchdogStallMs).toBe(60_000);

    const invalid = loadConfig({
      MOORE_SIDECAR_PORT: "99999",
      MOORE_CAPTURE_MODE: "invalid",
      MOORE_PUBLISH: "s3",
      MOORE_WATCHDOG_POLL_MS: "NaN",
    });
    expect(invalid.sidecarPort).toBe(4139);
    expect(invalid.captureMode).toBe("moore");
    expect(invalid.publishMode).toBe("local");
    expect(invalid.watchdogPollMs).toBe(30_000);
  });
});
