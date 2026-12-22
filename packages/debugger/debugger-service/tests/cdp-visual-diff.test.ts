import { describe, expect, test } from "bun:test";
import { runLiveCdpVisualDiff } from "../src/cdp-visual-diff.ts";

describe("Epoch 5: Live CDP Time-Travel Visual Diff Engine", () => {
  test("compares two live local UI snapshots via real Chrome CDPSession with deterministic deltas", async () => {
    const server = Bun.serve({
      port: 0,
      hostname: "127.0.0.1",
      fetch(req) {
        const url = new URL(req.url);
        const extra = url.pathname === "/twin-b" ? "<p style='color:#111'>Twin B</p>" : "";
        return new Response(
          `<!doctype html><html><body style="background:#fff;color:#111;margin:0;padding:16px"><h1>Moore CDP Fixture</h1>${extra}</body></html>`,
          { headers: { "Content-Type": "text/html; charset=utf-8" } },
        );
      },
    });
    const base = `http://127.0.0.1:${server.port}`;
    try {
      const report = await runLiveCdpVisualDiff(`${base}/`, `${base}/twin-b`, 15_000);
      expect(report.diffId).toStartWith("cdpdiff-");
      expect(report.baselineSnapshotId).toBeTruthy();
      expect(report.candidateSnapshotId).toBeTruthy();
      expect(typeof report.deltas.domNodes).toBe("number");
      expect(Number.isNaN(report.deltas.jsHeapUsedMB)).toBe(false);
      expect(Number.isNaN(report.deltas.contrastRisks)).toBe(false);
      expect(report.deltas.consoleErrors).toBe(0);
      expect(report.deltas.pageErrors).toBe(0);
      expect(report.regressionDetected).toBe(false);
    } finally {
      server.stop(true);
    }
  }, 90_000);
});
