import {
  MAILBOX_KINDS,
  MAILBOX_STATUSES,
  MAILBOX_VERSION,
  type MailboxFilter,
  type MailboxKind,
  type MailboxSendInput,
  type MailboxStatus,
  type MailboxStore,
  isValidMessageId,
} from "../../../core-model/src/mailbox.ts";
import { isLocalLoopbackOrigin, normalizeLocalLoopbackOrigin, parseLimitParam } from "./automaton-routes.ts";

const MAX_REQUEST_BYTES = 256 * 1024;
const KINDS = new Set<string>(MAILBOX_KINDS);
const STATUSES = new Set<string>(MAILBOX_STATUSES);
const SEND_FIELDS = new Set([
  "id",
  "created_at",
  "from",
  "to",
  "kind",
  "topic",
  "reply_to",
  "body",
  "pointers",
  "ttl_sec",
]);
const PARTY_FIELDS = new Set(["harness", "actor", "session_id", "workspace"]);
const TARGET_FIELDS = new Set(["harness", "actor", "channel", "session_id"]);

function corsFor(req: Request): Record<string, string> {
  const origin = req.headers.get("origin");
  const canonicalOrigin = origin ? normalizeLocalLoopbackOrigin(origin) : null;
  if (!origin || canonicalOrigin) {
    return {
      "Access-Control-Allow-Origin": canonicalOrigin || "http://127.0.0.1:4129",
      "Access-Control-Allow-Methods": "GET, HEAD, POST, OPTIONS",
      "Access-Control-Allow-Headers": "content-type, authorization, if-none-match",
      "Vary": "Origin",
    };
  }
  return { "Vary": "Origin" };
}

function makeJson(cors: Record<string, string>) {
  return (data: unknown, status = 200) =>
    new Response(JSON.stringify(data, null, 2), {
      status,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Content-Type-Options": "nosniff",
        "Vary": "Origin",
        ...cors,
      },
    });
}

function clean(value: string | null): string | undefined {
  if (value === null) return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed : undefined;
}

function parseMailboxFilter(url: URL): MailboxFilter {
  const q = url.searchParams;
  const statusRaw = q.get("status");
  let status: MailboxStatus | undefined;
  if (statusRaw !== null && statusRaw.trim() !== "") {
    const normalized = statusRaw.trim().toLowerCase();
    if (!STATUSES.has(normalized)) {
      throw new Error(`Invalid status "${statusRaw}" (expected one of ${MAILBOX_STATUSES.join(", ")})`);
    }
    status = normalized as MailboxStatus;
  }
  const wildRaw = q.get("wildcards");
  const includeWild =
    wildRaw === null ? true : !["0", "false", "no", "off"].includes(wildRaw.trim().toLowerCase());
  return {
    harness: clean(q.get("harness")),
    actor: clean(q.get("actor")),
    channel: clean(q.get("channel")),
    session_id: clean(q.get("session_id")) ?? clean(q.get("sessionId")),
    status,
    include_wildcards: includeWild,
  };
}

function requireString(value: unknown, field: string, maxChars: number): string {
  if (typeof value !== "string") throw new Error(`${field} must be a string`);
  if (value.length > maxChars) throw new Error(`${field} exceeds ${maxChars} chars`);
  return value;
}

