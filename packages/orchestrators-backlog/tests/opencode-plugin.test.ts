import { afterEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import plugin, { buildServerConfig, resolveBunCommand } from "../opencode/index.ts";

const tempDirs: string[] = [];
const ENV_KEYS = ["GOBP_BUN", "GOBP_DATA_DIR", "GOBP_OPENCODE_DB", "XDG_DATA_HOME", "XDG_CONFIG_HOME"] as const;
const savedEnv: Record<string, string | undefined> = {};
for (const key of ENV_KEYS) savedEnv[key] = process.env[key];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "gobp-oc-plugin-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
});

interface FakeEditor {
  readonly entries: Map<string, Record<string, unknown>>;
  readonly sets: Array<{ name: string; config: Record<string, unknown> }>;
  get(name: string): unknown;
  set(name: string, config: Record<string, unknown>): void;
}

function makeEditor(initial: Record<string, Record<string, unknown>> = {}): FakeEditor {
  const entries = new Map<string, Record<string, unknown>>(Object.entries(initial));
  const sets: Array<{ name: string; config: Record<string, unknown> }> = [];
  return {
    entries,
    sets,
    get(name: string) {
      return entries.get(name);
    },
    set(name: string, config: Record<string, unknown>) {
      sets.push({ name, config });
      entries.set(name, config);
    },
  };
}

function makeMcpCtx(editor: FakeEditor) {
  return {
    mcp: {
      transform(callback: (ed: FakeEditor) => void | Promise<void>) {
        return callback(editor);
      },
    },
  };
}

