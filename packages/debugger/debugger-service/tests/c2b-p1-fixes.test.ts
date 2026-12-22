import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { AutomatonDebuggerStore, compileNaturalLanguageToAutomaton } from "../src/nl-automaton-compiler.ts";
import { startDebuggerServer } from "../server.ts";

const SERVICE_DIR = resolve(import.meta.dir, "..");
const PUBLIC_DIR = join(SERVICE_DIR, "public");

function post(running: { url: string; authHeaders: Record<string, string> }, p: string, body: unknown) {
  return fetch(running.url + p, {
    method: "POST",
    headers: { "content-type": "application/json", origin: running.url, ...running.authHeaders },
    body: JSON.stringify(body),
  });
}

describe("C2B P1 fixes (UI/UX scrutiny Cycle 2B)", () => {
  test("C2B-01: gibberish natural language throws instead of fabricating a fake automaton", () => {
    for (const junk of ["asdfqwer 12345 !!!", "zzzz qqqq", "lorem ipsum dolor sit amet"]) {
      expect(() => compileNaturalLanguageToAutomaton("Junk", junk)).toThrow(/Could not parse natural language/i);
    }
    const dir = mkdtempSync(join(tmpdir(), "c2b-01-"));
    const store = new AutomatonDebuggerStore(join(dir, "aut.sqlite"));
    try {
      const before = store.listAutomatons().length;
      expect(() => store.compileAndSave("Junk", "asdfqwer 12345 !!!")).toThrow(/Could not parse natural language/i);
      expect(store.listAutomatons().length).toBe(before);
    } finally {
      store.close();
      try { rmSync(dir, { recursive: true, force: true }); } catch {}
    }
  });

  test("C2B-05: rewind/Reset preserves future frames and freeze flag; stepping from rewind forks only new branch", () => {
    const dir = mkdtempSync(join(tmpdir(), "c2b-05-"));
    const store = new AutomatonDebuggerStore(join(dir, "aut.sqlite"));
    try {
      const aut = store.listAutomatons()[0]!;
      const id = aut.automatonId;
      store.step(id, { event: "charter_ready" });
      store.step(id, { event: "wip1_claimed" });
      store.step(id, { event: "slice_complete" });
      expect(store.listFrames(id, 5000).length).toBe(3);

      store.setFrozen(id, true);
      const reset = store.timeTravel(id, 0);
      expect(reset.stepCount).toBe(0);
      expect(reset.frozen).toBe(true);
      expect(store.listFrames(id, 5000).length).toBe(3);

      const rewind = store.timeTravel(id, 1);
      expect(rewind.stepCount).toBe(1);
      expect(rewind.frozen).toBe(true);
      expect(store.listFrames(id, 5000).map((f) => f.stepIndex).sort()).toEqual([1, 2, 3]);

      store.setFrozen(id, false);
      store.step(id, { event: "wip1_claimed" });
      expect(store.listFrames(id, 5000).map((f) => f.stepIndex).sort()).toEqual([1, 2]);
    } finally {
      store.close();
      try { rmSync(dir, { recursive: true, force: true }); } catch {}
    }
  });

  test("C2B-01/05/07/03 API: compile gibberish is 4xx, 45-step list includes early frames, automatonId selects automaton", async () => {
    const dir = mkdtempSync(join(tmpdir(), "c2b-api-"));
    const running = startDebuggerServer({
      port: 0,
      hostname: "127.0.0.1",
      workspaceRoot: join(SERVICE_DIR, ".."),
      dbPath: join(dir, "debugger.sqlite"),
      gobpDataDir: join(dir, "gobp"),
    });
    try {
      const beforeList = (await fetch(running.url + "/api/automaton/list").then((r) => r.json())) as any;
      const gibberish = await post(running, "/api/automaton/compile", {
        name: "Gibberish",
        naturalLanguage: "asdfqwer 12345 !!!",
      });
      expect(gibberish.status).toBeGreaterThanOrEqual(400);
      expect(gibberish.status).toBeLessThan(500);
      const afterList = (await fetch(running.url + "/api/automaton/list").then((r) => r.json())) as any;
      expect(afterList.automatons.length).toBe(beforeList.automatons.length);

      const compiledRes = await post(running, "/api/automaton/compile", {
        name: "Loop 45",
        naturalLanguage: "Start at A. A -> B on tick. B -> A on tick. Accept at A.",
      });
      expect(compiledRes.status).toBe(201);
      const compiled = (await compiledRes.json()) as any;
      const autId = compiled.automaton.automatonId as string;
      for (let i = 1; i <= 45; i++) {
        const stepRes = await post(running, "/api/automaton/step", { automatonId: autId, event: "tick" });
        expect(stepRes.status).toBe(200);
      }
      const list45 = (await fetch(running.url + "/api/automaton/list?automatonId=" + encodeURIComponent(autId)).then((r) => r.json())) as any;
      expect(list45.active.automatonId).toBe(autId);
      const idx = (list45.frames as Array<{ stepIndex: number }>).map((f) => f.stepIndex).sort((a, b) => a - b);
      expect(idx.length).toBe(45);
      expect(idx[0]).toBe(1);
      expect(idx[44]).toBe(45);

      await post(running, "/api/automaton/freeze", { automatonId: autId, frozen: true });
      const resetRes = await post(running, "/api/automaton/time-travel", { automatonId: autId, stepIndex: 0 });
      expect(resetRes.status).toBe(200);
      const resetBody = (await resetRes.json()) as any;
      expect(resetBody.automaton.frozen).toBe(true);
      expect(resetBody.automaton.stepCount).toBe(0);
      expect(resetBody.frames.length).toBe(45);

      const otherId = beforeList.active.automatonId as string;
      const selected = (await fetch(running.url + "/api/automaton/list?automatonId=" + encodeURIComponent(otherId)).then((r) => r.json())) as any;
      expect(selected.active.automatonId).toBe(otherId);
      const missing = await fetch(running.url + "/api/automaton/list?automatonId=aut-does-not-exist");
      expect(missing.status).toBe(404);
    } finally {
      running.stop();
      try { rmSync(dir, { recursive: true, force: true }); } catch {}
    }
  });

  test("C2B-02/03/04/06 UI wiring: app-tracks loaded, Time-Machine rendered, full transition events, zoom/pan controls and long-ID CSS", () => {
    const html = readFileSync(join(PUBLIC_DIR, "index.html"), "utf8");
    const app = readFileSync(join(PUBLIC_DIR, "app.js"), "utf8");
    const css = readFileSync(join(PUBLIC_DIR, "hollow-shell.css"), "utf8");
    const tracks = readFileSync(join(PUBLIC_DIR, "app-tracks.js"), "utf8");

    expect(html.indexOf('/assets/app-tracks.js')).toBeGreaterThan(-1);
    expect(html.indexOf('/assets/app-tracks.js')).toBeLessThan(html.indexOf('/assets/app.js'));
    expect(html).toContain('data-testid="zoom-in"');
    expect(html).toContain('data-testid="zoom-out"');
    expect(html).toContain('data-testid="zoom-reset"');
    expect(tracks).toContain("window.DebuggerTracks");
    expect(app).toContain("window.DebuggerTracks.renderTimeMachineCard");
    expect(app).toContain("window.DebuggerTracks.loadBranches");
    expect(app).toContain("function renderAllTransitionEvents()");
    expect(app).toContain("function applyStageTransform()");
    expect(app).toContain("function loadAutomatonById(");
    expect(app).toContain("/api/automaton/list?automatonId=");
    expect(app).toContain("decorateSvgLabels()");
    expect(css).toContain("#active-state-pill");
    expect(css).toContain("#outgoing-chips .chip");
    expect(css).toContain("#transition-table-wrap td:first-child .mono-text");
    expect(css).toContain(".zoom-controls");
  });
});
