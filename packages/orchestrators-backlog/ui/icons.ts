/**
 * CSP-safe inline SVG icon set (16x16 grid, 1.4 stroke outline icons, `currentColor`).
 * Built with createElementNS so the strict `default-src 'none'` CSP never needs external assets or markup strings.
 */
export type IconName =
  | "refresh"
  | "sliders"
  | "help"
  | "search"
  | "close"
  | "chevronRight"
  | "chevronDown"
  | "reply"
  | "note"
  | "bug"
  | "copy"
  | "attach"
  | "send"
  | "backup"
  | "plus"
  | "more"
  | "trash"
  | "external"
  | "pencil"
  | "pause"
  | "arrowUp"
  | "arrowDown"
  | "fileText"
  | "shield"
  | "check"
  | "eye"
  | "route"
  | "agent"
  | "orchestrator"
  | "info"
  | "play"
  | "plugins"
  | "home"
  | "panelOne"
  | "panelTwo"
  | "layerUp"
  | "layerDown"
  | "harnessGoogle"
  | "harnessAnthropic"
  | "harnessCodex"
  | "harnessOpenCode"
  | "harnessMoore";

const SVG_NS = "http://www.w3.org/2000/svg";

type IconTag = "path" | "circle" | "line" | "rect" | "polyline";
interface IconShape {
  readonly tag: IconTag;
  readonly attrs: Readonly<Record<string, string | number>>;
}

function p(d: string, extra?: Record<string, string | number>): IconShape {
  return { tag: "path", attrs: { d, ...extra } };
}
function c(cx: number, cy: number, r: number, extra?: Record<string, string | number>): IconShape {
  return { tag: "circle", attrs: { cx, cy, r, ...extra } };
}
function l(x1: number, y1: number, x2: number, y2: number): IconShape {
  return { tag: "line", attrs: { x1, y1, x2, y2 } };
}
function rect(x: number, y: number, w: number, h: number, rx: number): IconShape {
  return { tag: "rect", attrs: { x, y, width: w, height: h, rx } };
}
function pl(points: string): IconShape {
  return { tag: "polyline", attrs: { points } };
}