function parseStringMap(
  value: unknown,
  field: string,
  allowed: Set<string>,
  limits: Record<string, number>,
): Record<string, string> {
  if (value === undefined) return {};
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${field} must be an object`);
  }
  const out: Record<string, string> = {};
  for (const [key, raw] of Object.entries(value as Record<string, unknown>)) {
    if (!allowed.has(key)) throw new Error(`${field}.${key} is not a valid field`);
    if (raw === undefined || raw === null) continue;
    out[key] = requireString(raw, `${field}.${key}`, limits[key] ?? 512);
  }
  return out;
}

function parseSendBody(raw: string): MailboxSendInput {
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    throw new Error("Invalid JSON body");
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new Error("JSON body must be an object");
  }
  const record = body as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (!SEND_FIELDS.has(key)) throw new Error(`Unknown field '${key}'`);
  }
  const input: MailboxSendInput = {};
  if (record.id !== undefined) {
    const id = requireString(record.id, "id", 80);
    if (id.trim() !== "") {
      if (!isValidMessageId(id)) throw new Error(`Invalid mailbox message id '${id}'`);
      input.id = id;
    }
  }
  if (record.created_at !== undefined) {
    input.created_at = requireString(record.created_at, "created_at", 64);
  }
  if (record.from !== undefined) {
    const from = parseStringMap(record.from, "from", PARTY_FIELDS, {
      harness: 120,
      actor: 120,
      session_id: 256,
      workspace: 512,
    });
    input.from = from;
  }
  if (record.to !== undefined) {
    const to = parseStringMap(record.to, "to", TARGET_FIELDS, {
      harness: 120,
      actor: 120,
      channel: 256,
      session_id: 256,
    });
    input.to = to;
  }
  if (record.kind !== undefined) {
    const kind = requireString(record.kind, "kind", 32).trim().toLowerCase();
    if (!KINDS.has(kind)) throw new Error(`Invalid kind "${String(record.kind)}" (expected one of ${MAILBOX_KINDS.join(", ")})`);
    input.kind = kind as MailboxKind;
  }
  if (record.topic !== undefined) input.topic = requireString(record.topic, "topic", 4096);
  if (record.body !== undefined) input.body = requireString(record.body, "body", 65_536);
  if (record.reply_to !== undefined) input.reply_to = requireString(record.reply_to, "reply_to", 200);
  if (record.pointers !== undefined) {
    if (!Array.isArray(record.pointers)) throw new Error("pointers must be an array of strings");
    if (record.pointers.length > 32) throw new Error("pointers exceeds 32 entries");
    input.pointers = record.pointers.map((pointer, index) =>
      requireString(pointer, `pointers[${index}]`, 512),
    );
  }
  if (record.ttl_sec !== undefined) {
    if (typeof record.ttl_sec !== "number" || !Number.isInteger(record.ttl_sec)) {
      throw new Error("ttl_sec must be an integer");
    }
    if (record.ttl_sec < 0 || record.ttl_sec > 31_536_000) {
      throw new Error("ttl_sec must be between 0 and 31536000");
    }
    input.ttl_sec = record.ttl_sec;
  }
  return input;
}

function parseIdBody(raw: string): Record<string, unknown> {
  let body: unknown;
  try {
    body = JSON.parse(raw);
  } catch {
    throw new Error("Invalid JSON body");
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    throw new Error("JSON body must be an object");
  }
  return body as Record<string, unknown>;
}

function errorStatus(err: unknown): number {
  const message = err instanceof Error ? err.message : String(err);
  if (message.includes("not found in inbox")) return 404;
  return 400;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

async function readBody(req: Request): Promise<string> {
  const raw = await req.text();
  if (raw.length > MAX_REQUEST_BYTES) {
    const err = new Error("Request body too large") as Error & { status?: number };
    err.status = 413;
    throw err;
  }
  return raw;
}

export async function handleMailboxRoutes(
  req: Request,
  url: URL,
  ctx: { store: MailboxStore },
): Promise<Response | null> {
  const path = url.pathname;
  const method = req.method;
  if (path !== "/api/mailbox" && !path.startsWith("/api/mailbox/")) return null;

  const cors = corsFor(req);
  const json = makeJson(cors);
  const reqOrigin = req.headers.get("origin");

  if (method === "OPTIONS") {
    const headers: Record<string, string> = {
      ...cors,
      Vary: "Origin, Access-Control-Request-Method, Access-Control-Request-Headers",
    };
    if (reqOrigin && !isLocalLoopbackOrigin(reqOrigin)) {
      return new Response(null, { status: 403, headers });
    }
    return new Response(null, { status: 204, headers });
  }
  if (method === "POST" && reqOrigin && !isLocalLoopbackOrigin(reqOrigin)) {
    return json({ ok: false, error: "Forbidden cross-origin POST" }, 403);
  }

  if (method === "GET" || method === "HEAD") {
    if (path === "/api/mailbox") {
      return json({
        ok: true,
        version: MAILBOX_VERSION,
        root: ctx.store.rootDir(),
        endpoints: {
          inbox: "GET /api/mailbox/inbox",
          outbox: "GET /api/mailbox/outbox",
          archive: "GET /api/mailbox/archive",
          deadletter: "GET /api/mailbox/deadletter",
          send: "POST /api/mailbox/send",
          claim: "POST /api/mailbox/claim",
          ack: "POST /api/mailbox/ack",
          fail: "POST /api/mailbox/fail",
        },
      });
    }
    const listKinds: Record<string, (filter: MailboxFilter) => ReturnType<MailboxStore["listInbox"]>> = {
      "/api/mailbox/inbox": (filter) => ctx.store.listInbox(filter),
      "/api/mailbox/outbox": (filter) => ctx.store.listOutbox(filter),
      "/api/mailbox/archive": (filter) => ctx.store.listArchive(filter),
      "/api/mailbox/deadletter": (filter) => ctx.store.listDeadletter(filter),
    };
    const lister = listKinds[path];
    if (lister) {
      try {
        const filter = parseMailboxFilter(url);
        const limit = parseLimitParam(url.searchParams.get("limit"), 200, 500);
        const all = lister(filter);
        return json({
          ok: true,
          version: MAILBOX_VERSION,
          messages: all.slice(0, limit),
          total: all.length,
          unread: ctx.store.unreadCount(filter),
        });
      } catch (err) {
        return json({ ok: false, error: errorMessage(err) }, 400);
      }
    }
    return json({ ok: false, error: `Method Not Allowed: ${method} ${path}` }, 405);
  }

  if (method !== "POST") {
    return json({ ok: false, error: `Method Not Allowed: ${method} ${path}` }, 405);
  }

  let raw: string;
  try {
    raw = await readBody(req);
  } catch (err) {
    const status = (err as { status?: number }).status ?? 400;
    return json({ ok: false, error: errorMessage(err) }, status);
  }

  try {
    if (path === "/api/mailbox/send") {
      const input = parseSendBody(raw);
      const message = ctx.store.send(input);
      return json({ ok: true, version: MAILBOX_VERSION, message }, 200);
    }
    if (path === "/api/mailbox/claim" || path === "/api/mailbox/ack" || path === "/api/mailbox/fail") {
      const body = parseIdBody(raw);
      const id = requireString(body.id, "id", 80);
      if (!isValidMessageId(id)) return json({ ok: false, error: `Invalid mailbox message id '${id}'` }, 400);
      if (path === "/api/mailbox/claim") {
        return json({ ok: true, version: MAILBOX_VERSION, message: ctx.store.claim(id) }, 200);
      }
      if (path === "/api/mailbox/ack") {
        return json({ ok: true, version: MAILBOX_VERSION, message: ctx.store.ack(id) }, 200);
      }
      const reason = body.reason === undefined ? "" : requireString(body.reason, "reason", 1024);
      return json({ ok: true, version: MAILBOX_VERSION, message: ctx.store.fail(id, reason) }, 200);
    }
    return json({ ok: false, error: `Not Found: ${method} ${path}` }, 404);
  } catch (err) {
    return json({ ok: false, error: errorMessage(err) }, errorStatus(err));
  }
}
