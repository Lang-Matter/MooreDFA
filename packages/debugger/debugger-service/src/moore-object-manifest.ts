/**
 * Moore Automaton Composite Object Manifest (Repo #4 SSOT).
 *
 * Ownership invariant: ONLY sub-objects whose source of truth lives inside
 * `Agentic-Resources/moore-automata` belong to the "Moore Automaton"
 * composite object. Peer microservices (:4128 IDE, :4130 WIP=1 Loop, :4131 QA,
 * Docker playgrounds) are distinct sibling IDE domains, never sub-objects here.
 */

import type { SymmetricVerb } from "./reverse-driver.ts";

export type MooreSubObjectId =
  | "moore.visual-canvas"
  | "moore.tables"
  | "moore.breakpoints"
  | "moore.inspector"
  | "moore.timemachine"
  | "moore.omc"
  | "moore.cdp";

export type MooreRing1CompanionId =
  | "moore.header-bar"
  | "moore.preset-strip"
  | "moore.nl-editor"
  | "moore.stepper-bar";

export type ProximityRing = 0 | 1 | 2 | 3;

export interface MooreSubObjectSpec {
  id: MooreSubObjectId;
  ownerObject: "moore-automaton";
  ownerRepo: "Agentic-Resources/moore-automata";
  title: string;
  role: "primary" | "sibling";
  proximityRing: ProximityRing;
  migrationStatus: "active" | "staged";
  migrationEpoch: number;
  embedMode: string;
  embedPath: string;
  defaultDock: "center-primary" | "right" | "bottom";
  defaultSizePct: { width: number; height: number };
  resizable: boolean;
  coupledFeatures: string[];
  couplingRationale: string;
  jetbrainsTarget: {
    extensionPoint: "com.intellij.fileEditorProvider" | "com.intellij.toolWindow";
    componentKind: "JBCefBrowser";
    anchor: "center" | "right" | "bottom";
  };
}

export interface MooreRing1CompanionSpec {
  id: MooreRing1CompanionId;
  clipRef: string;
  ownerObject: "moore-automaton";
  ownerRepo: "Agentic-Resources/moore-automata";
  proximityRing: 1;
  title: string;
  description: string;
  reverseVerbs: readonly SymmetricVerb[];
  readEndpoint: string;
  postMessageEvent: "omf:moore:state";
  allowCrossServiceCodeImports: false;
}

export interface MooreCompositeObjectManifest {
  ok: true;
  schemaVersion: "1.1.0";
  objectId: "moore-automaton";
  displayName: "Moore Automaton";
  ownerRepo: "Agentic-Resources/moore-automata";
  serviceId: "service:debugger";
  baseUrl: string;
  sseUrl: string;
  reverseDispatchUrl: string;
  postMessageProtocol: "omf:moore-subobject:v1";
  strictRepoOwnershipOnly: true;
  primarySubObjectId: "moore.visual-canvas";
  canvasStageEmbedPath: "/?embed=canvas-stage";
  ring1Companions: MooreRing1CompanionSpec[];
  subObjects: MooreSubObjectSpec[];
}

