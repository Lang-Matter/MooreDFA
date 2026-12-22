/**
 * Entrypoint -> UI view routing. Aux-pane entrypoint tools return `structuredContent.view`;
 * older payloads only carry `defaultTab`, which maps onto the same views.
 */
export type PanelView = "agents" | "backlog" | "threads" | "review-policy" | "stalled";

export interface PanelRoute {
  readonly view: PanelView;
  readonly focusScopeId?: string;
}

const PANEL_VIEWS: ReadonlySet<string> = new Set<PanelView>([
  "agents",
  "backlog",
  "threads",
  "review-policy",
  "stalled",
]);

const DEFAULT_TAB_TO_VIEW: Readonly<Record<string, PanelView>> = {
  orchestrators: "agents",
  agents: "agents",
  threads: "threads",
  backlog: "backlog",
  "review-policy": "review-policy",
  stalled: "stalled",
};

const SCOPE_ID_RE = /^(?:[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}|ses_[A-Za-z0-9]{16,64})$/;
const OPENCODE_SCOPE_ID_RE = /^ses_[A-Za-z0-9]{16,64}$/;

export function isPanelView(value: unknown): value is PanelView {
  return typeof value === "string" && PANEL_VIEWS.has(value);
}

export function isValidScopeId(value: unknown): value is string {
  return typeof value === "string" && SCOPE_ID_RE.test(value);
}

/** Resolves the requested view from a tool result payload, or null when none was requested. */
export function resolvePanelRoute(sc: Readonly<Record<string, unknown>> | null | undefined): PanelRoute | null {
  if (!sc) return null;
  let view: PanelView | undefined;
  if (isPanelView(sc.view)) {
    view = sc.view;
  } else if (typeof sc.defaultTab === "string") {
    view = DEFAULT_TAB_TO_VIEW[sc.defaultTab];
  }
  if (!view) return null;
  if (view === "review-policy" && isValidScopeId(sc.focusScopeId)) {
    // Preserve OpenCode `ses_...` base62 case; only legacy UUID scopes are normalized to lower-case.
    const focusScopeId = OPENCODE_SCOPE_ID_RE.test(sc.focusScopeId)
      ? sc.focusScopeId
      : sc.focusScopeId.toLowerCase();
    return { view, focusScopeId };
  }
  return { view };
}

/** Top-level tab that hosts each view (policy, threads, and stalled live on the Agents tab). */
export function tabForView(view: PanelView): "orchestrators" | "backlog" {
  return view === "backlog" ? "backlog" : "orchestrators";
}
