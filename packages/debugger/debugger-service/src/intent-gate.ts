import type { SymmetricVerb } from "./reverse-driver.ts";

export const COMMAND_ORIGINS = ["ui", "cli", "mcp", "hook", "opencode", "slash"] as const;
export type CommandOrigin = (typeof COMMAND_ORIGINS)[number];

export const UI_COMMAND_VERB_LIST = [
  "ui.tab.set",
  "ui.state.select",
  "ui.theme.set",
  "ui.cmdk.open",
  "ui.cmdk.close",
  "ui.toast",
  "ui.focus",
  "ui.omc.filter",
  "canvas.style.set",
  "canvas.layout.reset",
  "canvas.node.move",
  "canvas.connectMode.set",
] as const;
export type UiCommandVerb = (typeof UI_COMMAND_VERB_LIST)[number];

export type IntentClass = "observe" | "mutate" | "control" | "execute" | "ui";

export const VERB_INTENT_MAP: Record<Exclude<SymmetricVerb, UiCommandVerb>, IntentClass> = {
  status: "observe",
  compile: "mutate",
  "compile.definition": "mutate",
  "compile.scxml": "mutate",
  "compile.sm": "mutate",
  step: "mutate",
  rewind: "mutate",
  freeze: "mutate",
  resume: "mutate",
  snapshot: "mutate",
  fork: "mutate",
  "fork.list": "observe",
  "fork.select": "mutate",
  "fork.create": "mutate",
  "fork.step": "mutate",
  "fork.freeze": "mutate",
  "fork.snapshot": "mutate",
  "fork.resume": "mutate",
  "fork.rewind": "mutate",
  "fork.diff": "observe",
  "fork.lineage": "observe",
  "image.create": "mutate",
  "image.list": "observe",
  "image.inspect": "observe",
  "image.export": "observe",
  "image.import": "mutate",
  "image.reload": "mutate",
  "c4.levels": "observe",
  "c4.tree": "observe",
  "c4.navigate": "observe",
  "simpleMode.status": "observe",
  "simpleMode.enable": "mutate",
  "simpleMode.disable": "mutate",
  "simpleMode.proof": "execute",
  "control.icons": "observe",
  "control.status": "observe",
  "control.record": "control",
  "control.pause": "control",
  "control.debug": "control",
  "control.run": "control",
  replay: "observe",
  "branch.diff": "observe",
  "breakpoint.add": "mutate",
  "breakpoint.toggle": "mutate",
  "breakpoint.slash": "mutate",
  "breakpoint.redefine": "mutate",
  "step.pause": "execute",
  "step.pauseAndWait": "execute",
  "step.wait": "execute",
  "step.resolve": "mutate",
  "step.ingest": "execute",
  "preset.load": "mutate",
  "combo.run": "execute",
  "omc.catalog.rescan": "execute",
  "hook.dryRun": "execute",
  "effects.cloneAndScore": "execute",
  "port.translate": "observe",
  "claude.sessions": "observe",
  "harnesses.probe": "execute",
  "hooks.audit": "observe",
  "cdp.xray": "execute",
  "cdp.diff": "execute",
  "stealth.status": "observe",
  "stealth.enable": "mutate",
  "stealth.disable": "mutate",
};

const VALID_ORIGINS = new Set<string>(COMMAND_ORIGINS);
const UI_VERB_SET = new Set<string>(UI_COMMAND_VERB_LIST);
const CONTROL_RESTRICTED_ORIGINS = new Set<CommandOrigin>(["hook", "opencode", "slash"]);

export interface IntentGateCommand {
  verb: string;
  origin?: string;
  args?: Record<string, unknown>;
}

export interface IntentGateResult {
  verb: SymmetricVerb | string;
  origin: CommandOrigin;
  intent: IntentClass;
  readOnly: boolean;
  uiCommand: boolean;
  args: Record<string, unknown>;
}

export class IntentGateError extends Error {
  readonly code = "ERR_INTENT_GATE";
  readonly verb: string;
  readonly origin: string;

  constructor(message: string, verb: string, origin: string) {
    super(message);
    this.name = "IntentGateError";
    this.verb = verb;
    this.origin = origin;
  }
}

export function isUiCommandVerb(verb: string): verb is UiCommandVerb {
  return UI_VERB_SET.has(verb);
}

export function classifyVerbIntent(verb: string): IntentClass {
  if (isUiCommandVerb(verb)) return "ui";
  const intent = (VERB_INTENT_MAP as Record<string, IntentClass | undefined>)[verb];
  if (!intent) throw new IntentGateError(`Unclassified symmetric verb: ${verb}`, verb, "cli");
  return intent;
}

export function evaluateIntentGate(command: IntentGateCommand): IntentGateResult {
  if (!command || typeof command !== "object") {
    throw new IntentGateError("IntentGate requires a command object", "", "cli");
  }
  const verb = typeof command.verb === "string" ? command.verb.trim() : "";
  if (!verb) {
    throw new IntentGateError("IntentGate requires a non-empty verb", "", "cli");
  }
  const rawOrigin = command.origin === undefined ? "cli" : String(command.origin);
  if (!VALID_ORIGINS.has(rawOrigin)) {
    throw new IntentGateError(`Invalid command origin: ${rawOrigin}`, verb, rawOrigin);
  }
  const origin = rawOrigin as CommandOrigin;

  let intent: IntentClass;
  if (isUiCommandVerb(verb)) {
    intent = "ui";
  } else {
    const mapped = (VERB_INTENT_MAP as Record<string, IntentClass | undefined>)[verb];
    if (!mapped) {
      throw new IntentGateError(`Unclassified symmetric verb: ${verb}`, verb, origin);
    }
    intent = mapped;
  }

  if (intent === "control" && CONTROL_RESTRICTED_ORIGINS.has(origin)) {
    throw new IntentGateError(`Origin "${origin}" may not issue control verb: ${verb}`, verb, origin);
  }

  return {
    verb,
    origin,
    intent,
    readOnly: intent === "observe",
    uiCommand: intent === "ui",
    args: command.args && typeof command.args === "object" ? command.args : {},
  };
}
