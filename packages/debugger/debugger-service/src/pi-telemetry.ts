import fs from "node:fs";
import path from "node:path";
import { redactTelemetrySecrets } from "./secret-redaction.ts";

export const PI_TELEMETRY_MAX_LINE_BYTES = 8 * 1024;
export const PI_TELEMETRY_RING_SIZE = 500;
export const PI_TELEMETRY_MAX_FILE_BYTES = 10 * 1024 * 1024;

export interface PiTelemetryOptions {
  filePath?: string;
  consent?: boolean;
  maxLineBytes?: number;
  ringSize?: number;
  maxFileBytes?: number;
  now?: () => Date;
}

export interface PiTelemetryEntry {
  ts: string;
  type: string;
  line: string;
  bytes: number;
  truncated: boolean;
}

export interface PiTelemetrySnapshot {
  enabled: boolean;
  consent: boolean;
  entries: number;
  ringSize: number;
  maxLineBytes: number;
  maxFileBytes: number;
  filePath: string | null;
  fileBytes: number;
  rotations: number;
}

function envFlag(name: string): boolean {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return false;
  return !["0", "false", "no", "off"].includes(raw.trim().toLowerCase());
}

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  const num = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(num)));
}

function byteLength(value: string): number {
  return Buffer.byteLength(value, "utf8");
}

function truncateUtf8(value: string, maxBytes: number): string {
  if (maxBytes <= 0 || !value) return "";
  if (byteLength(value) <= maxBytes) return value;
  let used = 0;
  let out = "";
  for (const ch of value) {
    const size = byteLength(ch);
    if (used + size > maxBytes) break;
    out += ch;
    used += size;
  }
  return out;
}

function fitTelemetryLine(payload: Record<string, unknown>, redactedJson: string, maxLineBytes: number): string {
  if (byteLength(redactedJson) <= maxLineBytes) return redactedJson;
  const ts = typeof payload.ts === "string" ? payload.ts : "";
  const originalBytes = byteLength(redactedJson);
  let type = typeof payload.type === "string" && payload.type ? payload.type : "event";
  const build = (preview: string, typeValue: string) =>
    JSON.stringify({ ts, type: typeValue, truncated: true, originalBytes, preview });

  const emptyTypeLine = build("", type);
  if (byteLength(emptyTypeLine) > maxLineBytes) {
    const typeBudget = Math.max(0, maxLineBytes - byteLength(build("", "")));
    type = truncateUtf8(type, typeBudget) || "t";
  }

  let preview = truncateUtf8(redactedJson, maxLineBytes);
  let line = build(preview, type);

  while (byteLength(line) > maxLineBytes && preview.length > 0) {
    const total = byteLength(line);
    const excess = total - maxLineBytes;
    const ratio = excess / Math.max(1, total);
    const keep = Math.max(0, Math.floor(preview.length * (1 - ratio) * 0.98) - 1);
    preview = preview.slice(0, Math.min(preview.length - 1, keep));
    line = build(preview, type);
  }

  if (byteLength(line) > maxLineBytes) {
    const minimal = JSON.stringify({ ts, type: "truncated", truncated: true });
    line = byteLength(minimal) <= maxLineBytes ? minimal : truncateUtf8(minimal, maxLineBytes);
  }
  return line;
}

export class PiTelemetryEmitter {
  private consent: boolean;
  private readonly maxLineBytes: number;
  private readonly ringSize: number;
  private readonly maxFileBytes: number;
  private readonly filePath: string | null;
  private readonly now: () => Date;
  private ring: PiTelemetryEntry[] = [];
  private readonly listeners = new Set<(entry: PiTelemetryEntry) => void>();
  private fileBytes = 0;
  private rotations = 0;

  constructor(options: PiTelemetryOptions = {}) {
    this.consent = options.consent ?? envFlag("MOORE_TELEMETRY_CONSENT");
    this.maxLineBytes = clampInt(options.maxLineBytes, PI_TELEMETRY_MAX_LINE_BYTES, 64, 1024 * 1024);
    this.ringSize = clampInt(options.ringSize, PI_TELEMETRY_RING_SIZE, 1, 100_000);
    this.maxFileBytes = clampInt(options.maxFileBytes, PI_TELEMETRY_MAX_FILE_BYTES, 256, 1024 * 1024 * 1024);
    this.filePath = options.filePath ? path.resolve(options.filePath) : null;
    this.now = options.now ?? (() => new Date());
    if (this.consent && this.filePath) {
      try {
        this.fileBytes = fs.existsSync(this.filePath) ? fs.statSync(this.filePath).size : 0;
      } catch {
        this.fileBytes = 0;
      }
    }
  }

  isEnabled(): boolean {
    return this.consent;
  }

  setConsent(enabled: boolean): void {
    this.consent = Boolean(enabled);
  }

