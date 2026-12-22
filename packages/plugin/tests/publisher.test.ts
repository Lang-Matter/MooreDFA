// windows-hide-guard: exempt-test-fixture
import { afterEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { loadConfig } from "../opencode/lib/config.ts";
import { ScreenshotPublisher } from "../opencode/lib/publisher.ts";
import type { ScreenshotRecord } from "../opencode/lib/store.ts";

const ONE_PIXEL_PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=",
  "base64",
);

function git(args: string[], cwd: string) {
  const res = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (res.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${res.stderr || res.stdout}`);
  return (res.stdout || "").trim();
}

function seedRepo(repoDir: string, remoteUrl?: string) {
  fs.mkdirSync(repoDir, { recursive: true });
  git(["init", "-b", "main"], repoDir);
  git(["config", "user.name", "seed"], repoDir);
  git(["config", "user.email", "seed@example.com"], repoDir);
  fs.writeFileSync(path.join(repoDir, "README.md"), "# screenshots\n", "utf8");
  git(["add", "."], repoDir);
  git(["commit", "-m", "seed"], repoDir);
  if (remoteUrl) git(["remote", "add", "origin", remoteUrl], repoDir);
}

const cleanup: Array<() => void> = [];
afterEach(() => {
  while (cleanup.length) {
    try {
      cleanup.pop()!();
    } catch {}
  }
});

function record(localFile: string): ScreenshotRecord {
  return {
    id: "shot-test",
    sequence: 1,
    eventId: "evt-test",
    capturedAt: "2026-12-20T16:30:00.000Z",
    eventType: "prompt",
    tool: null,
    reason: "prompt",
    file: null,
    localFile,
    sha256: "a".repeat(64),
    bytes: 68,
    targetUrl: "http://127.0.0.1:4129/",
    method: "test",
    extraFiles: [path.join(path.dirname(localFile), "001-prompt-desktop.png")],
    moore: { ok: true, automatonId: "aut-1", automatonName: "harness-session:opencode-tui:ses_pub", state: "ACTIVE", stepCount: 1 },
  };
}

describe("ScreenshotPublisher", () => {
  test("local publish mode commits without pushing and stores basename-only extraFiles + repo object", async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "moore-publisher-"));
    cleanup.push(() => fs.rmSync(dataDir, { recursive: true, force: true }));
    seedRepo(path.join(dataDir, "screenshots-repo"));
    const config = loadConfig({
      MOORE_DATA_DIR: dataDir,
      MOORE_PUBLISH: "local",
      MOORE_SCREENSHOT_REPO: "test/repo",
      MOORE_SCREENSHOT_BRANCH: "main",
    } as any);
    const publisher = new ScreenshotPublisher(config);
    const localFile = path.join(dataDir, "shots", "001-prompt-20261220-163000000.png");
    fs.mkdirSync(path.dirname(localFile), { recursive: true });
    fs.writeFileSync(localFile, ONE_PIXEL_PNG);
    const res = await publisher.publish({ sessionID: "ses_pub", record: record(localFile), localFile });
    expect(res.pushed).toBe(false);
    expect(res.error).toBeNull();
    expect(res.commit).toMatch(/^[0-9a-f]{40}$/);
    const meta = JSON.parse(
      fs.readFileSync(path.join(dataDir, "screenshots-repo", "sessions", "ses_pub", "metadata.json"), "utf8"),
    );
    expect(meta.screenshots[0].extraFiles).toEqual(["001-prompt-desktop.png"]);
    expect(meta.screenshots[0].repo).toEqual({ name: "test/repo", branch: "main" });
    expect(meta.screenshots[0].file).toBe("sessions/ses_pub/001-prompt-20261220-163000000.png");
  }, 30000);

  test("push rejection rebases onto remote and still pushes without a happy-path fetch/pull", async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "moore-publisher-rebase-"));
    cleanup.push(() => fs.rmSync(dataDir, { recursive: true, force: true }));
    const remoteDir = path.join(dataDir, "remote.git");
    fs.mkdirSync(remoteDir, { recursive: true });
    git(["init", "--bare", "-b", "main"], remoteDir);
    // Seed remote via a first clone, then clone a second working copy for the publisher.
    const seed = path.join(dataDir, "seed");
    seedRepo(seed, remoteDir);
    git(["push", "-u", "origin", "main"], seed);
    const repoDir = path.join(dataDir, "screenshots-repo");
    git(["clone", "--branch", "main", remoteDir, repoDir], dataDir);
    // Another writer advances remote, making the publisher's push non-fast-forward.
    const other = path.join(dataDir, "other");
    git(["clone", "--branch", "main", remoteDir, other], dataDir);
    git(["config", "user.name", "other"], other);
    git(["config", "user.email", "other@example.com"], other);
    fs.mkdirSync(path.join(other, "sessions"), { recursive: true });
    fs.writeFileSync(path.join(other, "sessions", "other.txt"), "remote advance\n", "utf8");
    git(["add", "."], other);
    git(["commit", "-m", "remote advance"], other);
    git(["push", "origin", "main"], other);

    const config = loadConfig({
      MOORE_DATA_DIR: dataDir,
      MOORE_PUBLISH: "push",
      MOORE_SCREENSHOT_REPO: "test/repo",
      MOORE_SCREENSHOT_BRANCH: "main",
    } as any);
    const publisher = new ScreenshotPublisher(config);
    const localFile = path.join(dataDir, "shots", "001-prompt-20261220-163000000.png");
    fs.mkdirSync(path.dirname(localFile), { recursive: true });
    fs.writeFileSync(localFile, ONE_PIXEL_PNG);
    const res = await publisher.publish({ sessionID: "ses_rebase", record: record(localFile), localFile });
    expect(res.pushed).toBe(true);
    expect(res.error).toBeNull();
    expect(git(["rev-parse", "refs/heads/main"], remoteDir)).toBe(git(["rev-parse", "HEAD"], repoDir));
  }, 60000);

  test("push failure is reported without throwing while the local commit is preserved", async () => {
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "moore-publisher-fail-"));
    cleanup.push(() => fs.rmSync(dataDir, { recursive: true, force: true }));
    const repoDir = path.join(dataDir, "screenshots-repo");
    seedRepo(repoDir, path.join(dataDir, "missing-remote.git"));
    const config = loadConfig({
      MOORE_DATA_DIR: dataDir,
      MOORE_PUBLISH: "push",
      MOORE_SCREENSHOT_REPO: "test/repo",
      MOORE_SCREENSHOT_BRANCH: "main",
    } as any);
    const publisher = new ScreenshotPublisher(config);
    const localFile = path.join(dataDir, "shots", "001-prompt-20261220-163000000.png");
    fs.mkdirSync(path.dirname(localFile), { recursive: true });
    fs.writeFileSync(localFile, ONE_PIXEL_PNG);
    const res = await publisher.publish({ sessionID: "ses_pubfail", record: record(localFile), localFile });
    expect(res.pushed).toBe(false);
    expect(res.error).toBeTruthy();
    expect(res.commit).toMatch(/^[0-9a-f]{40}$/);
  }, 30000);
});
