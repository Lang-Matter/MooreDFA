import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import {
  buildTmuxAttachCommand,
  clampResize,
  createDebouncedResize,
  isAllowedOrigin,
  isValidSession,
  requestToken,
  SESSION_PATTERN_SOURCE,
  TOKEN_PLACEHOLDER,
  tokenMatches,
  type DebouncedResize,
} from "./security.ts";

function argValue(name: string, fallback: string): string {
  const index = process.argv.indexOf(name);
  return index >= 0 && process.argv[index + 1] ? process.argv[index + 1] : fallback;
}

const here = import.meta.dir;
const port = Number(argValue("--port", "4186"));
const distro = argValue("--distro", "Ubuntu-26.04");
const session = argValue("--session", "moore");
const consolePid = Number(argValue("--pid", "0"));
const consoleExe = resolve(argValue("--console-exe", join(here, "ConsoleAttach.exe")));
const htmlPath = resolve(argValue("--html", join(here, "public", consolePid > 0 ? "console.html" : "index.html")));
const mode: "console" | "wsl-tmux" = consolePid > 0 ? "console" : "wsl-tmux";

const vendorRoot = join(here, "node_modules", "@xterm");
function vendorFile(rel: string): { path: string; type: string } | null {
  const map: Record<string, { path: string; type: string }> = {
    "/vendor/xterm.js": { path: join(vendorRoot, "xterm", "lib", "xterm.js"), type: "application/javascript; charset=utf-8" },
    "/vendor/xterm.css": { path: join(vendorRoot, "xterm", "css", "xterm.css"), type: "text/css; charset=utf-8" },
    "/vendor/addon-fit.js": { path: join(vendorRoot, "addon-fit", "lib", "addon-fit.js"), type: "application/javascript; charset=utf-8" },
  };
  return map[rel] ?? null;
}

async function runCapture(cmd: string[], timeoutMs = 8000): Promise<{ ok: boolean; stdout: string; stderr: string }> {
  try {
    const proc = Bun.spawn(cmd, { stdin: "ignore", stdout: "pipe", stderr: "pipe", windowsHide: true });
    const timer = setTimeout(() => {
      try {
        proc.kill();
      } catch {}
    }, timeoutMs);
    const [stdout, stderr, code] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text(), proc.exited]);
    clearTimeout(timer);
    return { ok: code === 0, stdout, stderr };
  } catch (err) {
    return { ok: false, stdout: "", stderr: err instanceof Error ? err.message : String(err) };
  }
}

function tmuxSessionList(distroName: string): Promise<string[]> {
  return runCapture(["wsl.exe", "-d", distroName, "--", "tmux", "ls"], 5000).then((result) => {
    const lines = `${result.stdout}\n${result.stderr}`
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.includes(":") && !/no server running/i.test(line));
    return lines;
  });
}

interface WsData {
  proc?: ReturnType<typeof Bun.spawn>;
  closed?: boolean;
  resize?: DebouncedResize;
}

export interface TerminalServerOptions {
  port: number;
  mode: "wsl-tmux" | "console";
  distro: string;
  session: string;
  consolePid: number;
  consoleExe: string;
  htmlPath: string;
  token?: string;
}

function forbidden(): Response {
  return Response.json({ ok: false, error: "forbidden" }, { status: 403 });
}

