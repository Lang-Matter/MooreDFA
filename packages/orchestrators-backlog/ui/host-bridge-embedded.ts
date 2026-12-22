/**
 * Embedded SEP-1865 MCP Apps host bridge (Antigravity plugin host, OpenCode Desktop MCP Apps).
 * Uses the postMessage transport from `@modelcontextprotocol/ext-apps`; zero network access.
 */
import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from "@modelcontextprotocol/ext-apps/app-with-deps";
import type {
  HostBridge,
  HostContextLike,
  HostHandlers,
  HostRequestResultLike,
  HostCapabilitiesLike,
  ToolCallResultLike,
  ToolMessageParams,
  ToolMessageResultLike,
  ToolUpdateContextParams,
} from "./host-bridge.ts";

export function createEmbeddedBridge(): HostBridge {
  const app = new App(
    { name: "Orchestrators & Backlog", version: "0.1.0" },
    {},
    { autoResize: true, webMcpBridge: false },
  );

  return {
    kind: "embedded",
    setHandlers(handlers: HostHandlers): void {
      app.ontoolinput = handlers.ontoolinput ? () => handlers.ontoolinput!() : undefined;
      app.ontoolresult = handlers.ontoolresult
        ? (result) => handlers.ontoolresult!(result as unknown as ToolCallResultLike)
        : undefined;
      app.ontoolcancelled = handlers.ontoolcancelled
        ? (params) => handlers.ontoolcancelled!(params as { reason?: string })
        : undefined;
      app.onhostcontextchanged = handlers.onhostcontextchanged
        ? (ctx) => handlers.onhostcontextchanged!(ctx as unknown as HostContextLike)
        : undefined;
    },
    async connect() {
      await app.connect();
      const hostContext = app.getHostContext();
      return {
        capabilities: (app.getHostCapabilities() ?? {}) as HostCapabilitiesLike,
        ...(hostContext ? { hostContext: hostContext as unknown as HostContextLike } : {}),
      };
    },
    async callServerTool(params) {
      return (await app.callServerTool(params as never)) as unknown as ToolCallResultLike;
    },
    async sendMessage(params: ToolMessageParams) {
      return (await app.sendMessage(params as never)) as unknown as ToolMessageResultLike | undefined;
    },
    async updateModelContext(params: ToolUpdateContextParams) {
      return await app.updateModelContext(params as never);
    },
    async request(params, schema) {
      return (await app.request(params as never, schema as never)) as unknown as HostRequestResultLike | undefined;
    },
    applyTheme(theme) {
      applyDocumentTheme(theme);
    },
    applyHostContext(ctx) {
      if (!ctx) return;
      if (ctx.theme === "light" || ctx.theme === "dark") {
        applyDocumentTheme(ctx.theme);
      }
      if (ctx.styles?.variables) {
        applyHostStyleVariables(ctx.styles.variables as Record<string, string>);
      }
    },
  };
}
