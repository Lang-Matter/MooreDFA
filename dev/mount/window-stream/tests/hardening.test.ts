// windows-hide-guard: exempt-test-fixture
import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const here = import.meta.dir;
const source = join(here, "..", "CaptureServer.cs");
const indexHtml = join(here, "..", "index.html");
const csc = join(process.env.WINDIR ?? "C:\\Windows", "Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe");
const hasCsc = process.platform === "win32" && existsSync(csc);

async function readStartupLine(proc: ReturnType<typeof Bun.spawn>): Promise<string> {
  const reader = proc.stdout.getReader();
  const decoder = new TextDecoder();
  let text = "";
  const deadline = Date.now() + 10000;
  while (!text.includes("\n")) {
    if (Date.now() > deadline) throw new Error("timed out waiting for CaptureServer startup: " + text);
    const { value, done } = await reader.read();
    if (done) break;
    text += decoder.decode(value, { stream: true });
  }
  return text.trim();
}

function openRawStream(port: number, request: string): Promise<{ socket: any; firstLine: string }> {
  return new Promise((resolve, reject) => {
    let data = "";
    let settled = false;
    Bun.connect({
      hostname: "127.0.0.1",
      port,
      socket: {
        open(socket) {
          socket.write(request);
        },
        data(socket, chunk) {
          data += Buffer.from(chunk).toString("latin1");
          if (!settled && data.includes("\r\n")) {
            settled = true;
            resolve({ socket, firstLine: data.split("\r\n")[0] ?? "" });
          }
        },
        error(_socket, error) {
          if (!settled) {
            settled = true;
            reject(error);
          }
        },
        close() {
          if (!settled) {
            settled = true;
            reject(new Error("socket closed before response: " + data));
          }
        },
      },
    }).catch((error) => {
      if (!settled) {
        settled = true;
        reject(error);
      }
    });
  });
}

const captureTest = hasCsc ? test : test.skip;

