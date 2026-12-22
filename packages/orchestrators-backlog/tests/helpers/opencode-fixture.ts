import { Database } from "bun:sqlite";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export interface FixtureSession {
  readonly id: string;
  readonly parentId?: string | null;
  readonly directory?: string | null;
  readonly title?: string | null;
  readonly agent?: string | null;
  readonly model?: string | Record<string, unknown> | null;
  readonly timeCreated: number;
  readonly timeUpdated: number;
  readonly timeIdle?: number | null;
  readonly timeBusy?: number | null;
  readonly timeArchived?: number | null;
  readonly timeSuspended?: number | null;
}

export interface FixtureMessage {
  readonly id: string;
  readonly sessionId: string;
  readonly type: "assistant" | "user" | "idle" | "synthetic" | "system" | "model-switched";
  readonly seq: number;
  readonly timeCreated: number;
  readonly timeUpdated?: number;
  readonly data: Record<string, unknown> | string;
}

export interface FixturePart {
  readonly messageId: string;
  readonly sessionId: string;
  readonly ordinal: number;
  readonly type: "tool" | "reasoning" | "text";
  readonly callId?: string | null;
  readonly timeCreated: number;
  readonly timeUpdated?: number;
  readonly data: Record<string, unknown> | string;
}

export interface FixtureSpec {
  readonly sessions: readonly FixtureSession[];
  readonly messages?: readonly FixtureMessage[];
  readonly parts?: readonly FixturePart[];
}

