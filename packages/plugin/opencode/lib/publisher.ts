import fs from "node:fs";
import path from "node:path";
import type { BridgeConfig } from "./config.ts";
import { ensureDir, type ScreenshotRecord } from "./store.ts";

export interface PublishInput {
  sessionID: string;
  record: ScreenshotRecord;
  localFile: string;
}

export interface PublishResult {
  repo: string;
  branch: string;
  relativeFile: string;
  commit: string | null;
  pushed: boolean;
  error?: string | null;
}

export interface PublisherLike {
  publish(input: PublishInput): Promise<PublishResult>;
}

interface RepoMetadata {
  schemaVersion: 1;
  sessionID: string;
  updatedAt: string;
  screenshots: ScreenshotRecord[];
}

interface GitResult {
  status: number;
  stdout: string;
  stderr: string;
  error: string | null;
}

function killProcessTree(pid: number): void {
  try {
    if (process.platform === "win32") {
      Bun.spawn({
        cmd: ["taskkill", "/PID", String(pid), "/T", "/F"],
        stdin: "ignore",
        stdout: "ignore",
        stderr: "ignore",
        windowsHide: true,
      });
    } else {
      try {
        process.kill(-pid, "SIGKILL");
      } catch {
        process.kill(pid, "SIGKILL");
      }
    }
  } catch {}
}