  record(event: Record<string, unknown> | string): PiTelemetryEntry | null {
    if (!this.consent) return null;
    const ts = this.now().toISOString();
    const payload: Record<string, unknown> =
      typeof event === "string"
        ? { ts, type: "message", message: event }
        : { ts, ...(event && typeof event === "object" ? event : {}) };
    if (typeof payload.ts !== "string" || !payload.ts) payload.ts = ts;
    const type = typeof payload.type === "string" && payload.type ? payload.type : "event";
    const redactedJson = redactTelemetrySecrets(JSON.stringify(payload));
    const line = fitTelemetryLine(payload, redactedJson, this.maxLineBytes);
    const truncated = byteLength(redactedJson) > this.maxLineBytes;
    const entry: PiTelemetryEntry = {
      ts: String(payload.ts),
      type,
      line,
      bytes: byteLength(line),
      truncated,
    };

    this.ring.push(entry);
    while (this.ring.length > this.ringSize) this.ring.shift();
    if (this.filePath) this.appendAndRotate(line);
    for (const listener of this.listeners) {
      try {
        listener(entry);
      } catch {}
    }
    return entry;
  }

  private appendAndRotate(line: string): void {
    const filePath = this.filePath;
    if (!filePath) return;
    try {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
      const lineBytes = byteLength(line) + 1;
      if (this.fileBytes > 0 && this.fileBytes + lineBytes > this.maxFileBytes) {
        const backupPath = `${filePath}.1`;
        try {
          fs.rmSync(backupPath, { force: true });
        } catch {}
        try {
          fs.renameSync(filePath, backupPath);
          this.rotations += 1;
        } catch {}
        this.fileBytes = 0;
      }
      fs.appendFileSync(filePath, `${line}\n`, "utf8");
      this.fileBytes += lineBytes;
    } catch {}
  }

  getEntries(): PiTelemetryEntry[] {
    return this.ring.slice();
  }

  getJsonl(): string {
    if (this.ring.length === 0) return "";
    return `${this.ring.map((entry) => entry.line).join("\n")}\n`;
  }

  subscribe(listener: (entry: PiTelemetryEntry) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  snapshot(): PiTelemetrySnapshot {
    return {
      enabled: this.consent,
      consent: this.consent,
      entries: this.ring.length,
      ringSize: this.ringSize,
      maxLineBytes: this.maxLineBytes,
      maxFileBytes: this.maxFileBytes,
      filePath: this.filePath,
      fileBytes: this.fileBytes,
      rotations: this.rotations,
    };
  }

  clear(): void {
    this.ring = [];
  }

  close(): void {
    this.listeners.clear();
  }
}

export function handlePiTelemetryRequest(
  req: Request,
  url: URL,
  emitter: PiTelemetryEmitter | undefined,
  options: {
    isLoopbackOrigin: (req: Request) => boolean;
    corsHeaders: (req: Request) => Record<string, string>;
    extraHeaders?: Record<string, string>;
  },
): Response | null {
  const pathname = url.pathname;
  if (pathname !== "/api/telemetry/jsonl" && pathname !== "/api/telemetry/stream") return null;
  if (req.method !== "GET" && req.method !== "HEAD") return null;

  const cors = options.corsHeaders(req);
  const baseHeaders: Record<string, string> = {
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    Vary: "Origin",
    ...cors,
    ...(options.extraHeaders ?? {}),
  };

  if (!options.isLoopbackOrigin(req)) {
    return new Response(JSON.stringify({ ok: false, error: "Loopback origin required" }), {
      status: 403,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        ...baseHeaders,
      },
    });
  }

  if (pathname === "/api/telemetry/jsonl") {
    const body = emitter ? emitter.getJsonl() : "";
    return new Response(req.method === "HEAD" ? null : body, {
      status: 200,
      headers: {
        "Content-Type": "application/x-ndjson; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Telemetry-Consent": emitter?.isEnabled() ? "true" : "false",
        ...baseHeaders,
      },
    });
  }

  const headers: Record<string, string> = {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache, no-store",
    Connection: "keep-alive",
    "X-Telemetry-Consent": emitter?.isEnabled() ? "true" : "false",
    ...baseHeaders,
  };
  if (!emitter) {
    return new Response("", { status: 200, headers });
  }

  let unsubscribe: (() => void) | null = null;
  let closed = false;
  const cleanup = () => {
    if (closed) return;
    closed = true;
    try {
      unsubscribe?.();
    } catch {}
  };
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      const encoder = new TextEncoder();
      const send = (entry: PiTelemetryEntry) => {
        if (closed) return;
        try {
          controller.enqueue(encoder.encode(`event: telemetry\ndata: ${entry.line}\n\n`));
        } catch {
          cleanup();
        }
      };
      unsubscribe = emitter.subscribe(send);
      for (const entry of emitter.getEntries()) send(entry);
      if (req.signal) {
        if (req.signal.aborted) {
          cleanup();
          try {
            controller.close();
          } catch {}
          return;
        }
        req.signal.addEventListener(
          "abort",
          () => {
            cleanup();
            try {
              controller.close();
            } catch {}
          },
          { once: true },
        );
      }
    },
    cancel() {
      cleanup();
    },
  });

  return new Response(stream, { status: 200, headers });
}