const ICONS: Readonly<Record<IconName, readonly IconShape[]>> = {
  refresh: [
    p("M13 8a5 5 0 1 1-1.5-3.55"),
    pl("10.2 2.2 11.8 4.6 9.1 5.4"),
  ],
  sliders: [
    l(2.5, 4.5, 13.5, 4.5),
    l(2.5, 8, 13.5, 8),
    l(2.5, 11.5, 13.5, 11.5),
    c(6, 4.5, 1.5),
    c(10.5, 8, 1.5),
    c(5.5, 11.5, 1.5),
  ],
  help: [
    c(8, 8, 5.8),
    p("M6.2 6.4a1.9 1.9 0 1 1 2.7 1.7c-.55.3-.9.7-.9 1.3"),
    c(8, 11.4, 0.55, { fill: "currentColor", stroke: "none" }),
  ],
  search: [c(7, 7, 4.2), l(10.2, 10.2, 13.5, 13.5)],
  close: [l(4, 4, 12, 12), l(12, 4, 4, 12)],
  chevronRight: [pl("6 3.5 10.5 8 6 12.5")],
  chevronDown: [pl("3.5 6 8 10.5 12.5 6")],
  reply: [pl("6.2 3.5 2.7 7 6.2 10.5"), p("M2.7 7h6.6a4 4 0 0 1 4 4v1.4")],
  note: [p("M3 3.5h10v7.2H7.2L4.2 13v-2.3H3z")],
  bug: [
    rect(4.8, 5.6, 6.4, 7, 3.2),
    p("M8 5.6V3.4"),
    l(6.4, 2.8, 8, 3.6),
    l(9.6, 2.8, 8, 3.6),
    l(4.8, 8.2, 2.3, 7.4),
    l(11.2, 8.2, 13.7, 7.4),
    l(4.8, 10.8, 2.5, 11.8),
    l(11.2, 10.8, 13.5, 11.8),
  ],
  copy: [
    rect(5.4, 5.4, 7.6, 7.6, 1.6),
    p("M10.6 5.4V4.1a1.2 1.2 0 0 0-1.2-1.2H4.1a1.2 1.2 0 0 0-1.2 1.2v5.3a1.2 1.2 0 0 0 1.2 1.2h1.3"),
  ],
  attach: [p("M11.2 5 6.5 9.7a1.45 1.45 0 0 0 2.05 2.05l4.4-4.4a2.9 2.9 0 0 0-4.1-4.1L4.6 7.6a4.2 4.2 0 0 0 5.95 5.95l3.15-3.15")],
  send: [l(8, 13, 8, 3.2), pl("4 7 8 3 12 7")],
  backup: [l(8, 2.6, 8, 10), pl("5 7.1 8 10.1 11 7.1"), p("M2.8 11.4v1.2a.8.8 0 0 0 .8.8h8.8a.8.8 0 0 0 .8-.8v-1.2")],
  plus: [l(8, 3.2, 8, 12.8), l(3.2, 8, 12.8, 8)],
  more: [
    c(8, 3.4, 1.15, { fill: "currentColor", stroke: "none" }),
    c(8, 8, 1.15, { fill: "currentColor", stroke: "none" }),
    c(8, 12.6, 1.15, { fill: "currentColor", stroke: "none" }),
  ],
  trash: [p("M3.5 5h9M6.2 5V3.6h3.6V5M4.7 5l.45 7.9h5.7L11.3 5M6.8 7.3v3.4M9.2 7.3v3.4")],
  external: [p("M9.2 3h3.8v3.8M12.8 3.2 7.4 8.6M11.6 9v2.3a1.2 1.2 0 0 1-1.2 1.2H4.2A1.2 1.2 0 0 1 3 11.3V5.1a1.2 1.2 0 0 1 1.2-1.2h2.4")],
  pencil: [p("M10.6 3.1 12.9 5.4 5.4 12.9 2.8 13.2 3.1 10.6z"), l(9.2, 4.5, 11.5, 6.8)],
  pause: [l(6, 3.6, 6, 12.4), l(10, 3.6, 10, 12.4)],
  arrowUp: [l(8, 12.6, 8, 3.6), pl("4.3 7.3 8 3.6 11.7 7.3")],
  arrowDown: [l(8, 3.4, 8, 12.4), pl("4.3 8.7 8 12.4 11.7 8.7")],
  fileText: [
    p("M4 2.6h5.2L12.4 5.8v7.6H4z"),
    p("M9.2 2.6v3.2h3.2"),
    l(6.2, 8.4, 10.2, 8.4),
    l(6.2, 10.7, 9.2, 10.7),
  ],
  shield: [p("M8 2.4 12.9 4.3v3.6c0 2.6-2 4.3-4.9 5.5-2.9-1.2-4.9-2.9-4.9-5.5V4.3z"), pl("6 7.9 7.4 9.3 10.1 6.5")],
  check: [pl("3.5 8.3 6.6 11.4 12.5 5")],
  eye: [p("M1.9 8s2.3-4 6.1-4 6.1 4 6.1 4-2.3 4-6.1 4S1.9 8 1.9 8z"), c(8, 8, 1.8)],
  route: [c(4, 11.5, 1.7), c(12, 4.5, 1.7), p("M5.7 11.5h2.6a2.6 2.6 0 0 0 2.6-2.6V6.2"), pl("10.2 8 12 6.1 13.8 8")],
  agent: [
    rect(3.6, 5.6, 8.8, 6.8, 2),
    l(8, 5.6, 8, 3.4),
    c(8, 2.6, 0.75),
    c(6.2, 9, 0.6, { fill: "currentColor", stroke: "none" }),
    c(9.8, 9, 0.6, { fill: "currentColor", stroke: "none" }),
  ],
  orchestrator: [
    c(8, 3.5, 1.9),
    c(3.6, 12.4, 1.6),
    c(12.4, 12.4, 1.6),
    p("M8 5.4v2.2M8 7.6H5a1.4 1.4 0 0 0-1.4 1.4v1.8M8 7.6h3a1.4 1.4 0 0 1 1.4 1.4v1.8"),
  ],
  info: [c(8, 8, 5.8), l(8, 7.4, 8, 11), c(8, 5.1, 0.55, { fill: "currentColor", stroke: "none" })],
  play: [p("M5.2 3.4 12.2 8l-7 4.6z")],
  // Authentic Autism puzzle piece icon (16x16 grid, 1.35px outline stroke)
  plugins: [
    p("M3 5.2h3.1a1.55 1.55 0 1 1 3.1 0H12.3v3a1.55 1.55 0 1 0 0 3.1v2.2H9.1a1.55 1.55 0 1 1-3.1 0H3v-2.7a1.55 1.55 0 1 0 0-3.1Z"),
  ],
  home: [
    p("M2.4 7.3 8 2.6l5.6 4.7"),
    p("M4 6.6v6.2a.8.8 0 0 0 .8.8h6.4a.8.8 0 0 0 .8-.8V6.6"),
    p("M6.6 13.6v-3.7h2.8v3.7"),
  ],
  panelOne: [rect(2.3, 2.8, 11.4, 10.4, 1.6)],
  panelTwo: [rect(2.3, 2.8, 11.4, 10.4, 1.6), l(8.6, 2.8, 8.6, 13.2)],
  layerUp: [l(8, 12.8, 8, 3.4), pl("4.4 7 8 3.4 11.6 7")],
  layerDown: [l(8, 3.2, 8, 12.6), pl("4.4 9 8 12.6 11.6 9")],
  // Subtle paper-pencil harness-native icons (NO G/A/C/O/M letter badges)
  harnessGoogle: [
    p("M8 2.2c.4 3.1 2.7 5.4 5.8 5.8-3.1.4-5.4 2.7-5.8 5.8-.4-3.1-2.7-5.4-5.8-5.8 3.1-.4 5.4-2.7 5.8-5.8Z"),
  ],
  harnessAnthropic: [
    l(8, 2.4, 8, 13.6),
    l(2.4, 8, 13.6, 8),
    l(4.1, 4.1, 11.9, 11.9),
    l(11.9, 4.1, 4.1, 11.9),
  ],
  harnessCodex: [
    rect(2.6, 3.1, 10.8, 9.8, 1.8),
    pl("5.2 6.4 7.1 8 5.2 9.6"),
    l(8.6, 9.6, 10.8, 9.6),
  ],
  harnessOpenCode: [
    c(8, 8, 5.2),
    rect(5.8, 5.8, 4.4, 4.4, 0.7),
  ],
  harnessMoore: [
    c(8, 8, 5.6),
    c(8, 8, 3),
    c(8, 8, 1, { fill: "currentColor", stroke: "none" }),
  ],
};

export function svgIcon(name: IconName, size = 16, className = ""): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.35");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");
  svg.setAttribute("class", className ? `gobp-icon ${className}` : "gobp-icon");
  for (const shape of ICONS[name]) {
    const node = document.createElementNS(SVG_NS, shape.tag);
    for (const [key, value] of Object.entries(shape.attrs)) {
      node.setAttribute(key, String(value));
    }
    svg.appendChild(node);
  }
  return svg;
}