export function buildMooreObjectManifest(baseUrl: string): MooreCompositeObjectManifest {
  const cleanBase = baseUrl.replace(/\/+$/, "");
  return {
    ok: true,
    schemaVersion: "1.1.0",
    objectId: "moore-automaton",
    displayName: "Moore Automaton",
    ownerRepo: "Agentic-Resources/moore-automata",
    serviceId: "service:debugger",
    baseUrl: cleanBase,
    sseUrl: `${cleanBase}/api/ui/watch`,
    reverseDispatchUrl: `${cleanBase}/api/reverse/dispatch`,
    postMessageProtocol: "omf:moore-subobject:v1",
    strictRepoOwnershipOnly: true,
    primarySubObjectId: "moore.visual-canvas",
    canvasStageEmbedPath: "/?embed=canvas-stage",
    ring1Companions: [
      {
        id: "moore.header-bar",
        clipRef: "Clip 5",
        ownerObject: "moore-automaton",
        ownerRepo: "Agentic-Resources/moore-automata",
        proximityRing: 1,
        title: "Automaton Name, Liveness Badge & Compile CTA",
        description: "Displays active automaton name input, Deadlock-Free liveness indicator, and primary Compile Automaton button.",
        reverseVerbs: ["compile", "status"],
        readEndpoint: "/api/automaton/list",
        postMessageEvent: "omf:moore:state",
        allowCrossServiceCodeImports: false,
      },
      {
        id: "moore.preset-strip",
        clipRef: "Clip 4",
        ownerObject: "moore-automaton",
        ownerRepo: "Agentic-Resources/moore-automata",
        proximityRing: 1,
        title: "Automaton Presets Chip Strip",
        description: "One-click preset chips (Moore Machine B 1956, OMC Ralph, Team Staged) synced with active automaton state.",
        reverseVerbs: ["preset.load", "compile"],
        readEndpoint: "/api/omc/catalog",
        postMessageEvent: "omf:moore:state",
        allowCrossServiceCodeImports: false,
      },
      {
        id: "moore.nl-editor",
        clipRef: "Clip 3",
        ownerObject: "moore-automaton",
        ownerRepo: "Agentic-Resources/moore-automata",
        proximityRing: 1,
        title: "Collapsible NL State Definition Editor",
        description: "Natural language Moore transducer specification editor (Start at IDEATE... -> Compile) with atomic draft preservation.",
        reverseVerbs: ["compile", "status"],
        readEndpoint: "/api/automaton/list",
        postMessageEvent: "omf:moore:state",
        allowCrossServiceCodeImports: false,
      },
      {
        id: "moore.stepper-bar",
        clipRef: "Clip 1",
        ownerObject: "moore-automaton",
        ownerRepo: "Agentic-Resources/moore-automata",
        proximityRing: 1,
        title: "Outgoing Events & Time-Travel Stepper Bar",
        description: "Live stepping strip displaying outgoing transition event chips and interactive time-travel rewind history.",
        reverseVerbs: ["step", "rewind", "freeze", "resume", "snapshot", "fork", "replay"],
        readEndpoint: "/api/automaton/list",
        postMessageEvent: "omf:moore:state",
        allowCrossServiceCodeImports: false,
      },
    ],
    subObjects: [
      {
        id: "moore.visual-canvas",
        ownerObject: "moore-automaton",
        ownerRepo: "Agentic-Resources/moore-automata",
        title: "Visual Automaton & NL State Spec",
        role: "primary",
        proximityRing: 0,
        migrationStatus: "active",
        migrationEpoch: 4,
        embedMode: "visual-canvas",
        embedPath: "/?embed=visual-canvas",
        defaultDock: "center-primary",
        defaultSizePct: { width: 100, height: 100 },
        resizable: true,
        coupledFeatures: [
          "Draggable Visualized Moore State Machine Diagram (SVG nodes, edges, colored hatch, + Add State, Connect Edge, Auto Layout)",
          "Natural Language State Definition Editor (Start at IDEATE... -> Compile Automaton + Deadlock-Free liveness badge + Presets)",
          "Live Stepping & Execution Strip (current state q_t, Step/Back/Freeze/Reset, Outgoing Events, Time-Travel chips)",
        ],
        couplingRationale:
          "A Moore transducer M=(Q, Sigma, Lambda, delta, lambda, q0) requires authoring (NL spec -> graph round-trip), visual topology (draggable SVG nodes/edges), and live symbol stepping (q_t & lambda(q_t)) as one atomic interactive focus.",
        jetbrainsTarget: {
          extensionPoint: "com.intellij.fileEditorProvider",
          componentKind: "JBCefBrowser",
          anchor: "center",
        },
      },
      {
        id: "moore.tables",
        ownerObject: "moore-automaton",
        ownerRepo: "Agentic-Resources/moore-automata",
        title: "Transition (delta) & Moore Output (lambda) Tables",
        role: "sibling",
        proximityRing: 2,
        migrationStatus: "staged",
        migrationEpoch: 6,
        embedMode: "tables",
        embedPath: "/?embed=tables",
        defaultDock: "right",
        defaultSizePct: { width: 32, height: 50 },
        resizable: true,
        coupledFeatures: ["Transition Table (click cell to step / Shift+Click cycle)", "Moore Output Table (q -> lambda(q))"],
        couplingRationale: "Formal tabular representation of delta and lambda; complements the primary visual diagram without cluttering it.",
        jetbrainsTarget: {
          extensionPoint: "com.intellij.toolWindow",
          componentKind: "JBCefBrowser",
          anchor: "right",
        },
      },
      {
        id: "moore.breakpoints",
        ownerObject: "moore-automaton",
        ownerRepo: "Agentic-Resources/moore-automata",
        title: "Transition Breakpoints, Pause Queue & Hooks",
        role: "sibling",
        proximityRing: 2,
        migrationStatus: "staged",
        migrationEpoch: 6,
        embedMode: "breakpoints",
        embedPath: "/?embed=breakpoints",
        defaultDock: "right",
        defaultSizePct: { width: 30, height: 50 },
        resizable: true,
        coupledFeatures: ["Edge Breakpoint Toggles", "Blocking PreToolUse Step-Pause Queue", "Hook Audit & Dry-Runner"],
        couplingRationale: "Runtime interception gates pause execution on edges/tools without needing to live permanently inside the canvas chrome.",
        jetbrainsTarget: {
          extensionPoint: "com.intellij.toolWindow",
          componentKind: "JBCefBrowser",
          anchor: "right",
        },
      },
      {
        id: "moore.inspector",
        ownerObject: "moore-automaton",
        ownerRepo: "Agentic-Resources/moore-automata",
        title: "State Inspector, Mermaid & Agent Co-Pilot API",
        role: "sibling",
        proximityRing: 2,
        migrationStatus: "staged",
        migrationEpoch: 7,
        embedMode: "inspector",
        embedPath: "/?embed=inspector",
        defaultDock: "right",
        defaultSizePct: { width: 30, height: 50 },
        resizable: true,
        coupledFeatures: ["State KPI Inspector", "Mermaid stateDiagram-v2 Exporter", "Agent Co-Pilot API & MCP Snippets"],
        couplingRationale: "Read-only inspection and export utilities cleanly decouple from interactive graph editing.",
        jetbrainsTarget: {
          extensionPoint: "com.intellij.toolWindow",
          componentKind: "JBCefBrowser",
          anchor: "right",
        },
      },
      {
        id: "moore.timemachine",
        ownerObject: "moore-automaton",
        ownerRepo: "Agentic-Resources/moore-automata",
        title: "SQLite WAL Time-Machine (Freeze/Fork/Replay)",
        role: "sibling",
        proximityRing: 2,
        migrationStatus: "staged",
        migrationEpoch: 7,
        embedMode: "timemachine",
        embedPath: "/?embed=timemachine",
        defaultDock: "bottom",
        defaultSizePct: { width: 100, height: 28 },
        resizable: true,
        coupledFeatures: ["WAL Snapshots", "Branch Divergence Diff", "Deterministic SHA-256 Replay"],
        couplingRationale: "Git-style state timeline management maps naturally to a bottom dock alongside debug frames.",
        jetbrainsTarget: {
          extensionPoint: "com.intellij.toolWindow",
          componentKind: "JBCefBrowser",
          anchor: "bottom",
        },
      },
      {
        id: "moore.omc",
        ownerObject: "moore-automaton",
        ownerRepo: "Agentic-Resources/moore-automata",
        title: "OMC 30-Subsystem Parity & Combos",
        role: "sibling",
        proximityRing: 3,
        migrationStatus: "staged",
        migrationEpoch: 8,
        embedMode: "omc",
        embedPath: "/?embed=omc",
        defaultDock: "right",
        defaultSizePct: { width: 32, height: 50 },
        resizable: true,
        coupledFeatures: ["30-Subsystem Catalog Scanner", "Multi-Feature Workflow Combos"],
        couplingRationale: "Orchestration catalog lives inside Repo #4's feature bridge and mounts as an optional sibling tool window.",
        jetbrainsTarget: {
          extensionPoint: "com.intellij.toolWindow",
          componentKind: "JBCefBrowser",
          anchor: "right",
        },
      },
      {
        id: "moore.cdp",
        ownerObject: "moore-automaton",
        ownerRepo: "Agentic-Resources/moore-automata",
        title: "CDP Visual X-Ray & Visual Diff",
        role: "sibling",
        proximityRing: 3,
        migrationStatus: "staged",
        migrationEpoch: 8,
        embedMode: "cdp",
        embedPath: "/?embed=cdp",
        defaultDock: "right",
        defaultSizePct: { width: 32, height: 50 },
        resizable: true,
        coupledFeatures: ["Live Chrome CDPSession X-Ray", "Before/After Visual & Heap Diff"],
        couplingRationale: "Browser telemetry diagnostics are invoked on demand as a sibling inspector panel.",
        jetbrainsTarget: {
          extensionPoint: "com.intellij.toolWindow",
          componentKind: "JBCefBrowser",
          anchor: "right",
        },
      },
    ],
  };
}
