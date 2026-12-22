// windows-hide-guard: exempt-test-fixture
import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { createTerminalServer } from "../TerminalServer.ts";
import {
  buildTmuxAttachCommand,
  clampResize,
  createDebouncedResize,
  isAllowedOrigin,
  isValidSession,
  normalizeLoopbackOrigin,
  tokenMatches,
} from "../security.ts";

const here = import.meta.dir;
const publicDir = join(here, "..", "public");

describe("terminal-attach security helpers", () => {
  test("validates tmux session names against the strict allowlist", () => {
    expect(isValidSession("moore")).toBe(true);
    expect(isValidSession("agents-1")).toBe(true);
    expect(isValidSession("team_run.01")).toBe(true);
    expect(isValidSession("a".repeat(64))).toBe(true);
    expect(isValidSession("")).toBe(false);
    expect(isValidSession("a".repeat(65))).toBe(false);
    expect(isValidSession("bad session")).toBe(false);
    expect(isValidSession("bad;id")).toBe(false);
    expect(isValidSession("$(id)")).toBe(false);
    expect(isValidSession("session\nname")).toBe(false);
  });

  test("accepts only strict loopback Origin values (and non-browser requests without Origin)", () => {
    expect(isAllowedOrigin(null)).toBe(true);
    expect(isAllowedOrigin(undefined)).toBe(true);
    expect(isAllowedOrigin("http://127.0.0.1:4186")).toBe(true);
    expect(isAllowedOrigin("http://localhost:4129")).toBe(true);
    expect(isAllowedOrigin("https://[::1]:4186")).toBe(true);
    expect(normalizeLoopbackOrigin("http://127.0.0.1:4186")).toBe("http://127.0.0.1:4186");
    expect(isAllowedOrigin("")).toBe(false);
    expect(isAllowedOrigin("null")).toBe(false);
    expect(isAllowedOrigin("https://evil.example")).toBe(false);
    expect(isAllowedOrigin("http://127.0.0.1.evil.example")).toBe(false);
    expect(isAllowedOrigin("http://127.0.0.1:0")).toBe(false);
    expect(isAllowedOrigin("http://127.0.0.1:99999")).toBe(false);
    expect(isAllowedOrigin("http://user@127.0.0.1:4186")).toBe(false);
    expect(isAllowedOrigin("http://127.0.0.1:4186/path")).toBe(false);
    expect(isAllowedOrigin("file://127.0.0.1")).toBe(false);
  });

  test("compares tokens exactly and rejects empty or mismatched values", () => {
    expect(tokenMatches("abc123", "abc123")).toBe(true);
    expect(tokenMatches("abc124", "abc123")).toBe(false);
    expect(tokenMatches("abc", "abc123")).toBe(false);
    expect(tokenMatches("", "abc123")).toBe(false);
    expect(tokenMatches(null, "abc123")).toBe(false);
  });

  test("clamps resize dimensions and rejects malformed values", () => {
    expect(clampResize(80, 24)).toEqual({ cols: 80, rows: 24 });
    expect(clampResize(9999, 9999)).toEqual({ cols: 400, rows: 200 });
    expect(clampResize(1, 1)).toEqual({ cols: 20, rows: 4 });
    expect(clampResize(0, -5)).toEqual({ cols: 20, rows: 4 });
    expect(clampResize("120", "40")).toEqual({ cols: 120, rows: 40 });
    expect(clampResize(80.9, 24.9)).toEqual({ cols: 80, rows: 24 });
    expect(clampResize(Number.NaN, 24)).toBeNull();
    expect(clampResize(80, Number.POSITIVE_INFINITY)).toBeNull();
    expect(clampResize(undefined, 24)).toBeNull();
    expect(clampResize("", 24)).toBeNull();
    expect(clampResize("80cols", 24)).toBeNull();
  });

  test("debounces resize events and applies only the latest dimensions", async () => {
    const applied: Array<{ cols: number; rows: number }> = [];
    const debounced = createDebouncedResize((dims) => applied.push(dims), 15);
    debounced.schedule({ cols: 80, rows: 24 });
    debounced.schedule({ cols: 100, rows: 30 });
    debounced.schedule({ cols: 120, rows: 40 });
    await Bun.sleep(40);
    expect(applied).toEqual([{ cols: 120, rows: 40 }]);

    debounced.schedule({ cols: 90, rows: 20 });
    debounced.cancel();
    await Bun.sleep(30);
    expect(applied).toEqual([{ cols: 120, rows: 40 }]);
  });

  test("builds the WSL attach command without interpolating the session into script -c", () => {
    const cmd = buildTmuxAttachCommand("Ubuntu-26.04", "agents-1");
    expect(cmd[0]).toBe("wsl.exe");
    expect(cmd).toContain("MOORE_TMUX_SESSION=agents-1");
    const scriptFlag = cmd.indexOf("-c");
    expect(scriptFlag).toBeGreaterThan(0);
    expect(cmd[scriptFlag + 1]).toBe('exec tmux attach-session -t "$MOORE_TMUX_SESSION"');
    expect(cmd[scriptFlag + 1]).not.toContain("agents-1");
    expect(() => buildTmuxAttachCommand("Ubuntu-26.04", "agents; rm -rf /")).toThrow();
  });
});