/** Async git runner with a hard timeout: never blocks the Bun event loop and cannot hang on child pipes. */
async function runGit(args: string[], cwd: string, timeoutMs: number): Promise<GitResult> {
  try {
    const proc = Bun.spawn({
      cmd: ["git", ...args],
      cwd,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
      windowsHide: true,
      env: { ...(process.env as Record<string, string>), GIT_TERMINAL_PROMPT: "0" },
    });
    let timer: ReturnType<typeof setTimeout> | null = null;
    const timeoutPromise = new Promise<GitResult>((resolve) => {
      timer = setTimeout(() => {
        killProcessTree(proc.pid);
        resolve({
          status: -1,
          stdout: "",
          stderr: "",
          error: `git ${args[0] ?? ""} timed out after ${timeoutMs}ms`,
        });
      }, timeoutMs);
    });
    const runPromise = (async (): Promise<GitResult> => {
      const [stdout, stderr, status] = await Promise.all([
        new Response(proc.stdout as ReadableStream<Uint8Array>).text(),
        new Response(proc.stderr as ReadableStream<Uint8Array>).text(),
        proc.exited,
      ]);
      return { status: status ?? -1, stdout: stdout.trim(), stderr: stderr.trim(), error: null };
    })();
    try {
      return await Promise.race([runPromise, timeoutPromise]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  } catch (err) {
    return {
      status: -1,
      stdout: "",
      stderr: "",
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

function escapeCell(value: unknown): string {
  return String(value ?? "").replace(/\|/g, "\\|").replace(/\r?\n/g, " ");
}

export class ScreenshotPublisher implements PublisherLike {
  private readonly config: BridgeConfig;
  private queue: Array<{ input: PublishInput; resolve: (result: PublishResult) => void }> = [];
  private draining = false;
  private drainTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(config: BridgeConfig) {
    this.config = config;
  }

  get repoDir(): string {
    return path.join(this.config.dataDir, "screenshots-repo");
  }

  /**
   * Batch queue: captures arriving within a short debounce window are written together and
   * published with ONE git commit + push, instead of one network push per event.
   */
  publish(input: PublishInput): Promise<PublishResult> {
    return new Promise((resolve) => {
      this.queue.push({ input, resolve });
      if (!this.draining && !this.drainTimer) {
        this.drainTimer = setTimeout(() => {
          this.drainTimer = null;
          void this.drain();
        }, 150);
      }
    });
  }

  private async drain(): Promise<void> {
    if (this.draining) return;
    this.draining = true;
    try {
      while (this.queue.length) {
        const batch = this.queue.splice(0, this.queue.length);
        let results: PublishResult[];
        try {
          results = await this.publishBatch(batch.map((b) => b.input));
        } catch (err) {
          const message = err instanceof Error ? err.message : String(err);
          results = batch.map(() => ({
            repo: this.config.screenshotRepo,
            branch: this.config.screenshotBranch,
            relativeFile: "",
            commit: null,
            pushed: false,
            error: message,
          }));
        }
        batch.forEach((b, i) => b.resolve(results[i]));
      }
    } finally {
      this.draining = false;
    }
    if (this.queue.length && !this.drainTimer) {
      this.drainTimer = setTimeout(() => {
        this.drainTimer = null;
        void this.drain();
      }, 150);
    }
  }

  private async ensureRepo(): Promise<void> {
    const repoDir = this.repoDir;
    if (fs.existsSync(path.join(repoDir, ".git"))) return;
    ensureDir(path.dirname(repoDir));
    const res = await runGit(
      ["clone", `https://github.com/${this.config.screenshotRepo}.git`, repoDir],
      path.dirname(repoDir),
      Math.max(this.config.commandTimeoutMs, 30000),
    );
    if (res.status !== 0 || !fs.existsSync(path.join(repoDir, ".git"))) {
      throw new Error(`screenshot repo clone failed: ${(res.stderr || res.stdout || res.error || "").slice(0, 300)}`);
    }
    await this.ensureGitIdentity(repoDir);
  }

  private async abortStaleRebase(repoDir: string): Promise<void> {
    try {
      const gitDir = path.join(repoDir, ".git");
      if (fs.existsSync(path.join(gitDir, "rebase-merge")) || fs.existsSync(path.join(gitDir, "rebase-apply"))) {
        await runGit(["rebase", "--abort"], repoDir, this.config.commandTimeoutMs);
      }
    } catch {}
  }

  private async ensureGitIdentity(repoDir: string): Promise<void> {
    const name = await runGit(["config", "user.name"], repoDir, this.config.commandTimeoutMs);
    if (!name.stdout) {
      await runGit(["config", "user.name", "Moore Automata"], repoDir, this.config.commandTimeoutMs);
    }
    const email = await runGit(["config", "user.email"], repoDir, this.config.commandTimeoutMs);
    if (!email.stdout) {
      await runGit(["config", "user.email", "noreply@agentic-resources.dev"], repoDir, this.config.commandTimeoutMs);
    }
  }

  private async ensureBranch(repoDir: string): Promise<string | null> {
    const branch = this.config.screenshotBranch;
    await this.ensureGitIdentity(repoDir);
    await this.abortStaleRebase(repoDir);
    // Happy path stays local: no per-publish fetch/pull. A rejected push triggers the
    // rebase-and-retry below, which reconciles remote changes without slowing every capture.
    const current = (await runGit(["rev-parse", "--abbrev-ref", "HEAD"], repoDir, this.config.commandTimeoutMs)).stdout;
    if (current !== branch) {
      const checkout = await runGit(["checkout", branch], repoDir, this.config.commandTimeoutMs);
      if (checkout.status !== 0) {
        const create = await runGit(["checkout", "-b", branch], repoDir, this.config.commandTimeoutMs);
        if (create.status !== 0) return `checkout failed: ${create.stderr || checkout.stderr}`;
      }
    }
    return null;
  }

  private updateSessionIndex(repoDir: string, sessionID: string, metadata: RepoMetadata): void {
    const lines: string[] = [];
    lines.push(`# Session \`${sessionID}\``);
    lines.push("");
    lines.push(`- Updated: ${metadata.updatedAt}`);
    lines.push(`- Screenshots: ${metadata.screenshots.length}`);
    lines.push("");
    lines.push("| # | Captured (UTC) | Event | Tool | Moore state | Step | File |");
    lines.push("| --- | --- | --- | --- | --- | --- | --- |");
    for (const shot of metadata.screenshots) {
      const base = shot.file ? path.basename(shot.file) : "";
      lines.push(
        `| ${shot.sequence} | ${escapeCell(shot.capturedAt)} | ${escapeCell(shot.eventType)} | ${escapeCell(
          shot.tool || "-",
        )} | ${escapeCell(shot.moore?.state || "-")} | ${escapeCell(shot.moore?.stepCount ?? "-")} | ${
          base ? `[${base}](${base})` : "-"
        } |`,
      );
    }
    lines.push("");
    for (const shot of metadata.screenshots) {
      const base = shot.file ? path.basename(shot.file) : "";
      lines.push(`## ${shot.sequence}. ${shot.eventType}${shot.tool ? ` — ${shot.tool}` : ""}`);
      lines.push("");
      lines.push(`- Captured: ${shot.capturedAt}`);
      lines.push(`- Event ID: ${shot.eventId}`);
      lines.push(
        `- Moore automaton: \`${shot.moore?.automatonId || "-"}\` (${shot.moore?.automatonName || "-"}) state \`${
          shot.moore?.state || "-"
        }\`, step ${shot.moore?.stepCount ?? "-"}, event \`${shot.moore?.event || "-"}\`, ok=${shot.moore?.ok}`,
      );
      lines.push(`- Screenshot: ${shot.method} ${shot.targetUrl}`);
      if (base) {
        lines.push("");
        lines.push(`![capture ${shot.sequence} — ${shot.eventType}](<${base}>)`);
      }
      lines.push("");
    }
    const sessionDir = path.join(repoDir, "sessions", sessionID);
    ensureDir(sessionDir);
    fs.writeFileSync(path.join(sessionDir, "index.md"), lines.join("\n") + "\n", "utf8");
  }

  private updateSessionsIndex(repoDir: string): void {
    const root = path.join(repoDir, "sessions");
    ensureDir(root);
    const rows: Array<{ sessionID: string; count: number; latest: string }> = [];
    for (const name of fs.readdirSync(root)) {
      const dir = path.join(root, name);
      try {
        if (!fs.statSync(dir).isDirectory()) continue;
        const metaPath = path.join(dir, "metadata.json");
        if (!fs.existsSync(metaPath)) continue;
        const meta = JSON.parse(fs.readFileSync(metaPath, "utf8")) as RepoMetadata;
        rows.push({ sessionID: name, count: meta.screenshots?.length ?? 0, latest: meta.updatedAt || "-" });
      } catch {}
    }
    rows.sort((a, b) => String(b.latest).localeCompare(String(a.latest)));
    const lines = [
      "# Sessions",
      "",
      "This index is regenerated by the OpenCode Moore sidecar as captures arrive.",
      "",
      "| Session | Screenshots | Latest |",
      "| --- | --- | --- |",
      ...rows.map((r) => `| [${r.sessionID}](${r.sessionID}/index.md) | ${r.count} | ${escapeCell(r.latest)} |`),
      "",
    ];
    fs.writeFileSync(path.join(root, "index.md"), lines.join("\n"), "utf8");
  }

  private async publishBatch(inputs: PublishInput[]): Promise<PublishResult[]> {
    const repoDir = this.repoDir;
    const base = (error: string | null): PublishResult => ({
      repo: this.config.screenshotRepo,
      branch: this.config.screenshotBranch,
      relativeFile: "",
      commit: null,
      pushed: false,
      error,
    });
    try {
      await this.ensureRepo();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return inputs.map(() => base(message));
    }
    const branchError = await this.ensureBranch(repoDir);
    if (branchError) return inputs.map(() => base(branchError));

    const prepared: Array<{ relativeFile: string; sessionID: string; record: ScreenshotRecord }> = [];
    const touched = new Set<string>();
    for (const input of inputs) {
      const { sessionID, record, localFile } = input;
      const baseName = path.basename(localFile);
      const relativeFile = `sessions/${sessionID}/${baseName}`;
      const targetFile = path.join(repoDir, "sessions", sessionID, baseName);
      ensureDir(path.dirname(targetFile));
      fs.copyFileSync(localFile, targetFile);
      for (const extra of record.extraFiles || []) {
        try {
          if (fs.existsSync(extra)) {
            fs.copyFileSync(extra, path.join(repoDir, "sessions", sessionID, path.basename(extra)));
          }
        } catch {}
      }
      const metaPath = path.join(repoDir, "sessions", sessionID, "metadata.json");
      let metadata: RepoMetadata = { schemaVersion: 1, sessionID, updatedAt: record.capturedAt, screenshots: [] };
      try {
        if (fs.existsSync(metaPath)) {
          const parsed = JSON.parse(fs.readFileSync(metaPath, "utf8")) as RepoMetadata;
          if (parsed && Array.isArray(parsed.screenshots)) metadata = parsed;
        }
      } catch {}
      const repoRecord: ScreenshotRecord = {
        ...record,
        file: relativeFile,
        extraFiles: (record.extraFiles || []).map((f) => path.basename(f)),
        repo: { name: this.config.screenshotRepo, branch: this.config.screenshotBranch },
      };
      delete repoRecord.localFile;
      metadata.schemaVersion = 1;
      metadata.sessionID = sessionID;
      metadata.updatedAt = record.capturedAt;
      metadata.screenshots = [...metadata.screenshots.filter((s) => s.eventId !== record.eventId), repoRecord];
      metadata.screenshots.sort((a, b) => a.sequence - b.sequence);
      fs.writeFileSync(metaPath, JSON.stringify(metadata, null, 2) + "\n", "utf8");
      this.updateSessionIndex(repoDir, sessionID, metadata);
      touched.add(sessionID);
      prepared.push({ relativeFile, sessionID, record });
    }
    this.updateSessionsIndex(repoDir);

    const addPaths = [...[...touched].map((sid) => `sessions/${sid}`), "sessions/index.md"];
    const add = await runGit(["add", ...addPaths], repoDir, this.config.commandTimeoutMs);
    if (add.status !== 0) {
      const err = `git add failed: ${add.error || add.stderr || add.stdout}`;
      return prepared.map((p) => ({ ...base(err), relativeFile: p.relativeFile }));
    }
    const first = prepared[0];
    const msg = prepared.length === 1
      ? `capture(${first.sessionID}): ${first.record.eventType} seq ${first.record.sequence} -> ${first.record.moore?.state || "capture"}`
      : `capture(batch ${prepared.length}): ${[...new Set(prepared.map((p) => p.sessionID))].slice(0, 4).join(", ")}`;
    const commit = await runGit(["commit", "-m", msg], repoDir, this.config.commandTimeoutMs);
    let commitSha: string | null = null;
    if (commit.status === 0) {
      commitSha = (await runGit(["rev-parse", "HEAD"], repoDir, this.config.commandTimeoutMs)).stdout || null;
    } else if (!/nothing to commit|no changes added/i.test(commit.stdout + " " + commit.stderr)) {
      const err = `git commit failed: ${commit.error || commit.stderr || commit.stdout}`;
      return prepared.map((p) => ({ ...base(err), relativeFile: p.relativeFile }));
    } else {
      commitSha = (await runGit(["rev-parse", "HEAD"], repoDir, this.config.commandTimeoutMs)).stdout || null;
    }

    let pushed = false;
    let pushError: string | null = null;
    if (this.config.publishMode === "push") {
      let push = await runGit(["push", "origin", this.config.screenshotBranch], repoDir, Math.max(this.config.commandTimeoutMs, 30000));
      if (push.status !== 0) {
        const rebase = await runGit(
          ["pull", "--rebase", "--autostash", "origin", this.config.screenshotBranch],
          repoDir,
          Math.max(this.config.commandTimeoutMs, 30000),
        );
        if (rebase.status !== 0) await this.abortStaleRebase(repoDir);
        push = await runGit(["push", "origin", this.config.screenshotBranch], repoDir, Math.max(this.config.commandTimeoutMs, 30000));
      }
      pushed = push.status === 0;
      if (!pushed) pushError = push.error || push.stderr || push.stdout || "git push failed";
    }

    return prepared.map((p) => ({
      repo: this.config.screenshotRepo,
      branch: this.config.screenshotBranch,
      relativeFile: p.relativeFile,
      commit: commitSha,
      pushed,
      error: pushError,
    }));
  }
}