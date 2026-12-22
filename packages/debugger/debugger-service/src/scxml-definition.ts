import type { CompiledAutomaton, StateKind } from "./nl-automaton-compiler.ts";
import { COMPUTATIONAL_MODELS, type ModelId } from "../../../core-model/src/core-objects.ts";

export const SCXML_NAMESPACE = "http://www.w3.org/2005/07/scxml";
export const MOORE_NAMESPACE = "https://agentic-resources.dev/ns/moore";
export const MOORE_DEFINITION_FORMAT = "moore-scxml" as const;
export const MOORE_DEFINITION_VERSION = "1.0" as const;

const VALID_KINDS: StateKind[] = ["initial", "normal", "gate", "accept", "error"];
const VALID_MODEL_IDS = new Set<string>(COMPUTATIONAL_MODELS.map((model) => model.id));

export class ScxmlDefinitionError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.name = "ScxmlDefinitionError";
    this.code = code;
  }
}

export interface MooreDefinitionState {
  id: string;
  kind: StateKind;
  output: string;
  label?: string;
  description?: string;
  breakpointTools: string[];
}

export interface MooreDefinitionTransition {
  from: string;
  to: string;
  event: string;
  guard?: string;
  action?: string;
  breakpoint?: boolean;
}

export interface MooreDefinition {
  format: typeof MOORE_DEFINITION_FORMAT;
  version: typeof MOORE_DEFINITION_VERSION;
  name: string;
  machineKind: ModelId;
  initialState: string;
  states: MooreDefinitionState[];
  transitions: MooreDefinitionTransition[];
}

export interface DefinitionFormatInfo {
  id: string;
  name: string;
  organization: string;
  url: string;
  license: string;
  representation: string;
  status: string;
  strengths: string[];
  weaknesses: string[];
  chosen: boolean;
}

