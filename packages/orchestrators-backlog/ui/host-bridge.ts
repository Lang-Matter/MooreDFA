/**
 * Surface-neutral host bridge contract. `ui/main.ts` only depends on these types so the embedded SEP-1865
 * build and the standalone browser build stay cleanly separated (the embedded bundle has zero network calls,
 * the standalone bundle only talks to its own loopback panel server via same-origin `/api/*`).
 */

export interface HostCapabilitiesLike {
  readonly serverTools?: boolean;
  readonly message?: boolean;
  readonly updateModelContext?: boolean;
  readonly [key: string]: unknown;
}

export interface HostContextLike {
  readonly theme?: string;
  readonly styles?: { readonly variables?: Record<string, string | undefined> };
  readonly [key: string]: unknown;
}

export interface HostContentBlock {
  readonly type: string;
  readonly text?: string;
}

export interface ToolCallResultLike {
  readonly isError?: boolean;
  readonly content?: ReadonlyArray<HostContentBlock>;
  readonly structuredContent?: unknown;
  readonly _meta?: Record<string, unknown>;
}

export interface ToolMessageParams {
  readonly role: "user";
  readonly content: ReadonlyArray<{ readonly type: "text"; readonly text: string }>;
  readonly _meta?: Record<string, unknown>;
}

export interface ToolMessageResultLike {
  readonly isError?: boolean;
  readonly _meta?: Record<string, unknown>;
  readonly [key: string]: unknown;
}

export interface ToolUpdateContextParams {
  readonly content: ReadonlyArray<{ readonly type: string; readonly text: string; readonly _meta?: Record<string, unknown> }>;
}

export interface HostRequestResultLike {
  readonly isError?: boolean;
  readonly [key: string]: unknown;
}

export interface HostHandlers {
  ontoolinput?: () => void;
  ontoolresult?: (result: ToolCallResultLike) => void;
  ontoolcancelled?: (params: { reason?: string }) => void;
  onhostcontextchanged?: (ctx: HostContextLike) => void;
}

export interface HostConnectResult {
  readonly capabilities: HostCapabilitiesLike;
  readonly hostContext?: HostContextLike;
}

export interface HostBridge {
  readonly kind: "embedded" | "standalone";
  setHandlers(handlers: HostHandlers): void;
  connect(): Promise<HostConnectResult>;
  callServerTool(params: { name: string; arguments?: Record<string, unknown> }): Promise<ToolCallResultLike>;
  sendMessage(params: ToolMessageParams): Promise<ToolMessageResultLike | undefined>;
  updateModelContext(params: ToolUpdateContextParams): Promise<unknown>;
  request(params: { method: string; params?: Record<string, unknown> }, schema?: unknown): Promise<HostRequestResultLike | undefined>;
  applyTheme(theme: "light" | "dark"): void;
  applyHostContext(ctx: HostContextLike | undefined): void;
}
