import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const SERVICE_DIR = resolve(import.meta.dir, "..");
const PUBLIC_DIR = join(SERVICE_DIR, "public");
const ROOT = resolve(SERVICE_DIR, "../../..");
const readPublic = (name: string) => readFileSync(join(PUBLIC_DIR, name), "utf8").replace(/\r\n/g, "\n");

const INDEX = readPublic("index.html");
const CSS = readPublic("hollow-shell.css");
const JS = readPublic("hollow-shell.js");
const APP_TRACKS = readPublic("app-tracks.js");
const SERVER = readFileSync(join(SERVICE_DIR, "server.ts"), "utf8");
const PANEL = readFileSync(join(ROOT, "packages/desktop-panel/init.js"), "utf8");
const OB_TEMPLATE = readFileSync(join(ROOT, "packages/orchestrators-backlog/ui/template.html"), "utf8");
const OB_MAIN = readFileSync(join(ROOT, "packages/orchestrators-backlog/ui/main.ts"), "utf8");

describe("Cycle 1 batch B — #161 copy/chrome", () => {
  test("scrubs Debugger Cockpit, cockpit-live and Trinity display copy", () => {
    expect(INDEX).not.toContain("Debugger Cockpit");
    expect(INDEX).toContain("Agentic Harness Debugger");
    expect(APP_TRACKS).not.toContain("cockpit-live");
    expect(OB_MAIN).not.toContain('"Trinity 8–12"');
    expect(OB_MAIN).not.toContain('"trinity-8-12"');
    expect(OB_MAIN).not.toContain('"frontier-11-15"');
    expect(OB_MAIN).toContain('"Fast 3-Pass"');
    expect(PANEL).not.toContain('variant: "pill"');
  });

  test("unified C4/X-Ray chrome keeps tabular values and breadcrumb truncation", () => {
    expect(CSS).toContain("font-variant-numeric: tabular-nums");
    expect(CSS).toContain('html[data-shell="hollow"] .hs-c4-crumb');
    expect(CSS).toContain('html[data-shell="hollow"] #panel-xray');
  });
});

describe("Cycle 1 batch B — #162 accessibility", () => {
  test("control borders use >=3:1 border-control token and placeholders >=4.5:1 text-muted", () => {
    expect(CSS).toContain("--border-control: #787064;");
    expect(CSS).toContain("--border-control: #8E867A;");
    expect(CSS).toContain("border-color: var(--border-control);");
    expect(CSS).toContain('html[data-shell="hollow"] ::placeholder');
    expect(CSS).toContain("opacity: 1;");
  });

  test("toggles are at least 24px and skip-link/h1/roving arrows exist", () => {
    expect(CSS).toContain('html[data-shell="hollow"] .hs-seg-btn');
    expect(CSS).toContain("min-height: 24px;");
    expect(INDEX).toContain('class="hs-skip-link" href="#main-content"');
    expect(INDEX).toContain('id="main-content"');
    expect(INDEX).toContain("<h1 class=\"brand-title\">Moore Automaton</h1>");
    expect(JS).toContain("tablist.addEventListener(\"keydown\"");
    expect(JS).toContain('"ArrowRight", "ArrowLeft", "Home", "End"');
    expect(JS).toContain("activateRovingTab");
  });
});

describe("Cycle 1 batch B — #163 overflow", () => {
  test("unclips Transition Breakpoints list, truncates thread tabs and Hooks selects, anchors toast in canvas panel", () => {
    expect(CSS).toContain('html[data-shell="hollow"] #panel-spec .list-scroll');
    expect(CSS).toContain("max-height: none;");
    expect(CSS).toContain("text-overflow: ellipsis;");
    expect(CSS).toContain('html[data-shell="hollow"] .hs-thread-tab > span:first-child');
    expect(CSS).toContain('html[data-shell="hollow"] #panel-debug .select');
    expect(CSS).toContain('html[data-shell="hollow"] #canvas-panel .toast-region');
    expect(JS).toContain('canvasPanel.appendChild(toastRegion)');
  });
});

describe("Cycle 1 batch B — #164 polish, panel CSP and stalled semantics", () => {
  test("dark scrollbars, tablist overflow, exec height, chip hover and tabular-nums", () => {
    expect(CSS).toContain("scrollbar-color:");
    expect(CSS).toContain("color-scheme: dark;");
    expect(CSS).toContain("::-webkit-scrollbar-thumb");
    expect(CSS).toContain("box-sizing: border-box;");
    expect(CSS).toContain("height: 32px;");
    expect(CSS).toContain("background: var(--bg-hover);");
    expect(CSS).toContain("border-color: var(--accent);");
    expect(CSS).toContain("font-variant-numeric: tabular-nums;");
  });

  test("panel CSP meta and server CSP remain strict; liveness badge is announced politely", () => {
    expect(OB_TEMPLATE).toContain('http-equiv="Content-Security-Policy"');
    expect(OB_TEMPLATE).toContain("default-src 'none'");
    expect(SERVER).toContain("object-src 'none'");
    expect(SERVER).toContain("frame-ancestors");
    expect(JS).toContain('livenessBadge.setAttribute("aria-live", "polite")');
  });
});