export function createTerminalServer(options: TerminalServerOptions) {
  if (!isValidSession(options.session)) {
    throw new Error(`Invalid tmux session "${options.session}": must match ${SESSION_PATTERN_SOURCE}`);
  }
  const token = options.token ?? randomBytes(24).toString("hex");
  const server = Bun.serve<WsData, Record<string, never>>({
    hostname: "127.0.0.1",
    port: options.port,
    idleTimeout: 255,
    async fetch(req, srv) {
      const url = new URL(req.url);
      const path = url.pathname;
      if (!isAllowedOrigin(req.headers.get("origin"))) return forbidden();

      if (path === "/health") {
        const { mode, distro, session, consolePid } = options;
        return Response.json({ ok: true, mode, distro, session, consolePid: consolePid || null, port: server.port });
      }
      if (path === "/ws") {
        if (!tokenMatches(requestToken(req, url), token)) return forbidden();
        if (options.mode !== "wsl-tmux") return new Response("WebSocket is only available in wsl-tmux mode", { status: 400 });
        if (srv.upgrade(req, { data: {} })) return undefined as unknown as Response;
        return new Response("upgrade failed", { status: 400 });
      }
      if (path === "/api/sessions") {
        if (options.mode !== "wsl-tmux") return Response.json({ ok: true, mode: options.mode, sessions: [] });
        const sessions = await tmuxSessionList(options.distro);
        return Response.json({ ok: true, mode: options.mode, distro: options.distro, active: options.session, sessions });
      }
      if (path === "/grid" && options.mode === "console") {
        if (!existsSync(options.consoleExe)) return Response.json({ ok: false, error: `ConsoleAttach.exe missing at ${options.consoleExe}` }, { status: 500 });
        const result = await runCapture([options.consoleExe, "snapshot", "--pid", String(options.consolePid)], 6000);
        return Response.json({ ok: result.ok, text: result.stdout, error: result.ok ? undefined : result.stderr });
      }
      if (path === "/input") {
        if (req.method !== "POST") return new Response("method not allowed", { status: 405 });
        if (!tokenMatches(requestToken(req, url), token)) return forbidden();
        if (options.mode !== "console") return new Response("not found", { status: 404 });
        const MAX_INPUT_BYTES = 16 * 1024;
        const contentLen = Number(req.headers.get("content-length"));
        if (Number.isFinite(contentLen) && contentLen > MAX_INPUT_BYTES) {
          return Response.json({ ok: false, error: "input body too large" }, { status: 413 });
        }
        let body = "";
        if (req.body) {
          const reader = req.body.getReader();
          const chunks: Uint8Array[] = [];
          let totalBytes = 0;
          try {
            while (true) {
              const { done, value } = await reader.read();
              if (done) break;
              if (value) {
                totalBytes += value.byteLength;
                if (totalBytes > MAX_INPUT_BYTES) {
                  try {
                    await reader.cancel();
                  } catch {}
                  return Response.json({ ok: false, error: "input body too large" }, { status: 413 });
                }
                chunks.push(value);
              }
            }
          } finally {
            reader.releaseLock();
          }
          body = Buffer.concat(chunks, totalBytes).toString("utf8");
        } else {
          body = await req.text();
          if (Buffer.byteLength(body, "utf8") > MAX_INPUT_BYTES) {
            return Response.json({ ok: false, error: "input body too large" }, { status: 413 });
          }
        }
        if (!existsSync(options.consoleExe)) return Response.json({ ok: false, error: "ConsoleAttach.exe missing" }, { status: 500 });
        const result = await runCapture([options.consoleExe, "send", "--pid", String(options.consolePid), "--text", body], 6000);
        return Response.json({ ok: result.ok, error: result.ok ? undefined : result.stderr });
      }
      const vendor = vendorFile(path);
      if (vendor) {
        if (!existsSync(vendor.path)) return new Response("vendor file missing", { status: 404 });
        return new Response(readFileSync(vendor.path), { headers: { "Content-Type": vendor.type, "Cache-Control": "no-store" } });
      }
      if (path === "/" || path === "/index.html") {
        if (!existsSync(options.htmlPath)) return new Response("page missing", { status: 404 });
        const html = readFileSync(options.htmlPath, "utf8").split(TOKEN_PLACEHOLDER).join(token);
        return new Response(html, { headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" } });
      }
      return new Response("not found", { status: 404 });
    },
    websocket: {
      async open(ws) {
        if (options.mode !== "wsl-tmux") return;
        const sessionName = options.session;
        if (!isValidSession(sessionName)) {
          ws.close(1008, "invalid tmux session");
          return;
        }
        const has = await runCapture(["wsl.exe", "-d", options.distro, "--", "tmux", "has-session", "-t", sessionName], 5000);
        if (!has.ok) {
          await runCapture(["wsl.exe", "-d", options.distro, "--", "tmux", "new-session", "-d", "-s", sessionName], 5000);
        }
        const proc = Bun.spawn(buildTmuxAttachCommand(options.distro, sessionName), {
          stdin: "pipe",
          stdout: "pipe",
          stderr: "pipe",
          windowsHide: true,
        });
        ws.data.proc = proc;
        ws.data.closed = false;
        (async () => {
          try {
            const reader = proc.stdout.getReader();
            while (!ws.data.closed) {
              const { value, done } = await reader.read();
              if (done) break;
              if (value && value.length > 0) ws.send(value);
            }
          } catch {}
          try {
            ws.close();
          } catch {}
        })();
        (async () => {
          try {
            const errText = await new Response(proc.stderr).text();
            if (errText && !ws.data.closed) ws.send(`\r\n[terminal bridge stderr] ${errText}\r\n`);
          } catch {}
        })();
      },
      message(ws, message) {
        const proc = ws.data.proc;
        if (!proc) return;
        const text = typeof message === "string" ? message : new TextDecoder().decode(message);
        let parsed: { type?: string; data?: string; cols?: unknown; rows?: unknown } | null = null;
        try {
          parsed = JSON.parse(text);
        } catch {
          proc.stdin.write(text);
          proc.stdin.flush();
          return;
        }
        if (!parsed) return;
        if (parsed.type === "input" && typeof parsed.data === "string") {
          proc.stdin.write(parsed.data);
          proc.stdin.flush();
        } else if (parsed.type === "resize") {
          const dims = clampResize(parsed.cols, parsed.rows);
          if (!dims) return;
          if (!ws.data.resize) {
            const sessionName = options.session;
            ws.data.resize = createDebouncedResize((next) => {
              const cmd = ["wsl.exe", "-d", options.distro, "--", "tmux", "resize-window", "-t", sessionName, "-x", String(next.cols), "-y", String(next.rows)];
              Bun.spawn(cmd, { stdin: "ignore", stdout: "ignore", stderr: "ignore", windowsHide: true });
            });
          }
          ws.data.resize.schedule(dims);
        }
      },
      close(ws) {
        ws.data.closed = true;
        ws.data.resize?.cancel();
        const proc = ws.data.proc;
        if (!proc) return;
        try {
          proc.stdin.write("\x02d");
          proc.stdin.flush();
        } catch {}
        const killTimer = setTimeout(() => {
          try {
            proc.kill();
          } catch {}
        }, 700);
        killTimer.unref?.();
      },
    },
  });
  return { server, token };
}

if (import.meta.main) {
  if (!isValidSession(session)) {
    console.error(`Invalid --session "${session}": must match ${SESSION_PATTERN_SOURCE}`);
    process.exit(2);
  }
  const { server, token } = createTerminalServer({
    port,
    mode,
    distro,
    session,
    consolePid,
    consoleExe,
    htmlPath,
  });
  console.log(
    JSON.stringify({
      ok: true,
      service: "moore-terminal-attach",
      mode,
      url: `http://127.0.0.1:${server.port}/`,
      wsUrl: `ws://127.0.0.1:${server.port}/ws`,
      distro,
      session,
      token,
      consolePid: consolePid || null,
    }),
  );
}