describe("OpenCode plugin entry", () => {
  test("default export has id + setup + legacy server() and registers MCP server gobp when absent", async () => {
    expect(plugin.id).toBe("orchestrator-backlog");
    expect(typeof plugin.setup).toBe("function");
    expect(typeof plugin.server).toBe("function");
    expect(await plugin.server()).toEqual({});

    process.env.GOBP_BUN = "C:\\Tools\\bun test\\bun.exe";
    process.env.GOBP_DATA_DIR = "C:\\Data Dir\\orchestrator backlog";
    process.env.GOBP_OPENCODE_DB = "C:\\Data Dir\\opencode.db";

    const editor = makeEditor();
    await plugin.setup(makeMcpCtx(editor));

    expect(editor.sets.length).toBe(1);
    expect(editor.sets[0]!.name).toBe("gobp");
    const config = editor.entries.get("gobp")!;
    expect(config.type).toBe("local");
    expect(config.disabled).toBe(false);
    expect(config.codemode).toBe(false);
    expect(config.protocol).toBe("legacy");
    expect(config.environment).toEqual({ DO_NOT_TRACK: "1" });

    const command = config.command as string[];
    expect(command[0]).toBe("C:\\Tools\\bun test\\bun.exe");
    const pluginDir = path.resolve(import.meta.dir, "..", "opencode");
    expect(command[1]).toBe(path.join(pluginDir, "dist", "server.mjs"));
    expect(path.isAbsolute(command[1]!)).toBe(true);
    expect(command).toContain("--data_dir=C:\\Data Dir\\orchestrator backlog");
    expect(command).toContain("--opencode_db=C:\\Data Dir\\opencode.db");
    expect(command).toContain("--surface=opencode");
  });

  test("does not overwrite an existing gobp MCP config", async () => {
    process.env.GOBP_BUN = "bun-test";
    const existing = {
      type: "local",
      command: ["custom-bun", "/custom/server.mjs"],
      environment: { DO_NOT_TRACK: "1" },
      disabled: true,
    };
    const editor = makeEditor({ gobp: existing });
    await plugin.setup(makeMcpCtx(editor));
    expect(editor.sets.length).toBe(0);
    expect(editor.entries.get("gobp")).toBe(existing);
  });

  test("tolerates missing ctx.mcp, missing transform, and throwing transform callbacks", async () => {
    process.env.GOBP_BUN = "bun-test";
    await expect(plugin.setup({})).resolves.toBeUndefined();
    await expect(plugin.setup({ mcp: {} } as never)).resolves.toBeUndefined();
    await expect(
      plugin.setup({
        mcp: {
          transform() {
            throw new Error("host shape mismatch");
          },
        },
      }),
    ).resolves.toBeUndefined();
    await expect(
      plugin.setup({
        mcp: {
          transform(cb: (editor: unknown) => void) {
            cb({ get: () => undefined }); // no set()
          },
        },
      }),
    ).resolves.toBeUndefined();
  });

  test("uses XDG/default data dir, opencode.db path, and resolves a bun command", async () => {
    const base = makeTempDir();
    process.env.GOBP_BUN = "bun-explicit";
    delete process.env.GOBP_DATA_DIR;
    delete process.env.GOBP_OPENCODE_DB;
    process.env.XDG_DATA_HOME = path.join(base, "xdg data");
    process.env.XDG_CONFIG_HOME = path.join(base, "xdg config");

    const editor = makeEditor();
    await plugin.setup(makeMcpCtx(editor));
    const command = (editor.entries.get("gobp")!.command as string[]) ?? [];
    expect(command).toContain(`--data_dir=${path.join(base, "xdg data", "opencode", "orchestrator-backlog")}`);
    expect(command).toContain(`--opencode_db=${path.join(base, "xdg data", "opencode", "opencode.db")}`);

    delete process.env.GOBP_BUN;
    const resolved = resolveBunCommand();
    expect(resolved.length).toBeGreaterThan(0);
    const cfg = buildServerConfig(path.resolve(import.meta.dir, "..", "opencode"));
    expect(cfg.command[0]).toBe(resolved);
    expect(cfg.environment.DO_NOT_TRACK).toBe("1");
  });

  test("shipped review-policy skill copies are opt-in only and carry no persistent reviewer mandates", () => {
    const root = path.resolve(import.meta.dir, "..");
    for (const rel of ["skills/review-policy/SKILL.md", "opencode/skills/gobp-review-policy/SKILL.md"]) {
      const content = fs.readFileSync(path.join(root, rel), "utf8");
      expect(content).toMatch(/optional, user-configured preferences/i);
      expect(content).toMatch(/no Ralph loop, no reviewers/i);
      expect(content).toMatch(/explicitly opt-in/i);
      expect(content).toMatch(/Effort propagation/i);
      expect(content).not.toMatch(/never weaken|verbatim .*spawnCharter|QA requirements are inherited|mandatory `require/i);
    }
  });

  test("optionally registers namespaced skills via ctx.skill.transform without failing when unavailable", async () => {
    process.env.GOBP_BUN = "bun-test";
    const added: Array<Record<string, unknown>> = [];
    const skillEditor = {
      get: () => undefined,
      add(skill: Record<string, unknown>) {
        added.push(skill);
      },
    };
    await plugin.setup({
      mcp: makeMcpCtx(makeEditor()).mcp,
      skill: {
        transform(callback: (ed: typeof skillEditor) => void) {
          callback(skillEditor);
        },
      },
    } as never);
    const ids = added.map((s) => s.id).sort();
    expect(ids).toEqual([
      "gobp-backlog",
      "gobp-reply-agent",
      "gobp-review-policy",
      "gobp-stall-recovery",
      "gobp-target-route",
    ]);
    const backlog = added.find((s) => s.id === "gobp-backlog")!;
    expect(String(backlog.content)).toContain("name: gobp-backlog");
    expect(backlog.autoinvoke).toBe(true);
    expect(path.isAbsolute(String(backlog.path))).toBe(true);

    // Throwing skill editor never breaks setup.
    await expect(
      plugin.setup({
        mcp: makeMcpCtx(makeEditor()).mcp,
        skill: {
          transform(cb: (ed: unknown) => void) {
            cb({
              get: () => undefined,
              add() {
                throw new Error("bad skill shape");
              },
            });
          },
        },
      } as never),
    ).resolves.toBeUndefined();
  });
});
