import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startDebuggerServer, type RunningDebuggerServer } from "../server.ts";

let currentAuthHeaders: Record<string, string> = {};

function startTempServer(dbPath: string): RunningDebuggerServer {
  const running = startDebuggerServer({
    port: 0,
    hostname: "127.0.0.1",
    workspaceRoot: join(import.meta.dir, ".."),
    dbPath,
  });
  currentAuthHeaders = { ...running.authHeaders };
  return running;
}

function post(base: string, path: string, body: unknown) {
  return fetch(base + path, {
    method: "POST",
    headers: { "content-type": "application/json", origin: "http://127.0.0.1:4132", ...currentAuthHeaders },
    body: JSON.stringify(body),
  });
}

describe("Letter J simple mode + stealth default + non-detection proof", () => {
  test("toggles simple mode with stealth default, restores prior stealth, and runs a live non-detection proof", async () => {
    const dir = mkdtempSync(join(tmpdir(), "moore-simple-mode-"));
    const running = startTempServer(join(dir, "debugger.sqlite"));
    const base = running.url;
    try {
      const initial = await fetch(base + "/api/simple-mode").then((r) => r.json() as Promise<any>);
      expect(initial.ok).toBe(true);
      expect(initial.simpleMode.enabled).toBe(false);
      expect(initial.stealth.enabled).toBe(false);
      expect(initial.viewMenu.id).toBe("view.simple-mode");
      expect(initial.viewMenu.label).toBe("Simple Mode");
      expect(initial.viewMenu.checked).toBe(false);
      expect(initial.viewMenu.stealthByDefault).toBe(true);
      expect(initial.viewMenu.command).toBe("POST /api/simple-mode");
      expect(initial.coreFeatures).toContain("status");
      expect(initial.coreFeatures).toContain("step");
      expect(initial.coreFeatures).toContain("stealth");
      expect(initial.coreFeatures).toContain("simple-mode-proof");
      expect(initial.hiddenFeatures).toContain("forks");
      expect(initial.hiddenFeatures).toContain("state-images");
      expect(initial.hiddenFeatures).toContain("c4-levels");

      const proofBefore = await post(base, "/api/simple-mode/proof", {}).then((r) => r.json() as Promise<any>);
      expect(proofBefore.ok).toBe(false);
      expect(proofBefore.checks.find((c: any) => c.id === "simple_mode_enabled").ok).toBe(false);
      expect(proofBefore.checks.find((c: any) => c.id === "stealth_enabled").ok).toBe(false);
      expect(proofBefore.leakedFields.sort()).toEqual(["breakId", "stopReason"]);

      const enabled = await post(base, "/api/simple-mode", { enabled: true }).then((r) => r.json() as Promise<any>);
      expect(enabled.ok).toBe(true);
      expect(enabled.simpleMode.enabled).toBe(true);
      expect(enabled.stealth.enabled).toBe(true);
      expect(enabled.viewMenu.checked).toBe(true);
      expect(enabled.warning).toContain("Stealth mode active");
      const stealthNow = await fetch(base + "/api/stealth").then((r) => r.json() as Promise<any>);
      expect(stealthNow.stealth.enabled).toBe(true);

      const proof = await post(base, "/api/simple-mode/proof", {}).then((r) => r.json() as Promise<any>);
      expect(proof.ok).toBe(true);
      expect(proof.simpleMode.enabled).toBe(true);
      expect(proof.stealth.enabled).toBe(true);
      expect(proof.providerVisibleOutput).toEqual({ continue: true });
      expect(proof.leakedFields).toEqual([]);
      expect(proof.elapsedMs).toBeGreaterThanOrEqual(1);
      expect(proof.warning).toContain("Stealth mode active");
      expect(proof.checks.every((c: any) => c.ok)).toBe(true);
      expect(proof.checks.map((c: any) => c.id)).toEqual([
        "simple_mode_enabled",
        "stealth_enabled",
        "gate_parked",
        "provider_output_bare_continue",
        "no_leaked_control_fields",
        "proof_break_cleaned",
      ]);
      expect(proof.break.status).toBe("denied");
      expect(proof.threatModel).toContain("continue");
      expect(proof.simpleMode).toBeTruthy();
      const queue = await fetch(base + "/api/step/queue?paused=1").then((r) => r.json() as Promise<any>);
      expect(queue.breaks.some((b: any) => b.toolName === "Proof")).toBe(false);

      const verbProof = await post(base, "/api/reverse/dispatch", {
        verb: "simpleMode.proof",
        origin: "cli",
        args: {},
      }).then((r) => r.json() as Promise<any>);
      expect(verbProof.ok).toBe(true);
      expect(verbProof.providerVisibleOutput).toEqual({ continue: true });
      expect(verbProof.simpleMode.enabled).toBe(true);

      const disabled = await post(base, "/api/simple-mode", { enabled: false }).then((r) => r.json() as Promise<any>);
      expect(disabled.ok).toBe(true);
      expect(disabled.simpleMode.enabled).toBe(false);
      expect(disabled.stealth.enabled).toBe(false);
      expect(disabled.viewMenu.checked).toBe(false);

      await post(base, "/api/stealth", { enabled: true });
      const enabledAgain = await post(base, "/api/simple-mode", { enabled: true }).then((r) => r.json() as Promise<any>);
      expect(enabledAgain.stealth.enabled).toBe(true);
      const disabledAgain = await post(base, "/api/simple-mode", { enabled: false }).then((r) => r.json() as Promise<any>);
      expect(disabledAgain.stealth.enabled).toBe(true);
      await post(base, "/api/stealth", { enabled: false });

      await post(base, "/api/simple-mode", { enabled: true });
      await post(base, "/api/stealth", { enabled: false });
      const failedProof = await post(base, "/api/simple-mode/proof", {}).then((r) => r.json() as Promise<any>);
      expect(failedProof.ok).toBe(false);
      expect(failedProof.checks.find((c: any) => c.id === "stealth_enabled").ok).toBe(false);
      await post(base, "/api/simple-mode", { enabled: false });
    } finally {
      running.stop();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