export const DEFINITION_FORMAT_RESEARCH = {
  chosen: "scxml",
  rationale:
    "SCXML is the W3C Recommendation for state machine notation (states, transitions, events, guards, entry/exit actions, parallel regions, history). It maps directly onto the classical Moore model (states + state outputs via the moore namespace) and onto the richer statechart objects, while remaining vendor-neutral XML that can be validated, stored, diffed and converted to XState or ASL. The Oh My Open Claude statechart skill and the XState ecosystem both use statechart semantics compatible with SCXML.",
  topThree: [
    {
      id: "scxml",
      name: "State Chart XML (SCXML)",
      organization: "W3C",
      url: "https://www.w3.org/TR/scxml/",
      license: "W3C Recommendation (royalty-free)",
      representation: "XML (<scxml>, <state>, <final>, <parallel>, <history>, <transition event cond target>, <onentry>/<onexit>, <datamodel>)",
      status: "W3C Recommendation since 2015",
      strengths: [
        "Vendor-neutral W3C standard with formal semantics for statecharts",
        "Native events, guards (cond), entry/exit actions, parallel regions and history",
        "Directly extensible for Moore outputs (moore namespace) and round-trip export",
        "Open-source engines exist (Apache Commons SCXML, Sismic, scxml.js, Qt SCXML); XState imports/exports SCXML",
        "XML is schema-validatable and diffable, suitable for a canonical .sm-equivalent interchange",
      ],
      weaknesses: [
        "Verbose XML compared to JSON",
        "No native Moore/Mealy output attribute; needs a small extension namespace",
        "Full SCXML datamodel/algorithm semantics are more than a finite automaton needs",
      ],
      chosen: true,
    },
    {
      id: "xstate",
      name: "XState v5 machine configuration",
      organization: "Stately (XState)",
      url: "https://stately.ai/docs/machines",
      license: "MIT",
      representation: "JavaScript/TypeScript object or JSON machine config (states, on, guards, actions, invoke, context, parallel/history)",
      status: "Most-used JavaScript statechart library",
      strengths: [
        "Largest open-source statechart ecosystem and visualizer",
        "JSON-serializable machine configs; strong TypeScript typing",
        "Close to SCXML semantics (states, events, guards, actions, history, parallel)",
      ],
      weaknesses: [
        "JavaScript-oriented runtime; context/actors go beyond the classical automaton",
        "No formal standard; version-to-version config changes (v4 vs v5)",
        "Weak mapping to Turing machines, grammars and PDA objects",
      ],
      chosen: false,
    },
    {
      id: "amazon-states-language",
      name: "Amazon States Language (ASL)",
      organization: "Amazon Web Services",
      url: "https://docs.aws.amazon.com/step-functions/latest/dg/concepts-amazon-states-language.html",
      license: "AWS documentation (service definition)",
      representation: "JSON state machine (StartAt, States, Type: Task/Choice/Wait/Parallel/Map/Pass/Succeed/Fail, Next, End)",
      status: "Widely used cloud workflow definition",
      strengths: [
        "Simple JSON state definitions with explicit Next/End transitions",
        "Choice states; Parallel and Map states; widely known by engineers",
        "Rich input/output path processing",
      ],
      weaknesses: [
        "Cloud workflow semantics tied to AWS Step Functions, not a formal automaton",
        "No guards/history/entry-exit actions in the classical automaton sense",
        "Not open-source governed; awkward mapping to Moore outputs/grammars",
      ],
      chosen: false,
    },
  ] as DefinitionFormatInfo[],
  honorableMentions: [
    {
      id: "jflap-jff",
      name: "JFLAP .jff",
      organization: "JFLAP (Duke University)",
      url: "https://www.jflap.org/",
      license: "JFLAP software (teaching tool)",
      representation: "XML automata files for DFA/NFA/PDA/grammar/Turing machines",
      status: "Classic formal-automata teaching format",
      strengths: ["Closest to formal computational theory (DFA/NFA/PDA/grammar/TM)", "Direct state/diagram model"],
      weaknesses: ["Tool-specific XML, not a standard", "Limited statechart/harness mapping"],
      chosen: false,
    },
    {
      id: "openfst",
      name: "OpenFST text format",
      organization: "OpenFst",
      url: "https://www.openfst.org/",
      license: "Apache-2.0",
      representation: "Text/binary weighted finite-state transducer tables",
      status: "Standard in speech/NLP tooling",
      strengths: ["Compact formal transition tables", "Weighted transducers"],
      weaknesses: ["Low-level, not human-oriented", "No statecharts/events/guards"],
      chosen: false,
    },
  ] as DefinitionFormatInfo[],
  sources: [
    "https://www.w3.org/TR/scxml/",
    "https://stately.ai/docs/machines",
    "https://xstate.js.org/",
    "https://docs.aws.amazon.com/step-functions/latest/dg/concepts-amazon-states-language.html",
    "https://docs.aws.amazon.com/step-functions/latest/dg/statemachine-structure.html",
    "https://www.jflap.org/",
    "https://www.openfst.org/",
    "https://www.pistack.xyz/posts/2026-06-21-state-machine-libraries-xstate-sml-transitions/",
  ],
};

interface XmlNode {
  tag: string;
  attrs: Record<string, string>;
  children: XmlNode[];
  text: string;
}

function localName(tag: string): string {
  const idx = tag.indexOf(":");
  return idx === -1 ? tag : tag.slice(idx + 1);
}

function decodeEntities(raw: string): string {
  return raw.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (_match, entity: string) => {
    switch (entity) {
      case "amp":
        return "&";
      case "lt":
        return "<";
      case "gt":
        return ">";
      case "quot":
        return '"';
      case "apos":
        return "'";
      default:
        if (entity.startsWith("#x") || entity.startsWith("#")) {
          const cp = entity.startsWith("#x") ? parseInt(entity.slice(2), 16) : parseInt(entity.slice(1), 10);
          if (!Number.isInteger(cp) || cp <= 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) {
            throw new Error(`Invalid XML numeric character reference &${entity};`);
          }
          return String.fromCodePoint(cp);
        }
        return _match;
    }
  });
}

