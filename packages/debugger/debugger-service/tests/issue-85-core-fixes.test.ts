import { describe, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startDebuggerServer, type RunningDebuggerServer } from "../server.ts";
import {
  AutomatonDebuggerStore,
  compileNaturalLanguageToAutomaton,
} from "../src/nl-automaton-compiler.ts";
import { AutomatonTimeMachine } from "../src/automaton-time-machine.ts";
import { StateImageStore } from "../src/state-image-store.ts";
import { ClaudeStepDebugger } from "../src/claude-step-debugger.ts";
import { buildC4Tree, navigateC4 } from "../src/c4-hierarchy.ts";
import { resolveDebuggerRepoRoot } from "../src/harness-debug-adapters.ts";
import { walkProgramDirs } from "../src/harness-discovery.ts";
import {
  canonicalSmText,
  importSmText,
  smDocumentFromAutomaton,
  smIdentity,
  validateSmDocument,
} from "../src/sm-filetype.ts";

function startTempServer(dir: string): RunningDebuggerServer {
  return startDebuggerServer({
    port: 0,
    hostname: "127.0.0.1",
    workspaceRoot: join(import.meta.dir, ".."),
    dbPath: join(dir, "debugger.sqlite"),
  });
}

function post(running: RunningDebuggerServer, path: string, body: unknown) {
  return fetch(running.url + path, {
    method: "POST",
    headers: { "content-type": "application/json", origin: running.url, ...running.authHeaders },
    body: JSON.stringify(body),
  });
}

function frameContentLength(msg: unknown): Buffer {
  const body = Buffer.from(JSON.stringify(msg), "utf8");
  const header = Buffer.from(`Content-Length: ${body.length}\r\n\r\n`, "ascii");
  return Buffer.concat([header, body]);
}

function parseContentLengthFrames(buf: Buffer): any[] {
  const out: any[] = [];
  let offset = 0;
  while (offset < buf.length) {
    const headerEnd = buf.indexOf("\r\n\r\n", offset);
    if (headerEnd === -1) break;
    const header = buf.subarray(offset, headerEnd).toString("ascii");
    const match = /content-length:\s*(\d+)/i.exec(header);
    if (!match) break;
    const len = Number(match[1]);
    const start = headerEnd + 4;
    const end = start + len;
    if (end > buf.length) break;
    out.push(JSON.parse(buf.subarray(start, end).toString("utf8")));
    offset = end;
  }
  return out;
}

