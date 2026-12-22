declare module "@modelcontextprotocol/ext-apps/app-with-deps" {
  export interface McpUiHostContext {
    theme?: "light" | "dark";
    styles?: {
      variables?: Record<string, string | undefined>;
      css?: { fonts?: string };
    };
    displayMode?: "inline" | "fullscreen" | "pip";
    locale?: string;
    timeZone?: string;
    platform?: "web" | "desktop" | "mobile";
    containerDimensions?: {
      width?: number;
      maxWidth?: number;
      height?: number;
      maxHeight?: number;
    };
    [key: string]: unknown;
  }

  export interface McpUiHostCapabilities {
    openLinks?: Record<string, unknown>;
    serverTools?: { listChanged?: boolean };
    serverResources?: { listChanged?: boolean };
    updateModelContext?: Record<string, unknown>;
    message?: Record<string, unknown>;
    downloadFile?: Record<string, unknown>;
    [key: string]: unknown;
  }

  export interface McpUiToolResultNotification {
    content?: Array<{ type: string; text?: string; [key: string]: unknown }>;
    structuredContent?: Record<string, unknown>;
    isError?: boolean;
    [key: string]: unknown;
  }

  export interface McpUiToolInputNotification {
    arguments?: Record<string, unknown>;
  }

  export interface McpUiToolCancelledNotification {
    reason?: string;
  }

  export interface StandardSchemaLike<Output = unknown> {
    "~standard": {
      version: 1;
      vendor: string;
      validate: (value: unknown) =>
        | { value: Output; issues?: undefined }
        | { issues: ReadonlyArray<{ message: string }> };
    };
  }

  export class App {
    constructor(
      appInfo: { name: string; version: string },
      appCapabilities?: Record<string, unknown>,
      options?: { autoResize?: boolean; strict?: boolean; allowUnsafeEval?: boolean; webMcpBridge?: boolean },
    );
    ontoolinput?: (params: McpUiToolInputNotification) => void;
    ontoolinputpartial?: (params: McpUiToolInputNotification) => void;
    ontoolresult?: (result: McpUiToolResultNotification) => void;
    ontoolcancelled?: (params: McpUiToolCancelledNotification) => void;
    onhostcontextchanged?: (ctx: Partial<McpUiHostContext>) => void;
    connect(): Promise<void>;
    close(): Promise<void>;
    getHostContext(): McpUiHostContext | undefined;
    getHostCapabilities(): McpUiHostCapabilities | undefined;
    callServerTool(params: { name: string; arguments?: Record<string, unknown> }): Promise<McpUiToolResultNotification>;
    sendMessage(params: {
      role: "user";
      content: Array<{ type: "text"; text: string }>;
      _meta?: Record<string, unknown>;
    }): Promise<{ isError?: boolean; _meta?: Record<string, unknown>; [key: string]: unknown }>;
    updateModelContext(params: {
      content?: Array<{ type: "text"; text: string; _meta?: Record<string, unknown> }>;
      structuredContent?: Record<string, unknown>;
    }): Promise<Record<string, unknown>>;
    openLink(params: { url: string }): Promise<{ isError?: boolean }>;
    request<T = Record<string, unknown>>(
      req: { method: string; params?: Record<string, unknown> },
      resultSchema: StandardSchemaLike<T>,
    ): Promise<T>;
  }

  export function applyDocumentTheme(theme: "light" | "dark"): void;
  export function applyHostStyleVariables(
    variables: Record<string, string | undefined>,
    root?: HTMLElement,
  ): void;
}

declare module "@modelcontextprotocol/ext-apps/server" {
  import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

  export const RESOURCE_MIME_TYPE: "text/html;profile=mcp-app";
  export const RESOURCE_URI_META_KEY: "ui/resourceUri";
  export const EXTENSION_ID: "io.modelcontextprotocol/ui";

  export interface AppToolContentText {
    type: "text";
    text: string;
  }

  export interface AppToolResult {
    isError?: boolean;
    content: AppToolContentText[];
    structuredContent?: Record<string, unknown>;
  }

  export interface AppResourceReadResult {
    contents: Array<{
      uri: string;
      mimeType: string;
      text: string;
      _meta?: Record<string, unknown>;
    }>;
  }

  export function registerAppTool<TArgs = Record<string, unknown>>(
    server: McpServer,
    name: string,
    config: {
      title?: string;
      description?: string;
      inputSchema?: Record<string, unknown>;
      outputSchema?: Record<string, unknown>;
      annotations?: Record<string, unknown>;
      _meta: Record<string, unknown>;
    },
    callback: (args: TArgs, extra: unknown) => AppToolResult | Promise<AppToolResult>,
  ): unknown;

  export function registerAppResource(
    server: McpServer,
    name: string,
    uri: string,
    metadata: Record<string, unknown>,
    readCallback: (uri: URL, extra: unknown) => AppResourceReadResult | Promise<AppResourceReadResult>,
  ): unknown;
}
