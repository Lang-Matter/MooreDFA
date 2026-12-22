import { timingSafeEqual } from "node:crypto";

export const SESSION_PATTERN_SOURCE = "^[A-Za-z0-9_.-]{1,64}$";
const SESSION_RE = new RegExp(SESSION_PATTERN_SOURCE);
const LOOPBACK_ORIGIN_RE = /^(https?):\/\/(127\.0\.0\.1|localhost|\[::1\])(?::([1-9]\d{0,4}))?$/i;
const TOKEN_HEADER = "x-moore-token";
export const TOKEN_PLACEHOLDER = "__MOORE_TOKEN_VALUE__";
const TMUX_ATTACH_SCRIPT = 'exec tmux attach-session -t "$MOORE_TMUX_SESSION"';

export const RESIZE_MIN_COLS = 20;
export const RESIZE_MAX_COLS = 400;
export const RESIZE_MIN_ROWS = 4;
export const RESIZE_MAX_ROWS = 200;
export const RESIZE_DEBOUNCE_MS = 120;

export function isValidSession(value: string): boolean {
  return typeof value === "string" && SESSION_RE.test(value);
}

export function normalizeLoopbackOrigin(raw: string | null | undefined): string | null {
  if (typeof raw !== "string" || !raw) return null;
  const match = LOOPBACK_ORIGIN_RE.exec(raw);
  if (!match) return null;
  if (match[3] !== undefined) {
    const portNum = Number(match[3]);
    if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) return null;
  }
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    if (parsed.username || parsed.password) return null;
    if (parsed.pathname !== "/" || parsed.search || parsed.hash) return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

export function isAllowedOrigin(raw: string | null | undefined): boolean {
  if (raw === null || raw === undefined) return true;
  if (raw === "") return false;
  return normalizeLoopbackOrigin(raw) !== null;
}

export function tokenMatches(provided: string | null | undefined, expected: string): boolean {
  if (typeof provided !== "string" || provided.length === 0 || provided.length !== expected.length) return false;
  const a = Buffer.from(provided, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export function requestToken(req: Request, url: URL): string | null {
  const header = req.headers.get(TOKEN_HEADER);
  if (header) return header;
  const query = url.searchParams.get("token");
  return query || null;
}

export interface ResizeDims {
  cols: number;
  rows: number;
}

function parseDimension(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

export function clampResize(cols: unknown, rows: unknown): ResizeDims | null {
  const parsedCols = parseDimension(cols);
  const parsedRows = parseDimension(rows);
  if (parsedCols === null || parsedRows === null) return null;
  return {
    cols: Math.min(RESIZE_MAX_COLS, Math.max(RESIZE_MIN_COLS, Math.trunc(parsedCols))),
    rows: Math.min(RESIZE_MAX_ROWS, Math.max(RESIZE_MIN_ROWS, Math.trunc(parsedRows))),
  };
}

export interface DebouncedResize {
  schedule(dims: ResizeDims): void;
  cancel(): void;
}

export function createDebouncedResize(apply: (dims: ResizeDims) => void, delayMs = RESIZE_DEBOUNCE_MS): DebouncedResize {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let pending: ResizeDims | null = null;
  return {
    schedule(dims) {
      pending = dims;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        timer = null;
        const next = pending;
        pending = null;
        if (next) apply(next);
      }, delayMs);
    },
    cancel() {
      if (timer) clearTimeout(timer);
      timer = null;
      pending = null;
    },
  };
}

export function buildTmuxAttachCommand(distro: string, session: string): string[] {
  if (!isValidSession(session)) throw new Error("invalid tmux session");
  return [
    "wsl.exe",
    "-d",
    distro,
    "--",
    "env",
    `MOORE_TMUX_SESSION=${session}`,
    "script",
    "-q",
    "-c",
    TMUX_ATTACH_SCRIPT,
    "/dev/null",
  ];
}
