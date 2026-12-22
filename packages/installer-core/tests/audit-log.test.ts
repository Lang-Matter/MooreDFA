import { afterEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { appendAuditEvent, readAuditLog } from "../src/audit-log.ts";
import { redactSecrets, sanitizeAuditValue } from "../src/redaction.ts";

const tempDirs: string[] = [];

function makeTempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "installer-audit-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

const FAKE_GITHUB_TOKEN = "ghp_" + "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8";
const FAKE_ANTHROPIC_KEY = "sk-ant-" + "api03-AbCdEfGhIjKlMnOpQrStUvWxYz0123456789";

describe("installer-core secret-free JSONL audit log", () => {
  test("redacts secret-shaped strings and sensitive keys before writing JSONL", () => {
    const dir = makeTempDir();
    const logPath = path.join(dir, "audit", "provision.jsonl");
    const record = appendAuditEvent(
      logPath,
      {
        action: "apply",
        actor: "installer",
        target: "codex",
        outcome: "ok",
        ts: "2026-12-21T00:00:00.000Z",
        details: {
          token: FAKE_GITHUB_TOKEN,
          apiKey: "plain-value-that-must-not-land",
          nested: {
            Authorization: "Bearer abcdefghijklmnopqrstuvwxyz012345",
            note: `found ${FAKE_ANTHROPIC_KEY} in output`,
          },
        },
      },
      { now: () => new Date("2026-12-21T00:00:00.000Z") },
    );
    appendAuditEvent(logPath, { action: "rollback", outcome: "ok", details: { count: 1 } });

    const raw = fs.readFileSync(logPath, "utf8");
    expect(raw).not.toContain(FAKE_GITHUB_TOKEN);
    expect(raw).not.toContain(FAKE_ANTHROPIC_KEY);
    expect(raw).not.toContain("plain-value-that-must-not-land");
    expect(raw).not.toContain("abcdefghijklmnopqrstuvwxyz012345");
    expect(record.details).toMatchObject({ token: "[REDACTED]", apiKey: "[REDACTED]" });

    const lines = raw.trim().split("\n");
    expect(lines.length).toBe(2);
    for (const line of lines) {
      expect(() => JSON.parse(line)).not.toThrow();
    }
    const events = readAuditLog(logPath);
    expect(events.map((event) => event.action)).toEqual(["apply", "rollback"]);
  });

  test("sanitizes nested values and redacts credential patterns", () => {
    const sanitized = sanitizeAuditValue({
      headers: { "x-api-key": "secret-value-1234567890" },
      text: `exports url=https://user:pass@example.com/repo?access_token=abcdef123456`,
    }) as { headers: Record<string, string>; text: string };
    expect(sanitized.headers["x-api-key"]).toBe("[REDACTED]");
    expect(sanitized.text).not.toContain("user:pass");
    expect(sanitized.text).not.toContain("abcdef123456");
    expect(redactSecrets("token is ghp_" + "A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8")).toContain("[REDACTED:GITHUB_TOKEN]");
  });
});
