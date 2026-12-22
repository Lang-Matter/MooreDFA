import { Database } from "bun:sqlite";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { AutomatonDebuggerStore, type CompiledAutomaton } from "./nl-automaton-compiler.ts";

export interface FrozenBranchSnapshot {
  snapshotId: string;
  automatonId: string;
  branchName: string;
  parentSnapshotId: string | null;
  stateAtFreeze: string;
  stepIndexAtFreeze: number;
  stateHash: string;
  note: string;
  automatonJson: CompiledAutomaton;
  framesJson: unknown[];
  createdAt: string;
}

export interface ReplayVerification {
  ok: boolean;
  snapshotId: string;
  replayedSteps: number;
  finalState: string;
  expectedState: string;
  stateHashMatch: boolean;
  durationMs: number;
}

export interface BranchDiffReport {
  snapshotA: string;
  snapshotB: string;
  branchA: string;
  branchB: string;
  stateA: string;
  stateB: string;
  stepDelta: number;
  divergedAtStep: number | null;
  identicalHistory: boolean;
}

export interface ForkRecord {
  forkId: string;
  automatonId: string;
  parentForkId: string | null;
  parentSnapshotId: string | null;
  branchName: string;
  rootAutomatonId: string;
  active: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ForkSummary extends ForkRecord {
  currentState: string | null;
  stepCount: number | null;
  frozen: boolean | null;
  latestSnapshotId: string | null;
  latestSnapshotAt: string | null;
  automatonName: string | null;
}

function sha256(val: unknown): string {
  return crypto.createHash("sha256").update(JSON.stringify(val)).digest("hex");
}

/**
 * Track 2: Full SQLite WAL Freeze, Fork, Deterministic Replay & Branch Diff Time-Machine
 * strictly scoped inside `service:debugger` (zero cross-service imports).
 */
export class AutomatonTimeMachine {
  private db: Database;
  private ownsDb: boolean;