function escapeAttr(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function parseOpenTag(body: string): { tag: string; attrs: Record<string, string> } {
  const match = /^\s*([A-Za-z_][\w:.-]*)([\s\S]*)$/.exec(body);
  if (!match) throw new ScxmlDefinitionError("XML_TAG", `Malformed tag: <${body.slice(0, 40)}>`);
  const tag = match[1]!;
  const tail = match[2] ?? "";
  const attrs: Record<string, string> = {};
  const attrRe = /([^\s=/>]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let consumed = 0;
  let m: RegExpExecArray | null;
  while ((m = attrRe.exec(tail)) !== null) {
    const between = tail.slice(consumed, m.index);
    if (between.trim().length > 0) {
      throw new ScxmlDefinitionError("XML_ATTR", `Malformed attributes near "${between.trim().slice(0, 30)}" in <${tag}>`);
    }
    consumed = m.index + m[0].length;
    const name = m[1]!;
    if (Object.prototype.hasOwnProperty.call(attrs, name)) {
      throw new ScxmlDefinitionError("XML_ATTR", `Duplicate attribute "${name}" on <${tag}>`);
    }
    attrs[name] = decodeEntities(m[2] !== undefined ? m[2] : m[3] ?? "");
  }
  if (tail.slice(consumed).trim().length > 0) {
    throw new ScxmlDefinitionError("XML_ATTR", `Unquoted or malformed attribute in <${tag}>`);
  }
  return { tag, attrs };
}

function findTagEnd(xml: string, from: number): number {
  let quote = "";
  for (let i = from; i < xml.length; i++) {
    const ch = xml[i]!;
    if (quote) {
      if (ch === quote) quote = "";
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === ">") {
      return i;
    }
  }
  return -1;
}

export function parseXmlDocument(source: string): XmlNode {
  if (typeof source !== "string" || !source.trim()) {
    throw new ScxmlDefinitionError("EMPTY_XML", "SCXML document is empty");
  }
  let i = 0;
  const stack: XmlNode[] = [];
  let root: XmlNode | null = null;
  while (i < source.length) {
    const lt = source.indexOf("<", i);
    if (lt === -1) {
      const tail = source.slice(i);
      if (stack.length > 0) stack[stack.length - 1]!.text += decodeEntities(tail);
      else if (tail.trim().length > 0) throw new ScxmlDefinitionError("XML_TEXT", "Text outside the root element");
      break;
    }
    if (lt > i) {
      const text = source.slice(i, lt);
      if (stack.length > 0) stack[stack.length - 1]!.text += decodeEntities(text);
      else if (text.trim().length > 0) throw new ScxmlDefinitionError("XML_TEXT", "Text outside the root element");
    }
    if (source.startsWith("<!--", lt)) {
      const end = source.indexOf("-->", lt + 4);
      if (end === -1) throw new ScxmlDefinitionError("XML_COMMENT", "Unterminated comment");
      i = end + 3;
      continue;
    }
    if (source.startsWith("<![CDATA[", lt)) {
      const end = source.indexOf("]]>", lt + 9);
      if (end === -1) throw new ScxmlDefinitionError("XML_CDATA", "Unterminated CDATA section");
      if (stack.length > 0) stack[stack.length - 1]!.text += source.slice(lt + 9, end);
      i = end + 3;
      continue;
    }
    if (source.startsWith("<?", lt)) {
      const end = source.indexOf("?>", lt + 2);
      if (end === -1) throw new ScxmlDefinitionError("XML_PI", "Unterminated processing instruction");
      i = end + 2;
      continue;
    }
    if (source.startsWith("<!", lt)) {
      const end = source.indexOf(">", lt + 2);
      if (end === -1) throw new ScxmlDefinitionError("XML_DECL", "Unterminated declaration");
      i = end + 1;
      continue;
    }
    const gt = findTagEnd(source, lt + 1);
    if (gt === -1) throw new ScxmlDefinitionError("XML_TAG", "Unterminated tag");
    const raw = source.slice(lt + 1, gt);
    if (raw.startsWith("/")) {
      const closing = raw.slice(1).trim();
      const node = stack.pop();
      if (!node) throw new ScxmlDefinitionError("XML_CLOSE", `Unexpected closing tag </${closing}>`);
      if (node.tag !== closing) {
        throw new ScxmlDefinitionError("XML_CLOSE", `Closing tag </${closing}> does not match <${node.tag}>`);
      }
      if (stack.length === 0) {
        if (root) throw new ScxmlDefinitionError("XML_ROOT", "Multiple root elements");
        root = node;
      }
      i = gt + 1;
      continue;
    }
    const selfClosing = /\/\s*$/.test(raw);
    const body = selfClosing ? raw.replace(/\/\s*$/, "") : raw;
    const { tag, attrs } = parseOpenTag(body);
    const node: XmlNode = { tag, attrs, children: [], text: "" };
    if (stack.length > 0) stack[stack.length - 1]!.children.push(node);
    else if (root) throw new ScxmlDefinitionError("XML_ROOT", "Multiple root elements");
    if (selfClosing) {
      if (stack.length === 0) root = node;
    } else {
      stack.push(node);
    }
    i = gt + 1;
  }
  if (stack.length > 0) throw new ScxmlDefinitionError("XML_CLOSE", `Unclosed element <${stack[stack.length - 1]!.tag}>`);
  if (!root) throw new ScxmlDefinitionError("XML_ROOT", "No root element found");
  return root;
}

function attr(node: XmlNode, name: string): string | undefined {
  if (Object.prototype.hasOwnProperty.call(node.attrs, name)) return node.attrs[name];
  for (const [key, value] of Object.entries(node.attrs)) {
    if (localName(key) === name) return value;
  }
  return undefined;
}

function attrInNamespace(node: XmlNode, prefix: string, name: string): string | undefined {
  return node.attrs[`${prefix}:${name}`];
}

function normalizeStateId(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/[^a-zA-Z0-9_\s-]/g, "")
    .replace(/[\s-]+/g, "_")
    .toUpperCase();
  if (!cleaned) throw new ScxmlDefinitionError("STATE_ID", `Invalid state id "${raw}"`);
  return cleaned;
}

function parseKind(raw: string | undefined, fallback: StateKind): StateKind {
  if (!raw) return fallback;
  if (!VALID_KINDS.includes(raw as StateKind)) {
    throw new ScxmlDefinitionError("STATE_KIND", `Unsupported moore:kind "${raw}" (expected ${VALID_KINDS.join(", ")})`);
  }
  return raw as StateKind;
}

export function parseScxml(source: string): MooreDefinition {
  const root = parseXmlDocument(source);
  if (localName(root.tag) !== "scxml") {
    throw new ScxmlDefinitionError("ROOT", `Root element must be <scxml>, got <${root.tag}>`);
  }

  interface CollectedState {
    id: string;
    rawId: string;
    parentPath: string;
    kind: StateKind;
    output: string;
    breakpointTools: string[];
    label?: string;
    description?: string;
    node: XmlNode;
  }

  const collected: CollectedState[] = [];
  const statesById = new Map<string, CollectedState>();
  const sawIds = new Set<string>();

  const readOutput = (node: XmlNode, fallback: string): string => {
    const own = attrInNamespace(node, "moore", "output");
    if (own !== undefined && own !== "") return own;
    const onentry = node.children.find((child) => localName(child.tag) === "onentry");
    const assign = onentry?.children.find((child) => localName(child.tag) === "assign");
    if (assign) {
      const loc = attr(assign, "location");
      const expr = attr(assign, "expr");
      if ((loc === "output" || loc === "moore.output") && expr !== undefined && expr !== "") return expr;
    }
    return fallback;
  };

  const readTools = (node: XmlNode): string[] => {
    const raw = attrInNamespace(node, "moore", "breakpointTools");
    if (!raw) return [];
    return raw
      .split(",")
      .map((tool) => tool.trim())
      .filter(Boolean);
  };

  const collect = (node: XmlNode, parentPath: string, parentRawPath: string) => {
    for (const child of node.children) {
      const tag = localName(child.tag);
      if (tag !== "state" && tag !== "final" && tag !== "parallel" && tag !== "history") continue;
      const rawId = attr(child, "id");
      if (!rawId) throw new ScxmlDefinitionError("STATE_ID", `<${tag}> is missing an id attribute`);
      const pathKey = parentRawPath ? `${parentRawPath}.${rawId}` : rawId;
      const id = parentPath ? normalizeStateId(`${parentPath}_${rawId}`) : normalizeStateId(rawId);
      if (sawIds.has(id)) {
        throw new ScxmlDefinitionError("STATE_ID", `Duplicate state id "${id}"`);
      }
      sawIds.add(id);
      const fallbackKind: StateKind = tag === "final" ? "accept" : "normal";
      const kind = parseKind(attrInNamespace(child, "moore", "kind"), fallbackKind);
      const entry: CollectedState = {
        id,
        rawId,
        parentPath: pathKey,
        kind,
        output: readOutput(child, tag === "final" ? "1" : "0"),
        breakpointTools: readTools(child),
        label: attrInNamespace(child, "moore", "label"),
        description: attrInNamespace(child, "moore", "description") ?? (tag === "history" ? "History pseudo-state" : undefined),
        node: child,
      };
      collected.push(entry);
      statesById.set(id, entry);
      collect(child, parentPath ? `${parentPath}_${rawId}` : rawId, pathKey);
    }
  };

  collect(root, "", "");

  if (collected.length === 0) {
    throw new ScxmlDefinitionError("NO_STATES", "SCXML document contains no <state> or <final> elements");
  }

  const byPath = new Map<string, CollectedState>();
  for (const state of collected) byPath.set(state.parentPath, state);

  const resolveTarget = (target: string, sourceState: CollectedState | null): string => {
    const raw = target.trim();
    if (!raw) throw new ScxmlDefinitionError("TRANSITION_TARGET", "Transition is missing a target");
    if (byPath.has(raw)) return byPath.get(raw)!.id;
    const direct = statesById.get(normalizeStateId(raw));
    if (direct) return direct.id;
    if (sourceState) {
      const parent = sourceState.parentPath.includes(".")
        ? sourceState.parentPath.slice(0, sourceState.parentPath.lastIndexOf("."))
        : "";
      const relative = parent ? `${parent}.${raw}` : raw;
      if (byPath.has(relative)) return byPath.get(relative)!.id;
      const sibling = `${sourceState.parentPath}.${raw}`;
      if (byPath.has(sibling)) return byPath.get(sibling)!.id;
    }
    throw new ScxmlDefinitionError("TRANSITION_TARGET", `Transition target "${raw}" does not match any state`);
  };

  let initialRaw = attr(root, "initial") ?? "";
  const rootInitialNode = root.children.find((child) => localName(child.tag) === "initial");
  if (!initialRaw && rootInitialNode) {
    const initTransition = rootInitialNode.children.find((child) => localName(child.tag) === "transition");
    if (initTransition) initialRaw = attr(initTransition, "target") ?? "";
  }
  let initialStateId = "";
  if (initialRaw) {
    initialStateId = resolveTarget(initialRaw, null);
  } else {
    const first = collected[0]!;
    initialStateId = first.id;
  }

  const initialStateEntry = statesById.get(initialStateId);
  if (initialStateEntry && initialStateEntry.kind === "normal") initialStateEntry.kind = "initial";

  const transitions: MooreDefinitionTransition[] = [];
  const visitTransitions = (node: XmlNode, ownerId: string | null) => {
    for (const child of node.children) {
      const tag = localName(child.tag);
      if (tag === "transition") {
        const target = attr(child, "target");
        if (!target) continue;
        const eventAttr = attr(child, "event");
        const events = (eventAttr ?? "advance")
          .split(/\s+/)
          .map((value) => value.trim().toLowerCase())
          .filter(Boolean);
        const guard = attr(child, "cond");
        const action = attrInNamespace(child, "moore", "action");
        const breakpointRaw = attrInNamespace(child, "moore", "breakpoint");
        const breakpoint = breakpointRaw === "true" || breakpointRaw === "1" || action === "pause";
        for (const event of events) {
          transitions.push({
            from: ownerId ?? resolveTarget(target, null),
            to: resolveTarget(target, ownerId ? statesById.get(ownerId) ?? null : null),
            event,
            ...(guard ? { guard } : {}),
            ...(action ? { action } : {}),
            ...(breakpoint ? { breakpoint: true } : {}),
          });
        }
        continue;
      }
      if (tag === "state" || tag === "final" || tag === "parallel" || tag === "history") {
        const rawId = attr(child, "id");
        if (!rawId) continue;
        const parentPath = statesById.get(ownerId ?? "");
        void parentPath;
        const path = findPathByRaw(child);
        const id = path ? byPath.get(path)!.id : null;
        if (id) visitTransitions(child, id);
        continue;
      }
      if (tag === "initial") {
        const initTransition = child.children.find((entry) => localName(entry.tag) === "transition");
        if (initTransition && ownerId) {
          const target = attr(initTransition, "target");
          if (target) {
            transitions.push({
              from: ownerId,
              to: resolveTarget(target, statesById.get(ownerId) ?? null),
              event: "advance",
            });
          }
        }
      }
    }
  };

  const nodeToPath = new Map<XmlNode, string>();
  for (const state of collected) nodeToPath.set(state.node, state.parentPath);
  function findPathByRaw(node: XmlNode): string | undefined {
    return nodeToPath.get(node);
  }

  visitTransitions(root, null);

  const seenTransition = new Set<string>();
  for (const transition of transitions) {
    if (!statesById.has(transition.from)) {
      throw new ScxmlDefinitionError("TRANSITION_SOURCE", `Transition source "${transition.from}" is not a state`);
    }
    const key = `${transition.from}|${transition.event}|${transition.to}|${transition.guard ?? ""}`;
    if (seenTransition.has(key)) continue;
    seenTransition.add(key);
  }

  const uniqueTransitions: MooreDefinitionTransition[] = [];
  const transitionKeys = new Set<string>();
  for (const transition of transitions) {
    const key = `${transition.from}|${transition.event}|${transition.to}|${transition.guard ?? ""}`;
    if (transitionKeys.has(key)) continue;
    transitionKeys.add(key);
    uniqueTransitions.push(transition);
  }

  const machineKindRaw = attrInNamespace(root, "moore", "machineKind") ?? "moore";
  if (!VALID_MODEL_IDS.has(machineKindRaw)) {
    throw new ScxmlDefinitionError("MACHINE_KIND", `Unsupported moore:machineKind "${machineKindRaw}"`);
  }

  const name = (attrInNamespace(root, "moore", "name") ?? attr(root, "name") ?? "SCXML Moore Machine").trim() || "SCXML Moore Machine";

  return {
    format: MOORE_DEFINITION_FORMAT,
    version: MOORE_DEFINITION_VERSION,
    name,
    machineKind: machineKindRaw as ModelId,
    initialState: initialStateId,
    states: collected.map((state) => ({
      id: state.id,
      kind: state.kind,
      output: state.output,
      ...(state.label ? { label: state.label } : {}),
      ...(state.description ? { description: state.description } : {}),
      breakpointTools: [...state.breakpointTools],
    })),
    transitions: uniqueTransitions,
  };
}

export function validateScxmlDefinition(source: string): { ok: boolean; errors: string[]; definition?: MooreDefinition } {
  try {
    const definition = parseScxml(source);
    return { ok: true, errors: [], definition };
  } catch (err) {
    if (err instanceof ScxmlDefinitionError) {
      return { ok: false, errors: [`${err.code}: ${err.message}`] };
    }
    return { ok: false, errors: [err instanceof Error ? err.message : String(err)] };
  }
}

export function serializeScxml(definition: MooreDefinition): string {
  const lines: string[] = [];
  const machineKind = definition.machineKind || "moore";
  lines.push(
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<scxml xmlns="${SCXML_NAMESPACE}" xmlns:moore="${MOORE_NAMESPACE}" version="1.0" initial="${escapeAttr(definition.initialState)}" moore:name="${escapeAttr(definition.name)}" moore:machineKind="${escapeAttr(machineKind)}">`,
  );
  const outgoing = new Set(definition.transitions.map((transition) => transition.from));
  for (const state of definition.states) {
    const attrs: string[] = [`id="${escapeAttr(state.id)}"`];
    attrs.push(`moore:kind="${escapeAttr(state.kind)}"`);
    attrs.push(`moore:output="${escapeAttr(state.output)}"`);
    if (state.label && state.label !== state.id) attrs.push(`moore:label="${escapeAttr(state.label)}"`);
    if (state.description) attrs.push(`moore:description="${escapeAttr(state.description)}"`);
    if (state.breakpointTools.length > 0) {
      attrs.push(`moore:breakpointTools="${escapeAttr(state.breakpointTools.join(","))}"`);
    }
    const isFinalTag = state.kind === "accept" && !outgoing.has(state.id);
    const tag = isFinalTag ? "final" : "state";
    const stateTransitions = definition.transitions.filter((transition) => transition.from === state.id);
    if (stateTransitions.length === 0) {
      lines.push(`  <${tag} ${attrs.join(" ")} />`);
      continue;
    }
    lines.push(`  <${tag} ${attrs.join(" ")}>`);
    for (const transition of stateTransitions) {
      const tAttrs: string[] = [`event="${escapeAttr(transition.event)}"`, `target="${escapeAttr(transition.to)}"`];
      if (transition.guard) tAttrs.push(`cond="${escapeAttr(transition.guard)}"`);
      if (transition.action) tAttrs.push(`moore:action="${escapeAttr(transition.action)}"`);
      if (transition.breakpoint) tAttrs.push(`moore:breakpoint="true"`);
      lines.push(`    <transition ${tAttrs.join(" ")} />`);
    }
    lines.push(`  </${tag}>`);
  }
  lines.push(`</scxml>`);
  return lines.join("\n") + "\n";
}

export function definitionFromAutomaton(automaton: CompiledAutomaton): MooreDefinition {
  return {
    format: MOORE_DEFINITION_FORMAT,
    version: MOORE_DEFINITION_VERSION,
    name: automaton.name,
    machineKind: "moore",
    initialState: automaton.initialState,
    states: automaton.states.map((state) => ({
      id: state.id,
      kind: state.kind,
      output: state.output,
      label: state.label,
      description: state.description,
      breakpointTools: [...state.breakpointTools],
    })),
    transitions: automaton.transitions.map((transition) => ({
      from: transition.from,
      to: transition.to,
      event: transition.event,
      ...(transition.guard ? { guard: transition.guard } : {}),
      ...(transition.action ? { action: transition.action } : {}),
      ...(transition.breakpoint ? { breakpoint: true } : {}),
    })),
  };
}

export function definitionFormatsPayload() {
  return {
    ok: true,
    chosen: DEFINITION_FORMAT_RESEARCH.chosen,
    rationale: DEFINITION_FORMAT_RESEARCH.rationale,
    topThree: DEFINITION_FORMAT_RESEARCH.topThree,
    honorableMentions: DEFINITION_FORMAT_RESEARCH.honorableMentions,
    sources: DEFINITION_FORMAT_RESEARCH.sources,
    scxml: {
      format: MOORE_DEFINITION_FORMAT,
      version: MOORE_DEFINITION_VERSION,
      namespace: SCXML_NAMESPACE,
      mooreNamespace: MOORE_NAMESPACE,
      extensionAttributes: ["moore:name", "moore:machineKind", "moore:kind", "moore:output", "moore:label", "moore:description", "moore:breakpointTools", "moore:action", "moore:breakpoint"],
    },
  };
}