describe("window-stream CaptureServer hardening", () => {
  captureTest("rejects cross-origin and unauthenticated requests, requires POST + token, and injects the page token", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "moore-capture-test-"));
    const exe = join(tempDir, "MooreWindowStream.exe");
    const proc = Bun.spawn([csc, "/nologo", `/out:${exe}`, source, "/r:System.Drawing.dll"], {
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });
    const [compileCode, compileOut, compileErr] = await Promise.all([
      proc.exited,
      new Response(proc.stdout).text(),
      new Response(proc.stderr).text(),
    ]);
    expect(compileCode).toBe(0);
    if (compileCode !== 0) throw new Error(`csc failed: ${compileOut}\n${compileErr}`);

    const server = Bun.spawn([exe, "serve", "--hwnd", "12345", "--port", "0", "--html", indexHtml], {
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });
    try {
      const line = await readStartupLine(server);
      const portMatch = /127\.0\.0\.1:(\d+)\//.exec(line);
      const tokenMatch = / token=([0-9a-f]+)/.exec(line);
      expect(portMatch).not.toBeNull();
      expect(tokenMatch).not.toBeNull();
      const port = Number(portMatch![1]);
      const token = tokenMatch![1];
      const base = `http://127.0.0.1:${port}`;

      const page = await fetch(base + "/");
      expect(page.status).toBe(200);
      expect(page.headers.get("access-control-allow-origin")).toBeNull();
      const html = await page.text();
      expect(html).toContain(token);
      expect(html).not.toContain("__MOORE_TOKEN_VALUE__");
      expect(html).toContain("window.__MOORE_TOKEN__");

      const evilPage = await fetch(base + "/", { headers: { Origin: "https://evil.example" } });
      expect(evilPage.status).toBe(403);
      expect(evilPage.headers.get("access-control-allow-origin")).toBeNull();

      expect((await fetch(base + "/status")).status).toBe(403);
      expect((await fetch(base + "/status", { headers: { Origin: "null" } })).status).toBe(403);
      expect(
        (
          await fetch(base + "/status?token=" + token, {
            headers: { Origin: "http://127.0.0.1:99999" },
          })
        ).status,
      ).toBe(403);
      expect(
        (
          await fetch(base + "/status?token=" + token, {
            headers: { Origin: "http://127.0.0.1:4129" },
          })
        ).status,
      ).toBe(200);
      const status = await (await fetch(base + "/status", { headers: { "X-Moore-Token": token } })).json();
      expect(status.ok).toBe(true);
      expect(status.hwnd).toBe(12345);

      expect(
        (
          await fetch(base + "/select?hwnd=12345&token=" + token, {
            method: "POST",
            headers: { Origin: "https://evil.example" },
          })
        ).status,
      ).toBe(403);
      expect(
        (
          await fetch(base + "/select?hwnd=12345", {
            method: "POST",
            headers: { Origin: "http://127.0.0.1:4129" },
          })
        ).status,
      ).toBe(403);
      expect(
        (
          await fetch(base + "/select?hwnd=12345&token=" + token, {
            headers: { Origin: "http://127.0.0.1:4129" },
          })
        ).status,
      ).toBe(405);
      const selected = await fetch(base + "/select", {
        method: "POST",
        headers: { "X-Moore-Token": token, Origin: "http://127.0.0.1:4129", "Content-Type": "application/x-www-form-urlencoded" },
        body: "hwnd=12345",
      });
      expect(selected.status).toBe(200);
      expect((await selected.json()).hwnd).toBe(12345);

      expect(
        (
          await fetch(base + "/input?type=noop", {
            method: "POST",
            headers: { Origin: "https://evil.example", "X-Moore-Token": token },
          })
        ).status,
      ).toBe(403);
      expect(
        (
          await fetch(base + "/input?type=noop&token=" + token, {
            method: "GET",
            headers: { Origin: "http://127.0.0.1:4129" },
          })
        ).status,
      ).toBe(405);
      expect(
        (
          await fetch(base + "/input?type=noop", {
            method: "POST",
            headers: { Origin: "http://127.0.0.1:4129" },
          })
        ).status,
      ).toBe(403);
      expect(
        (
          await fetch(base + "/input?type=noop", {
            method: "POST",
          })
        ).status,
      ).toBe(403);
      expect(
        (
          await fetch(base + "/input?type=noop&token=" + token, {
            method: "POST",
            headers: { Origin: "http://localhost:4185" },
          })
        ).status,
      ).toBe(200);
    } finally {
      server.kill();
      await server.exited;
      rmSync(tempDir, { recursive: true, force: true });
    }
  }, 20000);

  captureTest("caps concurrent /stream.mjpg clients and releases slots when they disconnect", async () => {
    const tempDir = mkdtempSync(join(tmpdir(), "moore-capture-test-"));
    const exe = join(tempDir, "MooreWindowStream.exe");
    const proc = Bun.spawn([csc, "/nologo", `/out:${exe}`, source, "/r:System.Drawing.dll"], {
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });
    const compileCode = await proc.exited;
    expect(compileCode).toBe(0);

    const server = Bun.spawn([exe, "serve", "--hwnd", "12345", "--port", "0", "--html", indexHtml], {
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    });
    try {
      const line = await readStartupLine(server);
      const port = Number(/127\.0\.0\.1:(\d+)\//.exec(line)![1]);
      const token = / token=([0-9a-f]+)/.exec(line)![1];
      const request = `GET /stream.mjpg?token=${token} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nOrigin: http://127.0.0.1:4129\r\nConnection: keep-alive\r\n\r\n`;

      const open: Array<{ socket: any; firstLine: string }> = [];
      for (let i = 0; i < 4; i++) {
        const stream = await openRawStream(port, request);
        expect(stream.firstLine).toContain("200");
        open.push(stream);
      }
      const fifth = await openRawStream(port, request);
      expect(fifth.firstLine).toContain("503");
      try {
        fifth.socket.end();
      } catch {}

      for (const stream of open) {
        try {
          stream.socket.end();
        } catch {}
      }
      await Bun.sleep(350);

      const reopened = await openRawStream(port, request);
      expect(reopened.firstLine).toContain("200");
      try {
        reopened.socket.end();
      } catch {}
    } finally {
      server.kill();
      await server.exited;
      rmSync(tempDir, { recursive: true, force: true });
    }
  }, 20000);
});