  constructor(source: Database | string) {
    this.ownsDb = typeof source === "string";
    if (this.ownsDb) {
      const dbPath = source as string;
      if (dbPath !== ":memory:") {
        fs.mkdirSync(path.dirname(dbPath), { recursive: true });
      }
      this.db = new Database(dbPath);
      this.db.exec("PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;");
    } else {
      this.db = source as Database;
    }
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS automaton_freeze_snapshots (
        snapshot_id TEXT PRIMARY KEY,
        automaton_id TEXT NOT NULL,
        branch_name TEXT NOT NULL,
        parent_snapshot_id TEXT,
        state_at_freeze TEXT NOT NULL,
        step_index_at_freeze INTEGER NOT NULL,
        state_hash TEXT NOT NULL,
        note TEXT NOT NULL,
        automaton_json TEXT NOT NULL,
        frames_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS automaton_forks (
        fork_id TEXT PRIMARY KEY,
        automaton_id TEXT NOT NULL,
        parent_fork_id TEXT,
        parent_snapshot_id TEXT,
        branch_name TEXT NOT NULL,
        root_automaton_id TEXT NOT NULL,
        active INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
    `);
    try {
      this.db.exec(
        "CREATE UNIQUE INDEX IF NOT EXISTS idx_automaton_forks_branch_name ON automaton_forks(branch_name);",
      );
    } catch {
      // Existing DB may contain legacy duplicate branch names; uniqueness enforced on new inserts.
    }
  }

  private rowToFork(r: any): ForkRecord {
    return {
      forkId: r.fork_id,
      automatonId: r.automaton_id,
      parentForkId: r.parent_fork_id ?? null,
      parentSnapshotId: r.parent_snapshot_id ?? null,
      branchName: r.branch_name,
      rootAutomatonId: r.root_automaton_id,
      active: Boolean(r.active),
      createdAt: r.created_at,
      updatedAt: r.updated_at,
    };
  }

  private rowToSnapshot(r: any): FrozenBranchSnapshot {
    return {
      snapshotId: r.snapshot_id,
      automatonId: r.automaton_id,
      branchName: r.branch_name,
      parentSnapshotId: r.parent_snapshot_id ?? null,
      stateAtFreeze: r.state_at_freeze,
      stepIndexAtFreeze: r.step_index_at_freeze,
      stateHash: r.state_hash,
      note: r.note,
      automatonJson: JSON.parse(r.automaton_json),
      framesJson: JSON.parse(r.frames_json),
      createdAt: r.created_at,
    };
  }

  freezeSnapshot(
    store: AutomatonDebuggerStore,
    automatonId: string,
    opts?: { branchName?: string; note?: string; parentSnapshotId?: string | null; keepFrozen?: boolean },
  ): FrozenBranchSnapshot {
    const aut = store.getAutomaton(automatonId);
    if (!aut) throw new Error(`Automaton ${automatonId} not found`);
    const wasFrozen = Boolean(aut.frozen);
    store.setFrozen(automatonId, true);
    try {
      const frozenAut = store.getAutomaton(automatonId)!;
      const frames = store.listAllFrames(automatonId);
      const stateHash = sha256({
        currentState: frozenAut.currentState,
        stepCount: frozenAut.stepCount,
        frameTransitions: frames.map((f) => `${f.stepIndex}:${f.fromState}->${f.toState}:${f.event}`),
      });

      const snap: FrozenBranchSnapshot = {
        snapshotId: `frz-${crypto.randomBytes(4).toString("hex")}`,
        automatonId,
        branchName: opts?.branchName?.trim() || "main",
        parentSnapshotId: opts?.parentSnapshotId ?? null,
        stateAtFreeze: frozenAut.currentState,
        stepIndexAtFreeze: frozenAut.stepCount,
        stateHash,
        note: opts?.note?.trim() || `Frozen at ${frozenAut.currentState} (step ${frozenAut.stepCount})`,
        automatonJson: frozenAut,
        framesJson: frames,
        createdAt: new Date().toISOString(),
      };

      this.db
        .query(
          `INSERT INTO automaton_freeze_snapshots
           (snapshot_id, automaton_id, branch_name, parent_snapshot_id, state_at_freeze, step_index_at_freeze, state_hash, note, automaton_json, frames_json, created_at)
           VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)`,
        )
        .run(
          snap.snapshotId,
          snap.automatonId,
          snap.branchName,
          snap.parentSnapshotId,
          snap.stateAtFreeze,
          snap.stepIndexAtFreeze,
          snap.stateHash,
          snap.note,
          JSON.stringify(snap.automatonJson),
          JSON.stringify(snap.framesJson),
          snap.createdAt,
        );
      return snap;
    } finally {
      if (!opts?.keepFrozen && !wasFrozen) {
        store.setFrozen(automatonId, false);
      }
    }
  }

  private canReplayFrames(
    automaton: CompiledAutomaton,
    frames: Array<{ event: string; toState: string }>,
  ): boolean {
    let cursor = automaton.initialState;
    for (const f of frames) {
      const outgoing = automaton.transitions.filter((t) => t.from === cursor);
      const exact = outgoing.find((t) => t.event === f.event && t.to === f.toState);
      const fold = outgoing.find(
        (t) => t.event.toLowerCase() === String(f.event ?? "").toLowerCase() && t.to === f.toState,
      );
      const chosen = exact ?? fold;
      if (!chosen) return false;
      cursor = chosen.to;
    }
    return true;
  }

  forkFromSnapshot(
    store: AutomatonDebuggerStore,
    snapshotId: string,
    newBranchName: string,
  ): { forkedAutomaton: CompiledAutomaton; branchSnapshot: FrozenBranchSnapshot } {
    const branchName = String(newBranchName ?? "").trim();
    if (!branchName) throw new Error("branchName is required");
    const snap = this.getSnapshot(snapshotId);
    if (!snap) throw new Error(`Snapshot ${snapshotId} not found`);

    const existingBranch = this.db
      .query("SELECT fork_id FROM automaton_forks WHERE branch_name = ?1 LIMIT 1")
      .get(branchName) as { fork_id: string } | null;
    if (existingBranch) {
      throw new Error(`Fork branch name "${branchName}" already exists`);
    }

    const executeFork = (): { forkedAutomaton: CompiledAutomaton; branchSnapshot: FrozenBranchSnapshot } => {
      const frames = (snap.framesJson as Array<{ event: string; toState: string }>) ?? [];
      const replayable = this.canReplayFrames(snap.automatonJson, frames);
      let forked: CompiledAutomaton;
      if (replayable) {
        forked = store.importAutomatonStructure(
          snap.automatonJson,
          `${snap.automatonJson.name} [${branchName}]`,
        );
        for (const f of frames) {
          store.step(forked.automatonId, { event: f.event, targetState: f.toState });
        }
      } else {
        // Post-redefine snapshot: historical frames may predate the redefined transition graph.
        // Restore the exact snapshot state, step count, and frame history instead of crashing.
        const namedAutomaton: CompiledAutomaton = {
          ...snap.automatonJson,
          name: `${snap.automatonJson.name} [${branchName}]`,
          currentState: snap.stateAtFreeze,
          stepCount: snap.stepIndexAtFreeze,
          frozen: false,
        };
        forked = store.loadAutomatonImage(namedAutomaton, snap.framesJson as any[], {
          mode: "new",
          preserveFrozen: false,
        }).automaton;
      }

      let createdSnapshotId: string | null = null;
      try {
        const branchSnapshot = this.freezeSnapshot(store, forked.automatonId, {
          branchName,
          parentSnapshotId: snapshotId,
          note: `Forked branch '${branchName}' from ${snapshotId} at ${snap.stateAtFreeze}`,
          keepFrozen: false,
        });
        createdSnapshotId = branchSnapshot.snapshotId;
        const ready = store.setFrozen(forked.automatonId, false)!;
        const parentFork = this.db
          .query("SELECT fork_id, root_automaton_id FROM automaton_forks WHERE automaton_id = ?1 ORDER BY updated_at DESC, rowid DESC LIMIT 1")
          .get(snap.automatonId) as { fork_id: string; root_automaton_id: string } | null;
        const now = new Date().toISOString();
        const forkId = `fork-${crypto.randomBytes(4).toString("hex")}`;
        this.db
          .query(
            `INSERT INTO automaton_forks
             (fork_id, automaton_id, parent_fork_id, parent_snapshot_id, branch_name, root_automaton_id, active, created_at, updated_at)
             VALUES (?1, ?2, ?3, ?4, ?5, ?6, 0, ?7, ?7)`,
          )
          .run(
            forkId,
            ready.automatonId,
            parentFork?.fork_id ?? null,
            snapshotId,
            branchName,
            parentFork?.root_automaton_id ?? snap.automatonId,
            now,
          );
        return { forkedAutomaton: ready, branchSnapshot };
      } catch (err) {
        if (store.getDatabase() !== this.db) {
          try {
            store.deleteAutomaton(forked.automatonId);
          } catch {}
          if (createdSnapshotId) {
            try {
              this.db.query("DELETE FROM automaton_freeze_snapshots WHERE snapshot_id = ?1").run(createdSnapshotId);
            } catch {}
          }
        }
        throw err;
      }
    };

    try {
      if (store.getDatabase() === this.db) {
        return this.db.transaction(executeFork).immediate();
      }
      return executeFork();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/UNIQUE constraint failed: automaton_forks\.branch_name/i.test(msg)) {
        throw new Error(`Fork branch name "${branchName}" already exists`);
      }
      throw err;
    }
  }

  getFork(forkId: string): ForkRecord | null {
    const row = this.db.query("SELECT * FROM automaton_forks WHERE fork_id = ?1").get(forkId) as any;
    return row ? this.rowToFork(row) : null;
  }

  findFork(ref: { forkId?: string; automatonId?: string; branchName?: string }): ForkRecord | null {
    if (ref.forkId) {
      const byId = this.getFork(ref.forkId);
      if (byId) return byId;
    }
    if (ref.automatonId) {
      const row = this.db
        .query("SELECT * FROM automaton_forks WHERE automaton_id = ?1 ORDER BY updated_at DESC LIMIT 1")
        .get(ref.automatonId) as any;
      return row ? this.rowToFork(row) : null;
    }
    if (ref.branchName) {
      const row = this.db
        .query("SELECT * FROM automaton_forks WHERE branch_name = ?1 ORDER BY active DESC, updated_at DESC LIMIT 1")
        .get(ref.branchName) as any;
      return row ? this.rowToFork(row) : null;
    }
    return null;
  }

  listForks(limit = 100): ForkRecord[] {
    const safeLimit = Number.isFinite(limit) && limit >= 1 ? Math.min(500, Math.floor(limit)) : 100;
    const rows = this.db
      .query("SELECT * FROM automaton_forks ORDER BY active DESC, updated_at DESC, rowid DESC LIMIT ?1")
      .all(safeLimit) as any[];
    return rows.map((row) => this.rowToFork(row));
  }

  setActiveFork(ref: { forkId?: string; automatonId?: string; branchName?: string }): ForkRecord {
    const fork = this.findFork(ref);
    if (!fork) throw new Error("Fork not found");
    this.db.transaction(() => {
      let bumped = new Date().toISOString();
      const hasAutomatons = Boolean(
        this.db.query("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'debugger_automatons'").get(),
      );
      if (hasAutomatons) {
        const maxRow = this.db
          .query("SELECT MAX(updated_at) AS max_ts FROM debugger_automatons")
          .get() as { max_ts: string | null } | null;
        if (maxRow?.max_ts && bumped <= maxRow.max_ts) {
          const ms = Date.parse(maxRow.max_ts);
          bumped = Number.isFinite(ms) ? new Date(ms + 1).toISOString() : bumped;
        }
        this.db
          .query("UPDATE debugger_automatons SET updated_at = ?1 WHERE automaton_id = ?2")
          .run(bumped, fork.automatonId);
      }
      this.db.query("UPDATE automaton_forks SET active = 0").run();
      this.db
        .query("UPDATE automaton_forks SET active = 1, updated_at = ?1 WHERE fork_id = ?2")
        .run(bumped, fork.forkId);
    }).immediate();
    return this.getFork(fork.forkId)!;
  }

  getActiveFork(): ForkRecord | null {
    const row = this.db
      .query("SELECT * FROM automaton_forks WHERE active = 1 ORDER BY updated_at DESC LIMIT 1")
      .get() as any;
    return row ? this.rowToFork(row) : null;
  }

  touchForkByAutomaton(automatonId: string): ForkRecord | null {
    const fork = this.findFork({ automatonId });
    if (!fork) return null;
    this.db
      .query("UPDATE automaton_forks SET updated_at = ?1 WHERE fork_id = ?2")
      .run(new Date().toISOString(), fork.forkId);
    return this.getFork(fork.forkId);
  }

  latestSnapshotForAutomaton(automatonId: string): FrozenBranchSnapshot | null {
    const row = this.db
      .query("SELECT * FROM automaton_freeze_snapshots WHERE automaton_id = ?1 ORDER BY created_at DESC, rowid DESC LIMIT 1")
      .get(automatonId) as any;
    return row ? this.rowToSnapshot(row) : null;
  }

  latestSnapshotByBranch(branchName: string): FrozenBranchSnapshot | null {
    const row = this.db
      .query("SELECT * FROM automaton_freeze_snapshots WHERE branch_name = ?1 ORDER BY created_at DESC, rowid DESC LIMIT 1")
      .get(branchName) as any;
    return row ? this.rowToSnapshot(row) : null;
  }

  summarizeForks(store: AutomatonDebuggerStore, limit = 100): ForkSummary[] {
    return this.listForks(limit).map((fork) => {
      const automaton = store.getAutomaton(fork.automatonId);
      const latest = this.latestSnapshotForAutomaton(fork.automatonId);
      return {
        ...fork,
        currentState: automaton?.currentState ?? null,
        stepCount: automaton?.stepCount ?? null,
        frozen: automaton?.frozen ?? null,
        latestSnapshotId: latest?.snapshotId ?? null,
        latestSnapshotAt: latest?.createdAt ?? null,
        automatonName: automaton?.name ?? null,
      };
    });
  }

  getForkLineage(ref: { forkId?: string; automatonId?: string; branchName?: string }): ForkRecord[] {
    const fork = this.findFork(ref);
    if (!fork) throw new Error("Fork not found");
    const lineage: ForkRecord[] = [];
    const seen = new Set<string>();
    let current: ForkRecord | null = fork;
    while (current && !seen.has(current.forkId)) {
      lineage.unshift(current);
      seen.add(current.forkId);
      current = current.parentForkId ? this.getFork(current.parentForkId) : null;
    }
    return lineage;
  }

  diffForks(
    refA: { forkId?: string; automatonId?: string; branchName?: string; snapshotId?: string },
    refB: { forkId?: string; automatonId?: string; branchName?: string; snapshotId?: string },
    store?: AutomatonDebuggerStore,
  ): BranchDiffReport & { forkA: ForkRecord | null; forkB: ForkRecord | null } {
    type Side = {
      snapshotId: string;
      branchName: string;
      state: string;
      stepCount: number;
      frames: Array<{ fromState: string; toState: string; event: string }>;
      fork: ForkRecord | null;
    };
    const resolveSide = (ref: { forkId?: string; automatonId?: string; branchName?: string; snapshotId?: string }): Side | null => {
      const fork = this.findFork({ forkId: ref.forkId, automatonId: ref.automatonId, branchName: ref.branchName });
      if (store && fork) {
        const aut = store.getAutomaton(fork.automatonId);
        if (!aut) throw new Error("Both forks must resolve to existing automatons");
        const snap = this.latestSnapshotForAutomaton(fork.automatonId);
        return {
          snapshotId: snap?.snapshotId ?? fork.automatonId,
          branchName: fork.branchName,
          state: aut.currentState,
          stepCount: aut.stepCount,
          frames: store.listAllFrames(fork.automatonId),
          fork,
        };
      }
      const snap =
        (ref.snapshotId ? this.getSnapshot(ref.snapshotId) : null) ??
        (ref.forkId ? this.getSnapshot(ref.forkId) : null) ??
        (ref.branchName ? this.latestSnapshotByBranch(ref.branchName) : null) ??
        (ref.automatonId ? this.latestSnapshotForAutomaton(ref.automatonId) : null) ??
        (fork ? this.latestSnapshotForAutomaton(fork.automatonId) : null);
      if (!snap) return null;
      return {
        snapshotId: snap.snapshotId,
        branchName: snap.branchName,
        state: snap.stateAtFreeze,
        stepCount: snap.stepIndexAtFreeze,
        frames: (snap.framesJson as Array<{ fromState: string; toState: string; event: string }>) ?? [],
        fork,
      };
    };

    const sideA = resolveSide(refA);
    const sideB = resolveSide(refB);
    if (!sideA || !sideB) {
      throw new Error("Both forks (or snapshotIds) must resolve to a snapshot");
    }
    const maxLen = Math.max(sideA.frames.length, sideB.frames.length);
    let divergedAtStep: number | null = null;
    for (let i = 0; i < maxLen; i++) {
      const ka = sideA.frames[i] ? `${sideA.frames[i]!.fromState}->${sideA.frames[i]!.toState}:${sideA.frames[i]!.event}` : null;
      const kb = sideB.frames[i] ? `${sideB.frames[i]!.fromState}->${sideB.frames[i]!.toState}:${sideB.frames[i]!.event}` : null;
      if (ka !== kb) {
        divergedAtStep = i + 1;
        break;
      }
    }
    return {
      snapshotA: sideA.snapshotId,
      snapshotB: sideB.snapshotId,
      branchA: sideA.branchName,
      branchB: sideB.branchName,
      stateA: sideA.state,
      stateB: sideB.state,
      stepDelta: sideB.stepCount - sideA.stepCount,
      divergedAtStep,
      identicalHistory: divergedAtStep === null && sideA.state === sideB.state,
      forkA: sideA.fork,
      forkB: sideB.fork,
    };
  }

  replayVerify(_store: AutomatonDebuggerStore, snapshotId: string): ReplayVerification {
    const t0 = performance.now();
    const snap = this.getSnapshot(snapshotId);
    if (!snap) throw new Error(`Snapshot ${snapshotId} not found`);

    // Execute replay inside an ephemeral in-memory store so live debugger.sqlite is never hijacked
    const ephemeralStore = new AutomatonDebuggerStore(":memory:");
    try {
      const clone = ephemeralStore.importAutomatonStructure(
        snap.automatonJson,
        `${snap.automatonJson.name} [replay]`,
      );
      let replayedSteps = 0;
      for (const f of snap.framesJson as Array<{ event: string; toState: string }>) {
        ephemeralStore.step(clone.automatonId, { event: f.event, targetState: f.toState });
        replayedSteps++;
      }
      const finalAut = ephemeralStore.getAutomaton(clone.automatonId)!;
      const replayedFrames = ephemeralStore.listAllFrames(clone.automatonId);
      const replayedHash = sha256({
        currentState: finalAut.currentState,
        stepCount: finalAut.stepCount,
        frameTransitions: replayedFrames.map((f) => `${f.stepIndex}:${f.fromState}->${f.toState}:${f.event}`),
      });

      return {
        ok: replayedHash === snap.stateHash && finalAut.currentState === snap.stateAtFreeze,
        snapshotId,
        replayedSteps,
        finalState: finalAut.currentState,
        expectedState: snap.stateAtFreeze,
        stateHashMatch: replayedHash === snap.stateHash,
        durationMs: Math.max(1, Math.round(performance.now() - t0)),
      };
    } finally {
      ephemeralStore.close();
    }
  }

  diffBranches(snapshotIdA: string, snapshotIdB: string): BranchDiffReport {
    const a = this.getSnapshot(snapshotIdA);
    const b = this.getSnapshot(snapshotIdB);
    if (!a || !b) throw new Error("Both snapshotIdA and snapshotIdB must exist");

    const fa = a.framesJson as Array<{ stepIndex: number; fromState: string; toState: string; event: string }>;
    const fb = b.framesJson as Array<{ stepIndex: number; fromState: string; toState: string; event: string }>;
    const maxLen = Math.max(fa.length, fb.length);
    let divergedAtStep: number | null = null;
    for (let i = 0; i < maxLen; i++) {
      const ka = fa[i] ? `${fa[i]!.fromState}->${fa[i]!.toState}:${fa[i]!.event}` : null;
      const kb = fb[i] ? `${fb[i]!.fromState}->${fb[i]!.toState}:${fb[i]!.event}` : null;
      if (ka !== kb) {
        divergedAtStep = i + 1;
        break;
      }
    }

    return {
      snapshotA: a.snapshotId,
      snapshotB: b.snapshotId,
      branchA: a.branchName,
      branchB: b.branchName,
      stateA: a.stateAtFreeze,
      stateB: b.stateAtFreeze,
      stepDelta: b.stepIndexAtFreeze - a.stepIndexAtFreeze,
      divergedAtStep,
      identicalHistory: divergedAtStep === null && a.stateAtFreeze === b.stateAtFreeze,
    };
  }

  getSnapshot(snapshotId: string): FrozenBranchSnapshot | null {
    const row = this.db
      .query("SELECT * FROM automaton_freeze_snapshots WHERE snapshot_id = ?1")
      .get(snapshotId) as any;
    return row ? this.rowToSnapshot(row) : null;
  }

  listSnapshots(limit = 30): FrozenBranchSnapshot[] {
    const safeLimit = Number.isFinite(limit) && limit >= 1 ? Math.min(500, Math.floor(limit)) : 30;
    const rows = this.db
      .query("SELECT * FROM automaton_freeze_snapshots ORDER BY created_at DESC, rowid DESC LIMIT ?1")
      .all(safeLimit) as any[];
    return rows.map((r) => this.rowToSnapshot(r));
  }

  close() {
    if (this.ownsDb) this.db.close(false);
  }
}