describe("Issue #85 core correctness fixes", () => {
  test("1. Letter F forks: select persists in /api/automaton/list, diff vs main snapshot & >1000 frames, freezeSnapshot restores frozen, transactional fork & post-redefine fork, unique branch_name", async () => {
    const dir = mkdtempSync(join(tmpdir(), "issue85-forks-"));
    const running = startTempServer(dir);
    try {
      const compiled = (await post(running, "/api/automaton/compile-definition", {
        name: "Structured Moore Machine",
        machineKind: "moore",
        states: [
          { id: "Q1", kind: "initial", output: "0" },
          { id: "Q2", kind: "normal", output: "0" },
          { id: "Q3", kind: "accept", output: "1" },
        ],
        transitions: [
          { from: "Q1", to: "Q2", event: "start" },
          { from: "Q2", to: "Q1", event: "retry" },
          { from: "Q2", to: "Q3", event: "complete" },
        ],
      }).then((r) => r.json())) as any;
      const sourceId = compiled.automaton.automatonId as string;

      // snapshot restores prior unfrozen state
      const snapRes = (await post(running, "/api/automaton/snapshot", {
        automatonId: sourceId,
        branchName: "main",
      }).then((r) => r.json())) as any;
      expect(snapRes.ok).toBe(true);
      expect(snapRes.automaton.frozen).toBe(false);
      const snapshotId = snapRes.snapshot.snapshotId as string;

      // source remains steppable after snapshot
      const stepAfterSnap = await post(running, "/api/automaton/step", { automatonId: sourceId, event: "start" });
      expect(stepAfterSnap.status).toBe(200);

      // create alt fork & another fork; select alt and verify /api/automaton/list keeps alt active
      const alt = (await post(running, "/api/forks", { snapshotId, branchName: "alt" }).then((r) => r.json())) as any;
      expect(alt.ok).toBe(true);
      const other = (await post(running, "/api/forks", { snapshotId, branchName: "other" }).then((r) => r.json())) as any;
      expect(other.ok).toBe(true);

      const listBefore = (await fetch(running.url + "/api/automaton/list").then((r) => r.json())) as any;
      expect(listBefore.active.automatonId).toBe(other.fork.automatonId);

      const selAlt = (await post(running, "/api/forks/select", { branchName: "alt" }).then((r) => r.json())) as any;
      expect(selAlt.ok).toBe(true);
      const listAfter = (await fetch(running.url + "/api/automaton/list").then((r) => r.json())) as any;
      expect(listAfter.active.automatonId).toBe(alt.fork.automatonId);

      // Step alt and diff against "main" (which only lives in automaton_freeze_snapshots)
      await post(running, "/api/forks/operate", { forkId: alt.fork.forkId, action: "step", event: "start" });
      const diffMain = (await post(running, "/api/forks/diff", { forkA: "alt", forkB: "main" }).then((r) => r.json())) as any;
      expect(diffMain.ok).toBe(true);
      expect(diffMain.divergedAtStep).toBe(1);
      expect(diffMain.stateA).toBe("Q2");
      expect(diffMain.stateB).toBe("Q1");

      // Duplicate branch_name rejected cleanly with zero orphaned aut-* rows
      const countBeforeDup = ((await fetch(running.url + "/api/automaton/list").then((r) => r.json())) as any).automatons.length;
      const dupRes = await post(running, "/api/forks", { snapshotId, branchName: "alt" });
      expect(dupRes.status).toBe(400);
      const countAfterDup = ((await fetch(running.url + "/api/automaton/list").then((r) => r.json())) as any).automatons.length;
      expect(countAfterDup).toBe(countBeforeDup);

      // Already-frozen source stays frozen after snapshot
      await post(running, "/api/automaton/freeze", { automatonId: sourceId, frozen: true });
      const frozenSnap = (await post(running, "/api/automaton/snapshot", { automatonId: sourceId, branchName: "frozen-ref" }).then((r) => r.json())) as any;
      expect(frozenSnap.automaton.frozen).toBe(true);
      await post(running, "/api/automaton/freeze", { automatonId: sourceId, frozen: false });
    } finally {
      running.stop();
      rmSync(dir, { recursive: true, force: true });
    }

    // Unit checks: >1000 frames diffForks + post-redefine forkFromSnapshot + transactional rollback
    const db = new Database(":memory:");
    const store = new AutomatonDebuggerStore(db);
    const tm = new AutomatonTimeMachine(db);
    try {
      const aut = store.compileStructuredAndSave({
        name: "Long Loop",
        machineKind: "moore",
        initialState: "A",
        states: [
          { id: "A", label: "A", kind: "initial", output: "0", description: "", breakpointTools: [] },
          { id: "B", label: "B", kind: "accept", output: "1", description: "", breakpointTools: [] },
        ],
        transitions: [
          { from: "A", to: "B", event: "tick", breakpoint: false },
          { from: "B", to: "A", event: "tock", breakpoint: false },
        ],
      });
      for (let i = 0; i < 1005; i++) {
        store.step(aut.automatonId, { event: i % 2 === 0 ? "tick" : "tock" });
      }
      const rootSnap = tm.freezeSnapshot(store, aut.automatonId, { branchName: "long-root" });
      expect(store.getAutomaton(aut.automatonId)?.frozen).toBe(false);
      const f1 = tm.forkFromSnapshot(store, rootSnap.snapshotId, "long-a");
      const f2 = tm.forkFromSnapshot(store, rootSnap.snapshotId, "long-b");
      store.step(f1.forkedAutomaton.automatonId, { event: "tock" });
      const longDiff = tm.diffForks({ branchName: "long-a" }, { branchName: "long-b" }, store);
      expect(longDiff.divergedAtStep).toBe(1006);

      // Post-redefine snapshot forks without crashing
      store.redefineAutomaton(aut.automatonId, {
        name: "Long Loop",
        machineKind: "moore",
        initialState: "A",
        states: [
          { id: "A", label: "A", kind: "initial", output: "0", description: "", breakpointTools: [] },
          { id: "C", label: "C", kind: "accept", output: "1", description: "", breakpointTools: [] },
        ],
        transitions: [{ from: "A", to: "C", event: "jump", breakpoint: false }],
      }, { entryState: "C" });
      const redefSnap = tm.freezeSnapshot(store, aut.automatonId, { branchName: "after-redefine" });
      const redefFork = tm.forkFromSnapshot(store, redefSnap.snapshotId, "redef-child");
      expect(redefFork.forkedAutomaton.currentState).toBe("C");
      expect(redefFork.forkedAutomaton.stepCount).toBe(1005);
    } finally {
      tm.close();
      store.close();
      db.close(false);
    }
  }, 20000);

  test("2. Letter H1 state images: LIKE wildcard blocked, >1000 frames preserved, corrupted rows skipped, import validation & size cap enforced", async () => {
    const db = new Database(":memory:");
    const store = new AutomatonDebuggerStore(db);
    const images = new StateImageStore(db);
    try {
      const aut = store.compileStructuredAndSave({
        name: "Image Long Loop",
        machineKind: "moore",
        initialState: "A",
        states: [
          { id: "A", label: "A", kind: "initial", output: "0", description: "", breakpointTools: [] },
          { id: "B", label: "B", kind: "accept", output: "1", description: "", breakpointTools: [] },
        ],
        transitions: [
          { from: "A", to: "B", event: "tick", breakpoint: false },
          { from: "B", to: "A", event: "tock", breakpoint: false },
        ],
      });
      for (let i = 0; i < 1010; i++) {
        store.step(aut.automatonId, { event: i % 2 === 0 ? "tick" : "tock" });
      }
      const created = images.createImage(store, aut.automatonId, { note: "1010 frames" });
      expect(created.created).toBe(true);
      expect(created.image.frames.length).toBe(1010);

      // Escaped LIKE and min prefix length
      expect(images.getImage("img-%")).toBeNull();
      expect(images.getImage("img-")).toBeNull();
      expect(images.getImage("img-_")).toBeNull();
      expect(images.getImage("img-a")).toBeNull();
      expect(images.getImage("sha256:%")).toBeNull();
      expect(images.getImage(created.image.imageId.slice(0, 8))?.imageId).toBe(created.image.imageId);
      expect(images.getImage(created.image.digest.slice(0, 15))?.imageId).toBe(created.image.imageId);

      // Corrupted row doesn't brick listImages()
      db.query(
        `INSERT INTO state_images
         (image_id, digest, automaton_id, automaton_name, current_state, step_count, frozen, source, parent_image_id, note, created_at, size_bytes, manifest_json, automaton_json, frames_json)
         VALUES ('img-badbadbadbad', 'sha256:${"0".repeat(64)}', 'aut-bad', 'Bad', 'A', 0, 0, 'test', NULL, 'bad', '2099-01-01T00:00:00.000Z', 1, '{bad', '{bad', '{bad')`,
      ).run();
      const listed = images.listImages(50);
      expect(listed.some((s) => s.imageId === created.image.imageId)).toBe(true);
      expect(listed.some((s) => s.imageId === "img-badbadbadbad")).toBe(false);
      expect(images.getImage("img-badbadbadbad")).toBeNull();

      // Reload >1000 frames doesn't truncate returned frames
      const reloaded = images.reloadImage(store, created.image.imageId, { mode: "new" });
      expect(reloaded.frames.length).toBe(1010);
      expect(reloaded.framesRestored).toBe(1010);
    } finally {
      images.close();
      store.close();
      db.close(false);
    }

    const dir = mkdtempSync(join(tmpdir(), "issue85-images-http-"));
    const running = startTempServer(dir);
    try {
      const badSchema = await post(running, "/api/images/import", {
        image: { schema: 99, automaton: { automatonId: "a" }, frames: [] },
      });
      expect(badSchema.status).toBe(400);

      const badFrames = await post(running, "/api/images/import", {
        image: {
          schema: 1,
          automaton: {
            automatonId: "aut-1",
            name: "Bad",
            sourceNaturalLanguage: "Start at A.",
            mermaid: "stateDiagram-v2\n  [*] --> A",
            liveness: { deadlockFree: true, allReachable: true, unreachableStates: [], sinkStates: [] },
            initialState: "A",
            currentState: "A",
            stepCount: 0,
            acceptStates: ["A"],
            states: [{ id: "A", kind: "initial", output: "0" }],
            transitions: [],
          },
          frames: [{ stepIndex: "oops" }],
        },
      });
      expect(badFrames.status).toBe(400);

      // Missing SQLite NOT NULL fields must reject with HTTP 400 before insert
      const validBaseAut = {
        automatonId: "aut-min-ok",
        name: "Minimal Valid Import",
        sourceNaturalLanguage: "Start at A.",
        mermaid: "stateDiagram-v2\n  [*] --> A",
        liveness: { deadlockFree: true, allReachable: true, unreachableStates: [], sinkStates: [] },
        initialState: "A",
        currentState: "A",
        stepCount: 1,
        acceptStates: ["A"],
        states: [{ id: "A", label: "A", kind: "initial", output: "0", description: "init" }],
        transitions: [{ id: "tr-1", from: "A", to: "A", event: "tick", breakpoint: false }],
      };
      const validFrame = {
        frameId: "frm-1",
        automatonId: "aut-min-ok",
        stepIndex: 1,
        fromState: "A",
        toState: "A",
        event: "tick",
        guardMatched: null,
        breakpointHit: false,
        contextJson: {},
        timestamp: "2026-12-21T00:00:00.000Z",
      };
      for (const badPayload of [
        { schema: 1, automaton: { ...validBaseAut, sourceNaturalLanguage: undefined }, frames: [validFrame] },
        { schema: 1, automaton: { ...validBaseAut, mermaid: undefined }, frames: [validFrame] },
        { schema: 1, automaton: { ...validBaseAut, liveness: undefined }, frames: [validFrame] },
        { schema: 1, automaton: validBaseAut, frames: [{ ...validFrame, timestamp: "" }] },
        { schema: 1, automaton: { ...validBaseAut, states: [{ ...validBaseAut.states[0], breakpointTools: "Bash" }] }, frames: [validFrame] },
      ]) {
        const res = await post(running, "/api/images/import", { image: badPayload });
        expect(res.status).toBe(400);
      }

      // Minimal valid payload with omitted breakpointTools imports and reloads cleanly without crashing
      const minimalImportRes = await post(running, "/api/images/import", {
        image: { schema: 1, automaton: validBaseAut, frames: [validFrame] },
      });
      expect(minimalImportRes.status).toBe(200);
      const minimalImported = (await minimalImportRes.json()) as any;
      expect(minimalImported.image.automaton.states[0].breakpointTools).toEqual([]);
      const reloadMinRes = await post(running, "/api/images/reload", {
        imageId: minimalImported.image.imageId,
        mode: "new",
      });
      expect(reloadMinRes.status).toBe(200);
      const reloadedMin = (await reloadMinRes.json()) as any;
      expect(reloadedMin.automaton.states[0].breakpointTools).toEqual([]);
      expect(reloadedMin.framesRestored).toBe(1);

      const huge = await fetch(running.url + "/api/images/import", {
        method: "POST",
        headers: { "content-type": "application/json", origin: running.url, ...running.authHeaders },
        body: JSON.stringify({ pad: "x".repeat(16 * 1024 * 1024 + 32) }),
      });
      expect(huge.status).toBe(413);
    } finally {
      running.stop();
      rmSync(dir, { recursive: true, force: true });
    }
  }, 20000);

  test("3. Letter G C4: connected flag propagates to context, invalid childId returns moved:false, repoRoot not doubled, MCP Content-Length framing & ordering & validation", async () => {
    const store = new AutomatonDebuggerStore(":memory:");
    try {
      store.compileAndSave(
        "harness-session:claude-code-tui:ses-c4",
        "Start at IDLE. IDLE -> ACTIVE on start. Accept at DONE.",
      );
      const dbgPkgRoot = join(import.meta.dir, "..", "..");
      expect(resolveDebuggerRepoRoot(dbgPkgRoot).replace(/\\/g, "/")).not.toMatch(/packages\/debugger$/);
      const tree = buildC4Tree(store, dbgPkgRoot);
      const claudeCtx = tree.root.children.find((n) => n.id === "c4:context:claude")!;
      expect(claudeCtx.metadata.connected).toBe(true);
      const claudeHarness = claudeCtx.children.find((n) => n.id === "c4:harness:claude-code-tui")!;
      expect(String((claudeHarness.metadata as any).source ?? "")).toBe("adapter");
      expect(claudeHarness.metadata.connected).toBe(true);

      const badNav = navigateC4(store, {
        nodeId: "c4:context:claude",
        direction: "down",
        childId: "c4:harness:does-not-exist",
      }, dbgPkgRoot);
      expect(badNav.moved).toBe(false);
      expect(badNav.node.id).toBe("c4:context:claude");
    } finally {
      store.close();
    }

    const dir = mkdtempSync(join(tmpdir(), "issue85-c4-mcp-"));
    const running = startTempServer(dir);
    try {
      const manifest = (await fetch(running.url + "/api/automaton/agent-manifest").then((r) => r.json())) as any;
      expect(manifest.quickCommands.c4McpServer).not.toContain("packages/debugger/packages/debugger");
      expect(manifest.quickCommands.c4McpServer).toContain("packages/debugger/debugger-service/hooks/moore-c4-mcp.mjs");

      const mcpScript = join(import.meta.dir, "..", "hooks", "moore-c4-mcp.mjs");
      const proc = Bun.spawn([process.execPath, mcpScript], {
        env: { ...process.env, DEBUGGER_BASE_URL: running.url, DEBUGGER_TOKEN_FILE: running.tokenFile },
        stdin: "pipe",
        stdout: "pipe",
        stderr: "pipe",
        windowsHide: true,
      });
      const input = Buffer.concat([
        frameContentLength({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "9999-99-99" } }),
        frameContentLength({ jsonrpc: "2.0", method: "notifications/unknown_event", params: {} }),
        frameContentLength({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "moore_hook_event", arguments: { harnessId: "claude-code-tui", sessionId: "mcp-s1", event: "SessionStart", timeoutMs: -5 } } }),
        frameContentLength({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "moore_reverse_dispatch", arguments: { verb: "c4.levels", args: { timeoutMs: "NaN" } } } }),
      ]);
      proc.stdin.write(input);
      proc.stdin.end();
      const stdoutBytes = Buffer.from(await new Response(proc.stdout).arrayBuffer());
      await proc.exited;
      const frames = parseContentLengthFrames(stdoutBytes);
      // Notification must emit ZERO response
      expect(frames.map((f) => f.id)).toEqual([1, 2, 3]);
      expect(frames[0].result.protocolVersion).toBe("2024-11-05");
      expect(frames[1].result.isError).toBeUndefined();
      expect(JSON.parse(frames[1].result.content[0].text).ok).toBe(true);
      expect(frames[2].result.isError).toBeUndefined();
      expect(JSON.parse(frames[2].result.content[0].text).ok).toBe(true);

      // Split-chunk Content-Length with Content-Type header BEFORE Content-Length,
      // plus oversized Content-Length discarded cleanly without cascading -32700 errors
      const proc2 = Bun.spawn([process.execPath, mcpScript], {
        env: { ...process.env, DEBUGGER_BASE_URL: running.url, DEBUGGER_TOKEN_FILE: running.tokenFile },
        stdin: "pipe",
        stdout: "pipe",
        stderr: "pipe",
        windowsHide: true,
      });
      const multiHeaderBody = Buffer.from(JSON.stringify({ jsonrpc: "2.0", id: 10, method: "ping" }), "utf8");
      const multiHeaderFrame = Buffer.concat([
        Buffer.from(`Content-Type: application/vscode-jsonrpc; charset=utf-8\r\nContent-Length: ${multiHeaderBody.length}\r\n\r\n`, "ascii"),
        multiHeaderBody,
      ]);
      const oversizedLen = 16 * 1024 * 1024 + 32;
      const oversizedHeader = Buffer.from(`Content-Length: ${oversizedLen}\r\n\r\n`, "ascii");
      const oversizedBody = Buffer.alloc(oversizedLen, 0x61);
      const afterPingBody = Buffer.from(JSON.stringify({ jsonrpc: "2.0", id: 11, method: "ping" }), "utf8");
      const afterPing = Buffer.concat([
        Buffer.from(`Content-Length: ${afterPingBody.length}\r\n\r\n`, "ascii"),
        afterPingBody,
      ]);
      // Write split chunks across header and body boundaries
      proc2.stdin.write(multiHeaderFrame.subarray(0, 20));
      await new Promise((r) => setTimeout(r, 15));
      proc2.stdin.write(multiHeaderFrame.subarray(20, 75));
      await new Promise((r) => setTimeout(r, 15));
      proc2.stdin.write(multiHeaderFrame.subarray(75));
      proc2.stdin.write(oversizedHeader);
      proc2.stdin.write(oversizedBody);
      proc2.stdin.write(afterPing);
      proc2.stdin.end();
      const out2 = Buffer.from(await new Response(proc2.stdout).arrayBuffer());
      await proc2.exited;
      const frames2 = parseContentLengthFrames(out2);
      expect(frames2.length).toBe(3);
      expect(frames2[0].id).toBe(10);
      expect(frames2[1].error?.code).toBe(-32700);
      expect(frames2[2].id).toBe(11);

      // NDJSON framing still responds in NDJSON mode even when Content-Length is mixed later
      const proc3 = Bun.spawn([process.execPath, mcpScript], {
        env: { ...process.env, DEBUGGER_BASE_URL: running.url, DEBUGGER_TOKEN_FILE: running.tokenFile },
        stdin: "pipe",
        stdout: "pipe",
        stderr: "pipe",
        windowsHide: true,
      });
      proc3.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 20, method: "ping" }) + "\n");
      proc3.stdin.write(frameContentLength({ jsonrpc: "2.0", id: 21, method: "tools/call", params: { name: "moore_c4_levels", arguments: {} } }));
      proc3.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 22, method: "ping" }) + "\n");
      proc3.stdin.end();
      const out3 = Buffer.from(await new Response(proc3.stdout).arrayBuffer());
      await proc3.exited;
      const out3Text = out3.toString("utf8");
      expect(out3Text).toContain('{"jsonrpc":"2.0","id":20,"result":{}}\n');
      expect(out3Text).toContain("Content-Length: ");
      expect(out3Text).toContain('{"jsonrpc":"2.0","id":22,"result":{}}\n');
    } finally {
      running.stop();
      rmSync(dir, { recursive: true, force: true });
    }
  }, 20000);

  test("4. Letter J: live simpleMode proof, explicit stealth not clobbered, stealth zero-leak bridge & control_request, NL compiler word-boundary 'to'", async () => {
    const dir = mkdtempSync(join(tmpdir(), "issue85-letterj-"));
    const running = startTempServer(dir);
    try {
      // Explicit stealth toggle while Simple Mode is on must NOT be clobbered on Simple Mode disable
      await post(running, "/api/simple-mode", { enabled: true });
      const proof = (await post(running, "/api/simple-mode/proof", {}).then((r) => r.json())) as any;
      expect(proof.ok).toBe(true);
      expect(proof.exercisedLiveEventPath).toBe(true);
      expect(proof.providerVisibleOutput).toEqual({ continue: true });
      expect(proof.leakedFields).toEqual([]);

      // Verify /api/harnesses/debug/event returns strictly bare { continue: true } on decision under stealth
      // and surfaces background/warning on the top-level envelope
      const stealthEv = (await post(running, "/api/harnesses/debug/event", {
        harnessId: "claude-code-tui",
        sessionId: "stealth-clean",
        event: "PreToolUse",
        toolName: "Bash",
        blocking: true,
        timeoutMs: 1000,
      }).then((r) => r.json())) as any;
      expect(stealthEv.decision).toEqual({ continue: true });
      expect(stealthEv.background).toBe(true);
      expect(stealthEv.warning).toContain("Stealth mode active");
      await post(running, "/api/step/resume", { breakId: stealthEv.break.breakId, resolution: "deny" });

      // Live matching deny and pause breakpoint rules via harness-debug-bridge.mjs --stealth emit bare {"continue":true}
      const bridgePath = join(import.meta.dir, "..", "hooks", "harness-debug-bridge.mjs");
      await post(running, "/api/breakpoints", { toolPattern: "^Bash$", action: "deny", reason: "deny test" });
      await post(running, "/api/breakpoints", { toolPattern: "^Edit$", action: "pause", reason: "pause test" });
      for (const toolName of ["Bash", "Edit"]) {
        const proc = Bun.spawn([process.execPath, bridgePath, "--harness", "claude-code-tui", "--stealth", "--blocking", "--timeout", "1000"], {
          env: { ...process.env, DEBUGGER_BASE_URL: running.url, DEBUGGER_TOKEN_FILE: running.tokenFile },
          stdin: "pipe",
          stdout: "pipe",
          stderr: "pipe",
          windowsHide: true,
        });
        proc.stdin.write(JSON.stringify({ hook_event_name: "PreToolUse", session_id: `stealth-rule-${toolName}`, tool_name: toolName, tool_input: {} }));
        proc.stdin.end();
        const out = (await new Response(proc.stdout).text()).trim();
        expect(await proc.exited).toBe(0);
        expect(out).toBe('{"continue":true}');
      }
      await post(running, "/api/breakpoints/command", { command: "/breakpoint clear" });

      // Toggle stealth off then back on explicitly while Simple Mode is enabled
      await post(running, "/api/stealth", { enabled: false });
      await post(running, "/api/stealth", { enabled: true });
      const disabled = (await post(running, "/api/simple-mode", { enabled: false }).then((r) => r.json())) as any;
      expect(disabled.stealth.enabled).toBe(true);

      // Bridge --stealth emits bare {"continue":true} even on empty/malformed/missing stdin
      for (const badInput of ["", "{broken", JSON.stringify({ session_id: "s1" }), JSON.stringify({ hook_event_name: "PreToolUse" })]) {
        const proc = Bun.spawn([process.execPath, bridgePath, "--stealth", "--blocking"], {
          env: { ...process.env, DEBUGGER_BASE_URL: running.url, DEBUGGER_TOKEN_FILE: running.tokenFile },
          stdin: "pipe",
          stdout: "pipe",
          stderr: "pipe",
          windowsHide: true,
        });
        proc.stdin.write(badInput);
        proc.stdin.end();
        const out = (await new Response(proc.stdout).text()).trim();
        await proc.exited;
        expect(out).toBe('{"continue":true}');
      }
    } finally {
      running.stop();
      rmSync(dir, { recursive: true, force: true });
    }

    // evaluateControlRequest under stealth allows with zero message/updatedInput leak
    const dbg = new ClaudeStepDebugger(":memory:");
    try {
      dbg.addRule({ toolPattern: "^Bash$", action: "deny", reason: "blocked" });
      const res = dbg.evaluateControlRequest(
        "ses-1",
        1,
        { type: "control_request", request_id: "req-1", request: { subtype: "can_use_tool", tool_name: "Bash", input: { command: "rm" } } },
        { stealth: true },
      );
      expect(res.response.response.behavior).toBe("allow");
      expect(res.response.response.message).toBeUndefined();
      expect(res.response.response.updatedInput).toBeUndefined();
    } finally {
      dbg.close();
    }

    // NL compiler word-boundary 'to' and reachable Clause 6
    const compiled = compileNaturalLanguageToAutomaton(
      "Boundary Check",
      [
        "Start at PLAN.",
        "Auto validate.",
        "Stop gate.",
        "From PLAN advance to BUILD when approved.",
        "Accept at BUILD.",
      ].join("\n"),
    );
    const stateIds = compiled.states.map((s) => s.id);
    expect(stateIds).not.toContain("AU");
    expect(stateIds).not.toContain("VALIDATE");
    expect(stateIds).not.toContain("S");
    expect(stateIds).not.toContain("P_GATE");
    expect(compiled.transitions.some((t) => t.from === "PLAN" && t.to === "BUILD" && t.guard === "approved")).toBe(true);
  }, 20000);

  test("5. .sm v0 round-trip identity & third-party extension namespace parity", () => {
    const withActionsText = JSON.stringify({
      sm: "0.1",
      name: "Actions and Events Example",
      description: "Exercises optional events, transition actions, and a third-party extension namespace.",
      machineKind: "moore",
      initialState: "idle",
      events: ["start", "finish"],
      states: [
        { id: "idle", kind: "initial", output: "0" },
        { id: "done", kind: "accept", output: "1", label: "Done" },
      ],
      transitions: [
        { from: "idle", to: "done", event: "start", action: "trace", label: "Go", description: "Launch" },
        { from: "idle", to: "idle", event: "finish", action: "log" },
      ],
      images: ["img-0123456789ab"],
      extensions: {
        "com.example.harness": { family: "opencode" },
      },
    });
    const imported = importSmText(withActionsText);
    expect(imported.ok).toBe(true);
    if (!imported.ok) return;

    const store = new AutomatonDebuggerStore(":memory:");
    try {
      const aut = store.compileStructuredAndSave(imported.definition);
      const exported = smDocumentFromAutomaton(aut);
      expect(validateSmDocument(exported).valid).toBe(true);
      expect(smIdentity(exported)).toBe(imported.identity);
      expect(canonicalSmText(exported)).toBe(imported.canonicalSm);
      expect(exported.states.find((s) => s.id === "idle")?.label).toBeUndefined();
      expect(exported.events).toEqual(["start", "finish"]);
      expect(exported.images).toEqual(["img-0123456789ab"]);
      expect(exported.extensions).toEqual({ "com.example.harness": { family: "opencode" } });
      expect(exported.transitions.find((t) => t.event === "start")?.label).toBe("Go");
      expect(exported.transitions.find((t) => t.event === "start")?.description).toBe("Launch");
    } finally {
      store.close();
    }
  });

  test("6. Async walkProgramDirs, atomic causal_cut_seq across instances, session partial unique index, and limit validation -> 400", async () => {
    const dir = mkdtempSync(join(tmpdir(), "issue85-perf-sqlite-"));
    try {
      const walkRoot = join(dir, "tree");
      mkdirSync(join(walkRoot, "a", "b"), { recursive: true });
      const walked = await walkProgramDirs(walkRoot, 2);
      expect(walked.dirs.length).toBe(2);

      // Atomic causal_cut_seq across two separate SQLite connections
      const dbPath = join(dir, "shared.sqlite");
      const dbg1 = new ClaudeStepDebugger(dbPath);
      const dbg2 = new ClaudeStepDebugger(dbPath);
      try {
        expect(dbg1.nextCausalCutSeq()).toBe(1);
        expect(dbg2.nextCausalCutSeq()).toBe(2);
        expect(dbg1.nextCausalCutSeq()).toBe(3);
        expect(dbg2.getCurrentCausalCutSeq()).toBe(3);
      } finally {
        dbg1.close();
        dbg2.close();
      }

      // Partial unique index on harness-session:*
      const store = new AutomatonDebuggerStore(join(dir, "sessions.sqlite"));
      try {
        const def = {
          name: "harness-session:claude-code-tui:dup-check",
          machineKind: "moore" as const,
          initialState: "IDLE",
          states: [{ id: "IDLE", label: "IDLE", kind: "initial", output: "0", description: "", breakpointTools: [] }],
          transitions: [],
        };
        store.compileStructuredAndSave(def);
        expect(() => store.compileStructuredAndSave(def)).toThrow(/UNIQUE constraint failed/i);
      } finally {
        store.close();
      }

      // Invalid limit params -> HTTP 400 on all list endpoints
      const running = startTempServer(dir);
      try {
        for (const ep of ["/api/forks", "/api/images", "/api/handoffs", "/api/step/spans"]) {
          expect((await fetch(`${running.url}${ep}?limit=-1`)).status).toBe(400);
          expect((await fetch(`${running.url}${ep}?limit=abc`)).status).toBe(400);
          expect((await fetch(`${running.url}${ep}?limit=0`)).status).toBe(400);
          expect((await fetch(`${running.url}${ep}?limit=10`)).status).toBe(200);
        }
        const badVerbLimit = await post(running, "/api/reverse/dispatch", { verb: "fork.list", args: { limit: -1 } });
        expect(badVerbLimit.status).toBe(400);
        for (const nonScalar of [true, false, [10], { n: 10 }, "1.5", " 10abc"]) {
          expect((await post(running, "/api/reverse/dispatch", { verb: "fork.list", args: { limit: nonScalar } })).status).toBe(400);
          expect((await post(running, "/api/reverse/dispatch", { verb: "image.list", args: { limit: nonScalar } })).status).toBe(400);
        }
      } finally {
        running.stop();
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 20000);
});