describe("terminal-attach server enforcement", () => {
  test("rejects cross-origin and unauthenticated requests, and injects the token into the page", async () => {
    const token = "test-token-0123456789abcdef";
    const { server } = createTerminalServer({
      port: 0,
      mode: "wsl-tmux",
      distro: "Ubuntu-26.04",
      session: "moore",
      consolePid: 0,
      consoleExe: join(here, "missing-ConsoleAttach.exe"),
      htmlPath: join(publicDir, "index.html"),
      token,
    });
    const base = `http://127.0.0.1:${server.port}`;
    try {
      expect((await fetch(`${base}/health`, { headers: { Origin: "https://evil.example" } })).status).toBe(403);
      expect((await fetch(`${base}/api/sessions`, { headers: { Origin: "https://evil.example" } })).status).toBe(403);
      expect((await fetch(`${base}/grid`, { headers: { Origin: "https://evil.example" } })).status).toBe(403);
      expect((await fetch(`${base}/ws`, { headers: { Origin: "http://127.0.0.1:4129" } })).status).toBe(403);
      expect((await fetch(`${base}/ws?token=wrong`, { headers: { Origin: "http://127.0.0.1:4129" } })).status).toBe(403);
      expect((await fetch(`${base}/input`, { method: "POST", body: "x" })).status).toBe(403);
      expect(
        (
          await fetch(`${base}/input`, {
            method: "POST",
            headers: { Origin: "http://127.0.0.1:4129" },
            body: "x",
          })
        ).status,
      ).toBe(403);
      expect(
        (
          await fetch(`${base}/input`, {
            method: "POST",
            headers: { Origin: "http://127.0.0.1.evil.example", "X-Moore-Token": token },
            body: "x",
          })
        ).status,
      ).toBe(403);
      expect(
        (
          await fetch(`${base}/input`, {
            method: "POST",
            headers: { Origin: "http://127.0.0.1:4129", "X-Moore-Token": token },
            body: "x",
          })
        ).status,
      ).toBe(404);
      expect(
        (
          await fetch(`${base}/input?token=${token}`, {
            method: "GET",
            headers: { Origin: "http://127.0.0.1:4129" },
          })
        ).status,
      ).toBe(405);
      expect((await fetch(`${base}/ws?token=${token}`, { headers: { Origin: "http://localhost:4129" } })).status).toBe(400);
      expect(
        (
          await fetch(`${base}/ws`, {
            headers: { Origin: "http://127.0.0.1:4129", "X-Moore-Token": token },
          })
        ).status,
      ).toBe(400);

      const page = await fetch(`${base}/`);
      expect(page.status).toBe(200);
      const html = await page.text();
      expect(html).toContain(token);
      expect(html).not.toContain("__MOORE_TOKEN_VALUE__");
      expect(html).toContain("window.__MOORE_TOKEN__");
      expect((await fetch(`${base}/`, { headers: { Origin: "https://evil.example" } })).status).toBe(403);
    } finally {
      server.stop(true);
    }
  });

  test("console mode accepts an authenticated POST /input and injects the token into console.html", async () => {
    const token = "console-token-0123456789abcdef";
    const { server } = createTerminalServer({
      port: 0,
      mode: "console",
      distro: "Ubuntu-26.04",
      session: "moore",
      consolePid: 1234,
      consoleExe: join(here, "missing-ConsoleAttach.exe"),
      htmlPath: join(publicDir, "console.html"),
      token,
    });
    const base = `http://127.0.0.1:${server.port}`;
    try {
      const rejected = await fetch(`${base}/input`, {
        method: "POST",
        headers: { Origin: "https://evil.example", "X-Moore-Token": token },
        body: "dir",
      });
      expect(rejected.status).toBe(403);
      const allowed = await fetch(`${base}/input?token=${token}`, {
        method: "POST",
        headers: { Origin: "http://127.0.0.1:4129" },
        body: "dir",
      });
      expect(allowed.status).toBe(500);
      const body = await allowed.json();
      expect(body.ok).toBe(false);
      expect(body.error).toContain("ConsoleAttach.exe missing");

      const html = await (await fetch(`${base}/`)).text();
      expect(html).toContain(token);
      expect(html).not.toContain("__MOORE_TOKEN_VALUE__");
      expect(html).toContain("window.__MOORE_TOKEN__");
      expect(html).toContain("pollInFlight");
      expect(html).toContain("lastGridText");
    } finally {
      server.stop(true);
    }
  });

  test("refuses to construct a server with an invalid tmux session", () => {
    expect(() =>
      createTerminalServer({
        port: 0,
        mode: "wsl-tmux",
        distro: "Ubuntu-26.04",
        session: "bad;id",
        consolePid: 0,
        consoleExe: join(here, "missing-ConsoleAttach.exe"),
        htmlPath: join(publicDir, "index.html"),
        token: "test-token-0123456789abcdef",
      }),
    ).toThrow(/Invalid tmux session/);
  });

  test("rejects an invalid --session at startup before serving", async () => {
    const proc = Bun.spawn([process.execPath, "run", join(here, "..", "TerminalServer.ts"), "--session", "bad;id"], {
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });
    const code = await proc.exited;
    const stderr = await new Response(proc.stderr).text();
    expect(code).toBe(2);
    expect(stderr).toContain("Invalid --session");
  });
});
