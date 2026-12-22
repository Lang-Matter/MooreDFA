/**
 * Standalone browser host bridge for the loopback panel server (`dist/panel.html`).
 * Talks only to the same-origin panel API (`/api/tool`) with the per-process bearer token from `?token=`.
 */
import type {
  HostBridge,
  HostCapabilitiesLike,
  HostContextLike,
  HostHandlers,
  HostRequestResultLike,
  ToolCallResultLike,
  ToolMessageParams,
  ToolMessageResultLike,
  ToolUpdateContextParams,
} from "./host-bridge.ts";

const VIEW_TABS = new Set(["orchestrators", "agents", "threads", "backlog", "review-policy", "stalled"]);

const VIEW_TO_TOOL: Readonly<Record<string, string>> = {
  orchestrators: "open_agents_panel",
  agents: "open_agents_panel",
  threads: "open_threads_panel",
  backlog: "open_backlog_panel",
  "review-policy": "open_review_policy_panel",
  stalled: "open_stalled_agents_panel",
};

export interface StandaloneInitialCall {
  readonly name: string;
  readonly args: Record<string, unknown>;
}

/**
 * Resolve the standalone panel's `?view=`/`?scopeId=` URL parameters to the matching
 * `open_*_panel` entrypoint instead of always hydrating the global orchestrator panel.
 */
export function resolveStandaloneInitialCall(search: string): StandaloneInitialCall {
  const params = new URLSearchParams(search);
  const args: Record<string, unknown> = {};
  const sessionId = params.get("sessionId")?.trim();
  if (sessionId) {
    args.sessionId = sessionId;
  }
  const scopeId = params.get("scopeId")?.trim();
  if (scopeId) {
    args.scopeId = scopeId;
  }
  const view = params.get("view")?.trim();
  const defaultTabParam = params.get("defaultTab")?.trim();
  const requestedView = view && VIEW_TO_TOOL[view] ? view : defaultTabParam && VIEW_TO_TOOL[defaultTabParam] ? defaultTabParam : "";
  if (requestedView) {
    return { name: VIEW_TO_TOOL[requestedView]!, args };
  }
  if (scopeId) {
    return { name: "open_review_policy_panel", args };
  }
  if (defaultTabParam && VIEW_TABS.has(defaultTabParam)) {
    args.defaultTab = defaultTabParam;
  }
  return { name: "open_orchestrator_panel", args };
}

function applyThemeAttr(theme: "light" | "dark"): void {
  const root = document.documentElement;
  root.setAttribute("data-theme", theme);
  root.style.colorScheme = theme;
}

export function createStandaloneBridge(): HostBridge {
  const params = new URLSearchParams(window.location.search);
  const token = params.get("token")?.trim() ?? "";
  let handlers: HostHandlers = {};

  async function postJson(path: string, body: unknown): Promise<Response> {
    const headers: Record<string, string> = { "Content-Type": "application/json" };
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
    return await fetch(path, { method: "POST", headers, body: JSON.stringify(body) });
  }

  const bridge: HostBridge = {
    kind: "standalone",
    setHandlers(next: HostHandlers): void {
      handlers = next;
    },
    async connect() {
      if (!token) {
        throw new Error(
          "Panel token missing. Open the panelUrl returned by the gobp tool result (or panel.json in the data directory).",
        );
      }
      const health = await fetch("/api/health", { headers: { Accept: "application/json" } });
      if (!health.ok) {
        throw new Error(`Panel server health check failed (${health.status}).`);
      }
      const prefersDark =
        typeof window.matchMedia === "function" && window.matchMedia("(prefers-color-scheme: dark)").matches;
      const theme = prefersDark ? "dark" : "light";
      applyThemeAttr(theme);
      const capabilities: HostCapabilitiesLike = {
        serverTools: true,
        message: false,
        updateModelContext: false,
      };
      const hostContext: HostContextLike = { theme };
      // Hydrate the app the same way an entrypoint tool result would in the embedded host.
      const initialCall = resolveStandaloneInitialCall(window.location.search);
      const initial = await bridge.callServerTool({
        name: initialCall.name,
        arguments: initialCall.args,
      });
      setTimeout(() => {
        handlers.ontoolresult?.(initial);
      }, 0);
      return { capabilities, hostContext };
    },
    async callServerTool(callParams): Promise<ToolCallResultLike> {
      let response: Response;
      try {
        response = await postJson("/api/tool", {
          name: callParams.name,
          args: callParams.arguments ?? {},
        });
      } catch (error) {
        throw new Error(`Cannot reach panel server: ${error instanceof Error ? error.message : String(error)}`);
      }
      if (response.status === 401) {
        throw new Error("Panel authentication failed (token missing or stale). Reopen the panelUrl from the tool result.");
      }
      if (!response.ok) {
        let detail = `Panel request failed (${response.status})`;
        try {
          const body = (await response.json()) as { error?: unknown };
          if (typeof body?.error === "string") detail = body.error;
        } catch {
          // ignore
        }
        throw new Error(detail);
      }
      return (await response.json()) as ToolCallResultLike;
    },
    async sendMessage(_params: ToolMessageParams): Promise<ToolMessageResultLike> {
      return {
        isError: true,
        content: [
          {
            type: "text",
            text: "Messaging is unavailable in the standalone browser panel. Copy the prompt and paste it into OpenCode.",
          },
        ],
      } as ToolMessageResultLike;
    },
    async updateModelContext(_params: ToolUpdateContextParams): Promise<void> {
      // No model context channel exists in standalone browser mode; capabilities advertise this as unavailable.
    },
    async request(reqParams): Promise<HostRequestResultLike | undefined> {
      throw new Error(`-32601 Method not found: ${reqParams.method}`);
    },
    applyTheme(theme) {
      applyThemeAttr(theme);
    },
    applyHostContext(ctx) {
      if (!ctx) return;
      if (ctx.theme === "light" || ctx.theme === "dark") {
        applyThemeAttr(ctx.theme);
      }
      const vars = ctx.styles?.variables;
      if (vars) {
        for (const [key, value] of Object.entries(vars)) {
          if (typeof value === "string") {
            document.documentElement.style.setProperty(key, value);
          }
        }
      }
    },
  };
  return bridge;
}
