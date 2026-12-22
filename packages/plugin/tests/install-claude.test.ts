import { describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

const ROOT = path.resolve(import.meta.dir, "..");
const INSTALLER = path.join(ROOT, "scripts", "install-claude.ts");

function runInstaller(args: string[], extraEnv: Record<string, string | undefined> = {}) {
  return spawnSync(process.execPath, [INSTALLER, ...args], {
    encoding: "utf8",
    timeout: 20000,
    windowsHide: true,
    env: {
      ...process.env,
      DEBUGGER_BASE_URL: "",
      DEBUGGER_TOKEN_FILE: "",
      MOORE_THREAD: "",
      ...extraEnv,
    },
  });
}

describe("install-claude script", () => {
  test("defaults to dry-run JSON without touching ~/.claude or creating sandbox dirs", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "moore-install-claude-dry-"));
    const ws = path.join(tmp, "should-not-exist");
    try {
      const res = runInstaller(["--workspace-dir", ws, "--create-sandbox", "--sandbox-launch-cmd"]);
      expect(res.status).toBe(0);
      const out = JSON.parse(res.stdout);
      expect(out.ok).toBe(true);
      expect(out.mode).toBe("dry-run");
      expect(out.written).toBe(false);
      expect(out.homeClaudeTouched).toBe(false);
      expect(fs.existsSync(ws)).toBe(false);
      expect(out.settings.env).toMatchObject({
        DO_NOT_TRACK: "1",
        CLAUDE_CODE_ENABLE_TELEMETRY: "0",
        DISABLE_TELEMETRY: "1",
        MOORE_CLAUDE_TELEMETRY: "0",
        DEBUGGER_BASE_URL: "http://127.0.0.1:4129",
      });
      expect(out.events).toEqual([
        "SessionStart",
        "UserPromptSubmit",
        "PreToolUse",
        "PostToolUse",
        "SubagentStart",
        "SubagentStop",
        "Stop",
        "SessionEnd",
      ]);
      expect(out.settings.hooks.PreToolUse[0].hooks[0].command).toContain("claude-reverse-hook.mjs");
      expect(out.settings.hooks.PreToolUse[0].hooks[0].command).toContain("--blocking");
      expect(out.settings.hooks.Stop[0].hooks[0].command).not.toContain("--blocking");
      expect(out.sandboxLaunchCommand.powershell).toContain("try {");
      expect(out.sandboxLaunchCommand.powershell).toContain("finally { Pop-Location }");
      expect(out.sandboxLaunchCommand.powershell).toContain("DO_NOT_TRACK='1'");
      expect(out.sandboxLaunchCommand.powershell).toContain("CLAUDE_CODE_ENABLE_TELEMETRY='0'");
      expect(out.sandboxLaunchCommand.powershell).toContain("DISABLE_TELEMETRY='1'");
      expect(out.sandboxLaunchCommand.posix).toContain("http://127.0.0.1:4129");
      expect(out.sandboxLaunchCommand.posix).not.toMatch(/Bearer\s+/i);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("writes settings.json to --config-dir, creates empty sandbox workspace, stays idempotent, and supports --flag=value", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "moore-install-claude-"));
    const configDir = path.join(tmp, "cfg");
    const workspaceDir = path.join(tmp, "empty-ws");
    const tokenFile = path.join(tmp, "session-token");
    const fakeSecret = "super-secret-token-value-123456";
    fs.writeFileSync(tokenFile, fakeSecret, "utf8");
    try {
      const first = runInstaller([
        `--config-dir=${configDir}`,
        "--workspace-dir",
        workspaceDir,
        "--token-file",
        tokenFile,
        "--create-sandbox",
        "--thread",
        "sandbox-proj",
        "--timeout",
        "9000",
        "--claude-bin",
        "C:/Program Files/O'Brien/claude.exe",
        "--sandbox-launch-cmd",
      ]);
      expect(first.status).toBe(0);
      const firstOut = JSON.parse(first.stdout);
      expect(firstOut.ok).toBe(true);
      expect(firstOut.written).toBe(true);
      expect(firstOut.homeClaudeTouched).toBe(false);
      expect(fs.existsSync(workspaceDir)).toBe(true);
      expect(fs.readdirSync(workspaceDir)).toEqual([]);
      expect(firstOut.sandboxLaunchCommand.posix).toContain("O'\\''Brien");
      expect(firstOut.sandboxLaunchCommand.powershell).toContain("O''Brien");
      expect(first.stdout).not.toContain(fakeSecret);

      const settingsPath = path.join(configDir, "settings.json");
      const raw1 = fs.readFileSync(settingsPath, "utf8");
      const parsed1 = JSON.parse(raw1);
      expect(parsed1.env.MOORE_THREAD).toBe("sandbox-proj");
      expect(parsed1.hooks.PreToolUse[0].hooks[0].command).toContain("--timeout 9000");

      const second = runInstaller([
        "--config-dir",
        configDir,
        "--workspace-dir",
        workspaceDir,
        "--token-file",
        tokenFile,
        "--thread",
        "sandbox-proj",
        "--timeout",
        "9000",
      ]);
      expect(second.status).toBe(0);
      const raw2 = fs.readFileSync(settingsPath, "utf8");
      expect(raw2).toBe(raw1);
      const parsed2 = JSON.parse(raw2);
      for (const evt of firstOut.events as string[]) {
        expect(parsed2.hooks[evt].length).toBe(1);
      }
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("preserves co-located user hooks sharing a group with claude-reverse-hook.mjs and unrelated keys/env", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "moore-install-claude-merge-"));
    const settingsFile = path.join(tmp, "settings.json");
    try {
      fs.writeFileSync(
        settingsFile,
        JSON.stringify(
          {
            model: "custom-model",
            env: { CUSTOM_FLAG: "keep-me" },
            hooks: {
              PreToolUse: [
                {
                  matcher: "CustomTool",
                  hooks: [
                    { type: "command", command: "echo custom-pretool" },
                    { type: "command", command: 'bun "old/claude-reverse-hook.mjs" --blocking' },
                  ],
                },
              ],
              Notification: [{ hooks: [{ type: "command", command: "echo notify" }] }],
            },
          },
          null,
          2,
        ),
        "utf8",
      );

      const res = runInstaller(["--settings-out", settingsFile]);
      expect(res.status).toBe(0);
      const out = JSON.parse(res.stdout);
      expect(out.updatedExisting).toBe(true);

      const merged = JSON.parse(fs.readFileSync(settingsFile, "utf8"));
      expect(merged.model).toBe("custom-model");
      expect(merged.env.CUSTOM_FLAG).toBe("keep-me");
      expect(merged.env.DO_NOT_TRACK).toBe("1");
      expect(merged.hooks.Notification).toEqual([{ hooks: [{ type: "command", command: "echo notify" }] }]);
      expect(merged.hooks.PreToolUse.length).toBe(2);
      expect(merged.hooks.PreToolUse[0].matcher).toBe("CustomTool");
      expect(merged.hooks.PreToolUse[0].hooks).toEqual([{ type: "command", command: "echo custom-pretool" }]);
      expect(merged.hooks.PreToolUse[1].hooks[0].command).toContain("claude-reverse-hook.mjs");
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  test("gates ~/.claude behind --allow-home-claude, validates flags/base-url/timeout, and fails closed on bad JSON", () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "moore-install-claude-sec-"));
    const fakeHome = path.join(tmp, "home");
    const fakeHomeClaude = path.join(fakeHome, ".claude");
    const settingsFile = path.join(tmp, "settings.json");
    try {
      const blockedHome = runInstaller(["--config-dir", fakeHomeClaude], { HOME: fakeHome, USERPROFILE: fakeHome });
      expect(blockedHome.status).toBe(1);
      expect(JSON.parse(blockedHome.stderr).error).toContain("--allow-home-claude");
      expect(fs.existsSync(fakeHomeClaude)).toBe(false);

      const allowedHome = runInstaller(["--config-dir", fakeHomeClaude, "--allow-home-claude"], {
        HOME: fakeHome,
        USERPROFILE: fakeHome,
      });
      expect(allowedHome.status).toBe(0);
      expect(JSON.parse(allowedHome.stdout).homeClaudeTouched).toBe(true);

      const nonLoopback = runInstaller(["--base-url", "https://example.invalid:4129"]);
      expect(nonLoopback.status).toBe(1);
      expect(JSON.parse(nonLoopback.stderr).error).toContain("loopback");

      const badQuery = runInstaller(["--base-url", "http://127.0.0.1:4129?x=1"]);
      expect(badQuery.status).toBe(1);

      const missingVal = runInstaller(["--settings-out"]);
      expect(missingVal.status).toBe(1);

      const badTimeout = runInstaller(["--timeout", "0"]);
      expect(badTimeout.status).toBe(1);

      const nonBlockingStealth = runInstaller(["--non-blocking", "--stealth", "--matcher", "Bash"]);
      expect(nonBlockingStealth.status).toBe(0);
      const nbOut = JSON.parse(nonBlockingStealth.stdout);
      expect(nbOut.settings.hooks.PreToolUse[0].matcher).toBe("Bash");
      expect(nbOut.settings.hooks.PreToolUse[0].hooks[0].command).toContain("--stealth");
      expect(nbOut.settings.hooks.PreToolUse[0].hooks[0].command).not.toContain("--blocking");

      fs.writeFileSync(settingsFile, "{ not valid json", "utf8");
      const badJson = runInstaller(["--settings-out", settingsFile]);
      expect(badJson.status).toBe(1);
      expect(fs.readFileSync(settingsFile, "utf8")).toBe("{ not valid json");

      fs.writeFileSync(settingsFile, '{"hooks":{"__proto__":[]}}', "utf8");
      const protoJson = runInstaller(["--settings-out", settingsFile]);
      expect(protoJson.status).toBe(1);
      expect(JSON.parse(protoJson.stderr).error).toContain("Forbidden key");
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
