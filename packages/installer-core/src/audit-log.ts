/**
 * Secret-free JSONL audit log for provisioning actions.
 *
 * Every event is timestamped, recursively redacted (sensitive keys replaced, secret-shaped strings
 * scrubbed), and appended as one JSON object per line.
 */
import fs from "node:fs";
import path from "node:path";
import { redactSecrets, sanitizeAuditValue } from "./redaction.ts";

export interface AuditEventInput {
  readonly action: string;
  readonly actor?: string;
  readonly target?: string;
  readonly outcome?: string;
  readonly details?: Record<string, unknown>;
  readonly ts?: string;
  readonly [key: string]: unknown;
}

export interface AuditEventRecord extends AuditEventInput {
  readonly ts: string;
  readonly action: string;
}

export function createAuditEvent(event: AuditEventInput, now: () => Date = () => new Date()): AuditEventRecord {
  if (typeof event.action !== "string" || event.action.trim() === "") {
    throw new Error("Audit event action must be a non-empty string");
  }
  const sanitized = sanitizeAuditValue({ ...event, ts: event.ts ?? now().toISOString() }) as AuditEventRecord;
  sanitized.action = redactSecrets(sanitized.action);
  if (typeof sanitized.target === "string") sanitized.target = redactSecrets(sanitized.target);
  if (typeof sanitized.actor === "string") sanitized.actor = redactSecrets(sanitized.actor);
  return sanitized;
}

export function appendAuditEvent(
  logPath: string,
  event: AuditEventInput,
  options: { readonly now?: () => Date } = {},
): AuditEventRecord {
  const resolved = path.resolve(logPath);
  const record = createAuditEvent(event, options.now);
  fs.mkdirSync(path.dirname(resolved), { recursive: true });
  fs.appendFileSync(resolved, `${JSON.stringify(record)}\n`, "utf8");
  return record;
}

export function readAuditLog(logPath: string): AuditEventRecord[] {
  const resolved = path.resolve(logPath);
  if (!fs.existsSync(resolved)) return [];
  const raw = fs.readFileSync(resolved, "utf8");
  const events: AuditEventRecord[] = [];
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    events.push(JSON.parse(trimmed) as AuditEventRecord);
  }
  return events;
}
