export interface ConnectBanner {
  tone: "info" | "danger";
  text: string;
}

const OFFLINE_PREVIEW_PATTERNS = [
  /panel token missing/i,
  /cannot reach panel server/i,
  /panel server health check failed/i,
  /panel authentication failed/i,
];

export function isOfflinePreviewError(message: string): boolean {
  return OFFLINE_PREVIEW_PATTERNS.some((pattern) => pattern.test(message));
}

export function connectErrorBanner(error: unknown): ConnectBanner {
  const message = error instanceof Error ? error.message : String(error);
  if (isOfflinePreviewError(message)) {
    return {
      tone: "info",
      text: "Offline preview — showing sample Threads and Sessions. Open the panel URL from the gobp tool result to connect live sessions.",
    };
  }
  return { tone: "danger", text: `Host connection failed: ${message}` };
}