/** Create a hermetic OpenCode v2 SQLite fixture DB with the observed session_v2/message/part schema. */
export function createOpencodeFixtureDb(baseDir: string, fileName: string, spec: FixtureSpec): string {
  fs.mkdirSync(baseDir, { recursive: true });
  const dbPath = path.join(baseDir, fileName);
  fs.rmSync(dbPath, { force: true });
  const db = new Database(dbPath, { create: true, readwrite: true });
  try {
    db.run(`CREATE TABLE session_v2 (
      id text PRIMARY KEY,
      project_id text NOT NULL DEFAULT 'proj_fixture',
      workspace_id text,
      parent_id text,
      fork_session_id text,
      fork_boundary text,
      slug text NOT NULL DEFAULT 'fixture',
      directory text NOT NULL DEFAULT '',
      path text,
      title text,
      version text NOT NULL DEFAULT '2.6.4',
      share_url text,
      summary_additions integer,
      summary_deletions integer,
      summary_files integer,
      summary_diffs text,
      metadata text,
      cost real NOT NULL DEFAULT 0,
      tokens_input integer NOT NULL DEFAULT 0,
      tokens_output integer NOT NULL DEFAULT 0,
      tokens_reasoning integer NOT NULL DEFAULT 0,
      tokens_cache_read integer NOT NULL DEFAULT 0,
      tokens_cache_write integer NOT NULL DEFAULT 0,
      revert text,
      permission text,
      agent text,
      model text,
      time_created integer NOT NULL,
      time_updated integer NOT NULL,
      time_busy integer,
      time_idle integer,
      time_viewed integer,
      idle_outcome text,
      time_compacting integer,
      time_archived integer,
      time_suspended integer,
      resume_attempts integer NOT NULL DEFAULT 0
    )`);
    db.run(`CREATE TABLE session_message (
      id text PRIMARY KEY,
      session_id text NOT NULL,
      type text NOT NULL,
      seq integer NOT NULL,
      time_created integer NOT NULL,
      time_updated integer NOT NULL,
      data text NOT NULL
    )`);
    db.run(`CREATE TABLE session_part (
      message_id text NOT NULL,
      session_id text NOT NULL,
      ordinal integer NOT NULL,
      type text NOT NULL,
      call_id text,
      time_created integer NOT NULL,
      time_updated integer NOT NULL,
      data text NOT NULL,
      PRIMARY KEY (message_id, ordinal)
    )`);
    db.run("CREATE INDEX session_v2_parent_idx ON session_v2 (parent_id)");
    db.run("CREATE INDEX session_message_session_seq_idx ON session_message (session_id, seq)");

    const insertSession = db.prepare(
      `INSERT INTO session_v2 (id, parent_id, directory, title, agent, model, time_created, time_updated, time_busy, time_idle, time_archived, time_suspended)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const s of spec.sessions) {
      const modelJson =
        typeof s.model === "string" ? s.model : s.model !== null && s.model !== undefined ? JSON.stringify(s.model) : null;
      insertSession.run(
        s.id,
        s.parentId ?? null,
        s.directory ?? null,
        s.title ?? null,
        s.agent ?? null,
        modelJson,
        s.timeCreated,
        s.timeUpdated,
        s.timeBusy ?? null,
        s.timeIdle ?? null,
        s.timeArchived ?? null,
        s.timeSuspended ?? null,
      );
    }

    const insertMessage = db.prepare(
      "INSERT INTO session_message (id, session_id, type, seq, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?, ?, ?)",
    );
    for (const m of spec.messages ?? []) {
      insertMessage.run(
        m.id,
        m.sessionId,
        m.type,
        m.seq,
        m.timeCreated,
        m.timeUpdated ?? m.timeCreated,
        typeof m.data === "string" ? m.data : JSON.stringify(m.data),
      );
    }

    const insertPart = db.prepare(
      "INSERT INTO session_part (message_id, session_id, ordinal, type, call_id, time_created, time_updated, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    );
    for (const p of spec.parts ?? []) {
      insertPart.run(
        p.messageId,
        p.sessionId,
        p.ordinal,
        p.type,
        p.callId ?? null,
        p.timeCreated,
        p.timeUpdated ?? p.timeCreated,
        typeof p.data === "string" ? p.data : JSON.stringify(p.data),
      );
    }
  } finally {
    db.close();
  }
  return dbPath;
}

export const ROOT_ID = "ses_root0000001feQDlhxv81Fbyfmo";
export const SUB_ORCH_ID = "ses_suborch002ffeQDlhxv81Fbyfmo";
export const CHILD_RUN_ID = "ses_childrun03ffeZl8d6B4b68RbwE";
export const CHILD_IDLE_ID = "ses_childidle04ffeZl8d6B4b68Rbw";
export const CHILD_KILLED_ID = "ses_childkill05ffeZl8d6B4b68Rb";
export const GRANDCHILD_ID = "ses_grandchild6ffeZl8d6B4b68RbwE";

export const FIXTURE_SECRET = `ghp_${"Q".repeat(26)}`;

export interface SampleFixture {
  readonly dbPath: string;
  readonly baseDir: string;
  readonly rootDir: string;
  readonly spawnPartData: Record<string, Record<string, Record<string, unknown>>>;
}

/** Standard fixture covering root -> sub-orchestrator -> subagent hierarchy with running/idle/archived states. */
export function createSampleOpencodeFixture(baseDir: string): SampleFixture {
  const T0 = Date.parse("2026-12-19T10:00:00.000Z");
  const rootDir = path.join(baseDir, "workspace alpha");
  const sessionRows: FixtureSession[] = [
    {
      id: ROOT_ID,
      parentId: null,
      directory: rootDir,
      title: "Root Orchestrator Session",
      agent: null,
      model: { id: "openrouter/model-root", providerID: "openrouter" },
      timeCreated: T0,
      timeUpdated: T0 + 2_000,
      timeIdle: T0 + 2_000,
      timeBusy: T0 + 1_500,
      timeSuspended: T0 + 1_501,
    },
    {
      id: SUB_ORCH_ID,
      parentId: ROOT_ID,
      directory: rootDir,
      title: "Sub Orchestrator",
      agent: "sub-orchestrator",
      model: { id: "openrouter/model-sub", providerID: "openrouter" },
      timeCreated: T0 + 1_100,
      timeUpdated: T0 + 3_100,
      timeIdle: null,
      timeBusy: T0 + 1_101,
      timeSuspended: T0 + 1_102,
    },
    {
      id: CHILD_RUN_ID,
      parentId: ROOT_ID,
      directory: rootDir,
      title: "Running Worker",
      agent: "backend-engineer",
      model: { id: "openrouter/model-run", providerID: "openrouter" },
      timeCreated: T0 + 1_200,
      timeUpdated: T0 + 3_200,
      timeIdle: null,
      timeBusy: T0 + 1_201,
      timeSuspended: T0 + 1_202,
    },
    {
      id: CHILD_IDLE_ID,
      parentId: ROOT_ID,
      directory: rootDir,
      title: "Idle Worker",
      agent: "explore",
      model: null,
      timeCreated: T0 + 1_300,
      timeUpdated: T0 + 2_300,
      timeIdle: T0 + 2_301,
    },
    {
      id: CHILD_KILLED_ID,
      parentId: ROOT_ID,
      directory: rootDir,
      title: "Archived Worker",
      agent: "general",
      model: { id: "openrouter/model-killed", providerID: "openrouter" },
      timeCreated: T0 + 1_400,
      timeUpdated: T0 + 2_500,
      timeIdle: T0 + 2_300,
      timeArchived: T0 + 2_500,
    },
    {
      id: GRANDCHILD_ID,
      parentId: SUB_ORCH_ID,
      directory: rootDir,
      title: "QA Grandchild",
      agent: "qa-reviewer",
      model: { id: "openrouter/model-qa", providerID: "openrouter" },
      timeCreated: T0 + 1_500,
      timeUpdated: T0 + 2_600,
      timeIdle: T0 + 2_600,
    },
  ];

  const subagentPart = (
    sessionId: string,
    messageId: string,
    seq: number,
    ordinal: number,
    childId: string,
    agent: string,
    description: string,
    prompt: string,
  ): FixturePart => ({
    messageId,
    sessionId,
    ordinal,
    type: "tool",
    callId: `call-${childId.slice(-6)}`,
    timeCreated: T0 + 1_000 + seq * 10,
    timeUpdated: T0 + 1_005 + seq * 10,
    data: {
      type: "tool",
      id: `call-${childId.slice(-6)}`,
      name: "subagent",
      state: {
        status: "completed",
        input: { agent, description, prompt },
        content: [{ type: "text", text: `The subagent is working (sessionID: ${childId}).` }],
      },
    },
  });

  const spawnPartData: Record<string, Record<string, Record<string, unknown>>> = {};
  const parts: FixturePart[] = [
    subagentPart(ROOT_ID, "msg_root_spawn_sub", 1, 1, SUB_ORCH_ID, "sub-orchestrator", "Sub Orchestrator", "Lead the sub work"),
    subagentPart(
      ROOT_ID,
      "msg_root_spawn_run",
      2,
      1,
      CHILD_RUN_ID,
      "backend-engineer",
      "Running Worker",
      `Implement with token ${FIXTURE_SECRET} carefully`,
    ),
    subagentPart(ROOT_ID, "msg_root_spawn_idle", 3, 1, CHILD_IDLE_ID, "explore", "Idle Worker", "Explore the repo"),
    subagentPart(ROOT_ID, "msg_root_spawn_killed", 4, 1, CHILD_KILLED_ID, "general", "Archived Worker", "Old task"),
    subagentPart(SUB_ORCH_ID, "msg_sub_spawn_grand", 2, 1, GRANDCHILD_ID, "qa-reviewer", "QA Grandchild", "Audit the result"),
  ];
  for (const part of parts) {
    const key = `${part.messageId}::${(part.data as { state: { input: { description: string } } }).state.input.description}`;
    spawnPartData[key] = { root: { [part.messageId]: part.data as Record<string, unknown> } };
  }

  const messages: FixtureMessage[] = [
    {
      id: "msg_root_user_1",
      sessionId: ROOT_ID,
      type: "user",
      seq: 0,
      timeCreated: T0 + 10,
      data: { text: "Root prompt with secret " + FIXTURE_SECRET },
    },
    {
      id: "msg_root_spawn_sub",
      sessionId: ROOT_ID,
      type: "assistant",
      seq: 1,
      timeCreated: T0 + 1_000,
      data: { agent: "orchestrator", model: { id: "openrouter/model-root", providerID: "openrouter" } },
    },
    {
      id: "msg_root_spawn_run",
      sessionId: ROOT_ID,
      type: "assistant",
      seq: 2,
      timeCreated: T0 + 1_010,
      data: { agent: "orchestrator", model: { id: "openrouter/model-root", providerID: "openrouter" } },
    },
    {
      id: "msg_root_spawn_idle",
      sessionId: ROOT_ID,
      type: "assistant",
      seq: 3,
      timeCreated: T0 + 1_020,
      data: { agent: "orchestrator", model: { id: "openrouter/model-root", providerID: "openrouter" } },
    },
    {
      id: "msg_root_spawn_killed",
      sessionId: ROOT_ID,
      type: "assistant",
      seq: 4,
      timeCreated: T0 + 1_030,
      data: { agent: "orchestrator", model: { id: "openrouter/model-root", providerID: "openrouter" } },
    },
    {
      id: "msg_sub_user_1",
      sessionId: SUB_ORCH_ID,
      type: "user",
      seq: 0,
      timeCreated: T0 + 1_050,
      data: { text: "Sub orchestrator prompt" },
    },
    {
      id: "msg_sub_spawn_grand",
      sessionId: SUB_ORCH_ID,
      type: "assistant",
      seq: 2,
      timeCreated: T0 + 1_060,
      data: { agent: "sub-orchestrator", model: { id: "openrouter/model-sub", providerID: "openrouter" } },
    },
    {
      id: "msg_child_idle_assistant",
      sessionId: CHILD_IDLE_ID,
      type: "assistant",
      seq: 1,
      timeCreated: T0 + 1_100,
      data: { agent: "explore", model: { id: "openrouter/fallback-model", providerID: "openrouter" } },
    },
    {
      id: "msg_child_run_status",
      sessionId: CHILD_RUN_ID,
      type: "assistant",
      seq: 1,
      timeCreated: T0 + 1_200,
      data: { agent: "backend-engineer", model: { id: "openrouter/model-run", providerID: "openrouter" } },
    },
    {
      id: "msg_child_idle_text",
      sessionId: CHILD_IDLE_ID,
      type: "assistant",
      seq: 2,
      timeCreated: T0 + 1_300,
      data: { text: "done" },
    },
  ];

  parts.push(
    {
      messageId: "msg_child_idle_text",
      sessionId: CHILD_IDLE_ID,
      ordinal: 1,
      type: "text",
      timeCreated: T0 + 1_301,
      data: { type: "text", text: "Finished exploring." },
    },
    {
      messageId: "msg_child_run_status",
      sessionId: CHILD_RUN_ID,
      ordinal: 1,
      type: "tool",
      callId: "call-shell",
      timeCreated: T0 + 1_350,
      timeUpdated: T0 + 1_360,
      data: {
        type: "tool",
        id: "call-shell",
        name: "shell",
        state: { status: "running", input: { command: "echo running" } },
      },
    },
  );

  const dbPath = createOpencodeFixtureDb(baseDir, "opencode.db", { sessions: sessionRows, messages, parts });
  return { dbPath, baseDir, rootDir, spawnPartData };
}
