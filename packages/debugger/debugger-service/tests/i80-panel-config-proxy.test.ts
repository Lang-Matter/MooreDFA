import { afterEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { startDebuggerServer, type RunningDebuggerServer } from "../server.ts";

const tempDirs: string[] = [];
const servers: RunningDebuggerServer[] = [];

function makeTempDir(prefix = "i80-debugger-"): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function start(publicDir?: string, gobpDataDir?: string): RunningDebuggerServer {
  const dir = makeTempDir();
  const running = startDebuggerServer({
    port: 0,
    hostname: "127.0.0.1",
    dbPath: path.join(dir, "debugger.sqlite"),
    workspaceRoot: dir,
    ...(publicDir ? { publicDir } : {}),
    ...(gobpDataDir ? { gobpDataDir } : {}),
  });
  servers.push(running);
  return running;
}

afterEach(() => {
  while (servers.length > 0) {
    const running = servers.pop()!;
    try {
      running.stop();
    } catch {}
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {}
  }
});

describe("issue #80 debugger web-host contracts", () => {
  test("GET /api/panel-config stays absent per merged #97 canonical shell contract", async () => {
    const running = start();
    const res = await fetch(`${running.url}/api/panel-config`);
    expect(res.status).toBe(404);
    const root = await fetch(`${running.url}/`);
    expect(root.status).toBe(200);
    expect(await root.text()).not.toContain("/api/panel-config");
  });

  test("GET / serves shell.html unless ?legacy=1 (and falls back to index.html when shell.html is absent)", async () => {
    const publicDir = makeTempDir("i80-public-");
    fs.writeFileSync(path.join(publicDir, "index.html"), "<html><body>LEGACY_COCKPIT_FIXTURE</body></html>", "utf8");
    fs.writeFileSync(path.join(publicDir, "shell.html"), "<html data-shell=\"hollow\"><body>HOLLOW_SHELL_FIXTURE</body></html>", "utf8");

    const running = start(publicDir);
    const root = await fetch(`${running.url}/`);
    expect(root.status).toBe(200);
    expect(await root.text()).toContain("HOLLOW_SHELL_FIXTURE");

    const panelsOne = await fetch(`${running.url}/?panels=1`);
    expect(await panelsOne.text()).toContain("HOLLOW_SHELL_FIXTURE");

    const legacy = await fetch(`${running.url}/?legacy=1`);
    expect(await legacy.text()).toContain("LEGACY_COCKPIT_FIXTURE");

    const indexPath = await fetch(`${running.url}/index.html`);
    expect(await indexPath.text()).toContain("LEGACY_COCKPIT_FIXTURE");

    const noShellDir = makeTempDir("i80-public-legacy-");
    fs.writeFileSync(path.join(noShellDir, "index.html"), "<html><body>ONLY_LEGACY_FIXTURE</body></html>", "utf8");
    const fallback = start(noShellDir);
    const fallbackRes = await fetch(`${fallback.url}/`);
    expect(fallbackRes.status).toBe(200);
    expect(await fallbackRes.text()).toContain("ONLY_LEGACY_FIXTURE");
  });

  test("POST /api/gobp/tool runs in-process behind loopback + Bearer auth without panel.json", async () => {
    const gobpDir = makeTempDir("i80-gobp-");
    const running = start(undefined, gobpDir);
    const body = JSON.stringify({ name: "app_list_threads", args: {} });

    const unauthenticated = await fetch(`${running.url}/api/gobp/tool`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body,
    });
    expect(unauthenticated.status).toBe(401);

    const foreignOrigin = await fetch(`${running.url}/api/gobp/tool`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: "https://evil.example", ...running.authHeaders },
      body,
    });
    expect(foreignOrigin.status).toBe(403);

    const ok = await fetch(`${running.url}/api/gobp/tool`, {
      method: "POST",
      headers: { "content-type": "application/json", ...running.authHeaders },
      body,
    });
    expect(ok.status).toBe(200);
    const okBody = (await ok.json()) as any;
    expect(okBody.ok).toBe(true);
    expect(okBody.tool).toBe("app_list_threads");
    expect(fs.existsSync(path.join(gobpDir, "panel.json"))).toBe(false);

    const missingName = await fetch(`${running.url}/api/gobp/tool`, {
      method: "POST",
      headers: { "content-type": "application/json", ...running.authHeaders },
      body: JSON.stringify({ args: {} }),
    });
    expect(missingName.status).toBe(400);

  });

  test("POST /api/gobp/tool persists backlog state into gobpDataDir in-process", async () => {
    const gobpDir = makeTempDir("i80-gobp-ssot-");
    const running = start(undefined, gobpDir);
    const upsert = await fetch(`${running.url}/api/gobp/tool`, {
      method: "POST",
      headers: { "content-type": "application/json", ...running.authHeaders },
      body: JSON.stringify({ name: "app_upsert_backlog_item", args: { title: "I80 in-process", body: "bridge", kind: "note" } }),
    });
    expect(upsert.status).toBe(200);
    const upBody = (await upsert.json()) as any;
    expect(upBody.ok).toBe(true);
    expect(fs.existsSync(path.join(gobpDir, "backlog.json"))).toBe(true);
    expect(fs.existsSync(path.join(gobpDir, "panel.json"))).toBe(false);

    const list = await fetch(`${running.url}/api/gobp/tool`, {
      method: "POST",
      headers: { "content-type": "application/json", ...running.authHeaders },
      body: JSON.stringify({ name: "app_list_backlog", args: {} }),
    });
    expect(list.status).toBe(200);
    const listBody = (await list.json()) as any;
    expect(listBody.ok).toBe(true);
    expect(listBody.structuredContent?.totalCount).toBe(1);
  });
});
