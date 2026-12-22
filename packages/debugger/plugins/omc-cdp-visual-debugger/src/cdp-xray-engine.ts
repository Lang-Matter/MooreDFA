import { Database } from "bun:sqlite";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

export interface CdpPerformanceMetrics {
  nodes: number;
  jsHeapUsedSize: number;
  jsHeapTotalSize: number;
  layoutCount: number;
  recalcStyleCount: number;
  scriptDuration: number;
  taskDuration: number;
  documents: number;
  frames: number;
  layoutDuration: number;
  recalcStyleDuration: number;
  raw: Record<string, number>;
}

export interface XRayElementBox {
  id: number;
  tag: string;
  role: string;
  selector: string;
  text: string;
  x: number;
  y: number;
  width: number;
  height: number;
  zIndex: number;
  display: string;
  position: string;
  isFlexOrGrid: boolean;
  isInteractive: boolean;
  overflowX: boolean;
  overflowY: boolean;
  clipped: boolean;
  smallHitTarget: boolean;
  lowContrast: boolean;
  contrastRatio: number | null;
  color: string;
  backgroundColor: string;
}

export interface XRayAuditSummary {
  totalInspected: number;
  flexGridContainers: number;
  stackingLayers: number[];
  maxZIndex: number;
  overflowOffenders: number;
  clippedElements: number;
  smallHitTargets: number;
  lowContrastRisks: number;
  interactiveCount: number;
}

export interface NetworkEventRecord {
  requestId: string;
  url: string;
  method: string;
  resourceType: string;
  status: number | null;
  mimeType: string;
  durationMs: number;
  encodedDataLength: number;
  failed: boolean;
  errorText?: string;
}

export interface ConsoleEventRecord {
  level: string;
  text: string;
  source: string;
  lineNumber: number | null;
  timestamp: string;
}

export interface ViewportCapture {
  label: "desktop" | "compact";
  width: number;
  height: number;
  screenshotBase64: string;
  screenshotBytes: number;
  xRayBoxes: XRayElementBox[];
  audit: XRayAuditSummary;
}

export interface CdpInspectSnapshot {
  id: string;
  kind: "inspect";
  url: string;
  title: string;
  createdAt: string;
  metrics: CdpPerformanceMetrics;
  desktop: ViewportCapture;
  compact: ViewportCapture | null;
  networkRequests: NetworkEventRecord[];
  consoleErrors: ConsoleEventRecord[];
  pageErrors: string[];
  summary: string;
}

export interface LayoutShiftEntry {
  selector: string;
  dx: number;
  dy: number;
  dWidth: number;
  dHeight: number;
  shiftMagnitude: number;
}

export interface StateComparisonReport {
  id: string;
  kind: "compare";
  urlA: string;
  urlB: string;
  createdAt: string;
  snapshotAId: string;
  snapshotBId: string;
  metricsA: CdpPerformanceMetrics;
  metricsB: CdpPerformanceMetrics;
  deltas: {
    nodes: number;
    layoutCount: number;
    recalcStyleCount: number;
    jsHeapUsedSize: number;
    scriptDuration: number;
    taskDuration: number;
    overflowOffenders: number;
    smallHitTargets: number;
    lowContrastRisks: number;
  };
  layoutShifts: LayoutShiftEntry[];
  screenshotABase64: string;
  screenshotBBase64: string;
  summary: string;
}

export interface MutationRecordEntry {
  type: string;
  targetSelector: string;
  attributeName: string | null;
  oldValue: string | null;
  newValue: string | null;
  addedNodes: number;
  removedNodes: number;
  timestampMs: number;
}

export interface InteractionTraceReport {
  id: string;
  kind: "trace";
  url: string;
  clickSelector: string;
  createdAt: string;
  clicked: boolean;
  clickError?: string;
  beforeMetrics: CdpPerformanceMetrics;
  afterMetrics: CdpPerformanceMetrics;
  metricDeltas: {
    nodes: number;
    layoutCount: number;
    recalcStyleCount: number;
    jsHeapUsedSize: number;
    scriptDuration: number;
    taskDuration: number;
  };
  mutations: MutationRecordEntry[];
  mutationSummary: {
    total: number;
    childList: number;
    attributes: number;
    characterData: number;
    addedNodes: number;
    removedNodes: number;
  };
  beforeScreenshotBase64: string;
  afterScreenshotBase64: string;
  beforeXRayBoxes: XRayElementBox[];
  afterXRayBoxes: XRayElementBox[];
  summary: string;
}

export interface SnapshotListItem {
  id: string;
  kind: string;
  url: string;
  title: string;
  createdAt: string;
  nodes: number;
  layoutCount: number;
  recalcStyleCount: number;
  jsHeapUsed: number;
  overflowCount: number;
  smallHitCount: number;
  contrastRiskCount: number;
  networkCount: number;
  errorCount: number;
}

export interface InspectOptions {
  dbPath?: string;
  persist?: boolean;
  includeCompact?: boolean;
  desktopViewport?: { width: number; height: number };
  compactViewport?: { width: number; height: number };
  timeoutMs?: number;
  waitUntil?: "load" | "domcontentloaded" | "networkidle";
  maxElements?: number;
}

export interface TraceOptions {
  dbPath?: string;
  persist?: boolean;
  viewport?: { width: number; height: number };
  timeoutMs?: number;
  settleMs?: number;
  maxElements?: number;
}

export interface CompareOptions extends InspectOptions {
  viewportA?: { width: number; height: number };
  viewportB?: { width: number; height: number };
}

type PlaywrightModule = {
  chromium: {
    launch(options?: Record<string, unknown>): Promise<any>;
  };
};

let cachedPlaywright: PlaywrightModule | null = null;

export async function loadPlaywright(): Promise<PlaywrightModule> {
  if (cachedPlaywright) return cachedPlaywright;

  const candidates: string[] = [];
  if (process.env.CDP_PLAYWRIGHT_PATH) {
    candidates.push(resolve(process.env.CDP_PLAYWRIGHT_PATH));
  }
  candidates.push(
    resolve(import.meta.dir, "../../../studio/node_modules/playwright/index.mjs"),
    resolve(process.cwd(), "studio/node_modules/playwright/index.mjs"),
  );

  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      const mod = (await import(pathToFileURL(candidate).href)) as PlaywrightModule;
      if (mod && mod.chromium) {
        cachedPlaywright = mod;
        return mod;
      }
    }
  }

  const fallback = (await import("playwright")) as PlaywrightModule;
  if (!fallback || !fallback.chromium) {
    throw new Error("Playwright chromium runtime not found. Set CDP_PLAYWRIGHT_PATH or install playwright.");
  }
  cachedPlaywright = fallback;
  return fallback;
}

export function resolveDefaultDbPath(): string {
  if (process.env.CDP_DEBUGGER_DB_PATH) {
    return resolve(process.env.CDP_DEBUGGER_DB_PATH);
  }
  const workspaceRoot = resolve(import.meta.dir, "../../..");
  return join(workspaceRoot, ".omc", "state", "cdp-visual-debugger.sqlite");
}

function validateTargetUrl(rawUrl: string): string {
  const trimmed = String(rawUrl || "").trim();
  if (!trimmed) {
    throw new Error("Target URL is required.");
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`Invalid URL: ${trimmed}`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`Unsupported URL protocol "${parsed.protocol}". Only http: and https: loopback URLs are allowed.`);
  }
  const host = parsed.hostname.toLowerCase();
  if (host !== "127.0.0.1" && host !== "localhost" && host !== "::1" && host !== "[::1]") {
    throw new Error(`Target host "${parsed.hostname}" is not allowed. Only loopback hosts (127.0.0.1, localhost, ::1) are permitted.`);
  }
  return parsed.toString();
}

function makeSnapshotId(prefix: string): string {
  const ts = Date.now().toString(36);
  const rand = Math.random().toString(36).slice(2, 8);
  return `${prefix}-${ts}-${rand}`;
}

export function parseCdpMetrics(metricsList: Array<{ name: string; value: number }>): CdpPerformanceMetrics {
  const raw: Record<string, number> = {};
  for (const item of metricsList || []) {
    if (item && typeof item.name === "string" && typeof item.value === "number") {
      raw[item.name] = item.value;
    }
  }
  return {
    nodes: Math.round(raw.Nodes ?? 0),
    jsHeapUsedSize: Math.round(raw.JSHeapUsedSize ?? 0),
    jsHeapTotalSize: Math.round(raw.JSHeapTotalSize ?? 0),
    layoutCount: Math.round(raw.LayoutCount ?? 0),
    recalcStyleCount: Math.round(raw.RecalcStyleCount ?? 0),
    scriptDuration: Number((raw.ScriptDuration ?? 0).toFixed(6)),
    taskDuration: Number((raw.TaskDuration ?? 0).toFixed(6)),
    documents: Math.round(raw.Documents ?? 0),
    frames: Math.round(raw.Frames ?? 0),
    layoutDuration: Number((raw.LayoutDuration ?? 0).toFixed(6)),
    recalcStyleDuration: Number((raw.RecalcStyleDuration ?? 0).toFixed(6)),
    raw,
  };
}

export class CdpSnapshotStore {
  private readonly db: Database;
  public readonly dbPath: string;

  constructor(dbPath: string = resolveDefaultDbPath()) {
    this.dbPath = resolve(dbPath);
    const parent = dirname(this.dbPath);
    if (!existsSync(parent)) {
      mkdirSync(parent, { recursive: true });
    }
    this.db = new Database(this.dbPath);
    this.db.exec("PRAGMA busy_timeout = 5000;");
    this.db.exec("PRAGMA journal_mode = WAL;");
    this.db.exec("PRAGMA synchronous = NORMAL;");
    this.db.exec("PRAGMA foreign_keys = ON;");
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS cdp_snapshots (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        url TEXT NOT NULL,
        title TEXT NOT NULL,
        created_at TEXT NOT NULL,
        nodes INTEGER NOT NULL DEFAULT 0,
        layout_count INTEGER NOT NULL DEFAULT 0,
        recalc_style_count INTEGER NOT NULL DEFAULT 0,
        js_heap_used INTEGER NOT NULL DEFAULT 0,
        overflow_count INTEGER NOT NULL DEFAULT 0,
        small_hit_count INTEGER NOT NULL DEFAULT 0,
        contrast_risk_count INTEGER NOT NULL DEFAULT 0,
        network_count INTEGER NOT NULL DEFAULT 0,
        error_count INTEGER NOT NULL DEFAULT 0,
        payload_json TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_cdp_snapshots_created ON cdp_snapshots(created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_cdp_snapshots_kind ON cdp_snapshots(kind, created_at DESC);
    `);
  }

  saveInspect(snapshot: CdpInspectSnapshot): void {
    const stmt = this.db.query(`
      INSERT OR REPLACE INTO cdp_snapshots (
        id, kind, url, title, created_at,
        nodes, layout_count, recalc_style_count, js_heap_used,
        overflow_count, small_hit_count, contrast_risk_count,
        network_count, error_count, payload_json
      ) VALUES (
        $id, $kind, $url, $title, $created_at,
        $nodes, $layout_count, $recalc_style_count, $js_heap_used,
        $overflow_count, $small_hit_count, $contrast_risk_count,
        $network_count, $error_count, $payload_json
      )
    `);
    stmt.run({
      $id: snapshot.id,
      $kind: snapshot.kind,
      $url: snapshot.url,
      $title: snapshot.title,
      $created_at: snapshot.createdAt,
      $nodes: snapshot.metrics.nodes,
      $layout_count: snapshot.metrics.layoutCount,
      $recalc_style_count: snapshot.metrics.recalcStyleCount,
      $js_heap_used: snapshot.metrics.jsHeapUsedSize,
      $overflow_count: snapshot.desktop.audit.overflowOffenders,
      $small_hit_count: snapshot.desktop.audit.smallHitTargets,
      $contrast_risk_count: snapshot.desktop.audit.lowContrastRisks,
      $network_count: snapshot.networkRequests.length,
      $error_count: snapshot.consoleErrors.length + snapshot.pageErrors.length,
      $payload_json: JSON.stringify(snapshot),
    });
  }

  saveCompare(report: StateComparisonReport): void {
    const stmt = this.db.query(`
      INSERT OR REPLACE INTO cdp_snapshots (
        id, kind, url, title, created_at,
        nodes, layout_count, recalc_style_count, js_heap_used,
        overflow_count, small_hit_count, contrast_risk_count,
        network_count, error_count, payload_json
      ) VALUES (
        $id, $kind, $url, $title, $created_at,
        $nodes, $layout_count, $recalc_style_count, $js_heap_used,
        $overflow_count, $small_hit_count, $contrast_risk_count,
        $network_count, $error_count, $payload_json
      )
    `);
    stmt.run({
      $id: report.id,
      $kind: report.kind,
      $url: `${report.urlA} -> ${report.urlB}`,
      $title: `Compare (${report.layoutShifts.length} shifts)`,
      $created_at: report.createdAt,
      $nodes: report.metricsB.nodes,
      $layout_count: report.metricsB.layoutCount,
      $recalc_style_count: report.metricsB.recalcStyleCount,
      $js_heap_used: report.metricsB.jsHeapUsedSize,
      $overflow_count: Math.max(0, report.deltas.overflowOffenders),
      $small_hit_count: Math.max(0, report.deltas.smallHitTargets),
      $contrast_risk_count: Math.max(0, report.deltas.lowContrastRisks),
      $network_count: 0,
      $error_count: 0,
      $payload_json: JSON.stringify(report),
    });
  }

  saveTrace(report: InteractionTraceReport): void {
    const stmt = this.db.query(`
      INSERT OR REPLACE INTO cdp_snapshots (
        id, kind, url, title, created_at,
        nodes, layout_count, recalc_style_count, js_heap_used,
        overflow_count, small_hit_count, contrast_risk_count,
        network_count, error_count, payload_json
      ) VALUES (
        $id, $kind, $url, $title, $created_at,
        $nodes, $layout_count, $recalc_style_count, $js_heap_used,
        $overflow_count, $small_hit_count, $contrast_risk_count,
        $network_count, $error_count, $payload_json
      )
    `);
    stmt.run({
      $id: report.id,
      $kind: report.kind,
      $url: report.url,
      $title: `Trace click(${report.clickSelector})`,
      $created_at: report.createdAt,
      $nodes: report.afterMetrics.nodes,
      $layout_count: report.afterMetrics.layoutCount,
      $recalc_style_count: report.afterMetrics.recalcStyleCount,
      $js_heap_used: report.afterMetrics.jsHeapUsedSize,
      $overflow_count: 0,
      $small_hit_count: 0,
      $contrast_risk_count: 0,
      $network_count: 0,
      $error_count: report.clickError ? 1 : 0,
      $payload_json: JSON.stringify(report),
    });
  }

  listSnapshots(limit = 30, kind?: string): SnapshotListItem[] {
    const safeLimit = Math.max(1, Math.min(200, Math.floor(limit)));
    const rows = kind
      ? (this.db
          .query(
            `SELECT id, kind, url, title, created_at, nodes, layout_count, recalc_style_count,
                    js_heap_used, overflow_count, small_hit_count, contrast_risk_count,
                    network_count, error_count
             FROM cdp_snapshots
             WHERE kind = $kind
             ORDER BY created_at DESC
             LIMIT $limit`,
          )
          .all({ $kind: kind, $limit: safeLimit }) as Array<Record<string, unknown>>)
      : (this.db
          .query(
            `SELECT id, kind, url, title, created_at, nodes, layout_count, recalc_style_count,
                    js_heap_used, overflow_count, small_hit_count, contrast_risk_count,
                    network_count, error_count
             FROM cdp_snapshots
             ORDER BY created_at DESC
             LIMIT $limit`,
          )
          .all({ $limit: safeLimit }) as Array<Record<string, unknown>>);

    return rows.map((r) => ({
      id: String(r.id),
      kind: String(r.kind),
      url: String(r.url),
      title: String(r.title),
      createdAt: String(r.created_at),
      nodes: Number(r.nodes),
      layoutCount: Number(r.layout_count),
      recalcStyleCount: Number(r.recalc_style_count),
      jsHeapUsed: Number(r.js_heap_used),
      overflowCount: Number(r.overflow_count),
      smallHitCount: Number(r.small_hit_count),
      contrastRiskCount: Number(r.contrast_risk_count),
      networkCount: Number(r.network_count),
      errorCount: Number(r.error_count),
    }));
  }

  getSnapshot<T = CdpInspectSnapshot | StateComparisonReport | InteractionTraceReport>(id: string): T | null {
    const row = this.db
      .query("SELECT payload_json FROM cdp_snapshots WHERE id = $id")
      .get({ $id: id }) as { payload_json?: string } | null;
    if (!row || typeof row.payload_json !== "string") return null;
    return JSON.parse(row.payload_json) as T;
  }

  close(): void {
    this.db.close();
  }
}

async function runInPageXRayAudit(page: any, maxElements = 140): Promise<{ boxes: XRayElementBox[]; audit: XRayAuditSummary }> {
  return await page.evaluate((limit: number) => {
    function parseRgba(colorStr: string): [number, number, number, number] | null {
      const m = /rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)/i.exec(colorStr || "");
      if (!m) return null;
      return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])];
    }

    function relLuminance(r: number, g: number, b: number): number {
      const toLin = (c: number) => {
        const s = c / 255;
        return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
      };
      return 0.2126 * toLin(r) + 0.7152 * toLin(g) + 0.0722 * toLin(b);
    }

    function contrast(fg: [number, number, number], bg: [number, number, number]): number {
      const l1 = relLuminance(fg[0], fg[1], fg[2]);
      const l2 = relLuminance(bg[0], bg[1], bg[2]);
      const lighter = Math.max(l1, l2);
      const darker = Math.min(l1, l2);
      return Number(((lighter + 0.05) / (darker + 0.05)).toFixed(2));
    }

    function effectiveBg(el: Element): [number, number, number, number] {
      let cur: Element | null = el;
      while (cur) {
        const bg = parseRgba(getComputedStyle(cur).backgroundColor);
        if (bg && bg[3] > 0.05) return bg;
        cur = cur.parentElement;
      }
      return [255, 255, 255, 1];
    }

    function cssSelector(el: Element): string {
      if (el.id) return `#${el.id}`;
      const parts: string[] = [];
      let cur: Element | null = el;
      let depth = 0;
      while (cur && cur.nodeType === 1 && depth < 4) {
        let seg = cur.tagName.toLowerCase();
        if (cur.id) {
          parts.unshift(`#${cur.id}`);
          break;
        }
        const dt = cur.getAttribute("data-testid") || cur.getAttribute("aria-label");
        if (dt && dt.length <= 28) {
          seg += `[${cur.hasAttribute("data-testid") ? "data-testid" : "aria-label"}="${dt.replace(/"/g, "")}"]`;
        } else if (cur.classList && cur.classList.length > 0) {
          seg += "." + Array.from(cur.classList).slice(0, 2).join(".");
        } else if (cur.parentElement) {
          const sibs = Array.from(cur.parentElement.children).filter((c) => c.tagName === cur!.tagName);
          if (sibs.length > 1) {
            seg += `:nth-of-type(${sibs.indexOf(cur) + 1})`;
          }
        }
        parts.unshift(seg);
        cur = cur.parentElement;
        depth++;
      }
      return parts.join(" > ");
    }

    const INTERACTIVE_TAGS = new Set(["BUTTON", "A", "INPUT", "SELECT", "TEXTAREA", "SUMMARY"]);
    const all = Array.from(document.querySelectorAll("body *"));
    const boxes: XRayElementBox[] = [];
    const stackingSet = new Set<number>([0]);
    const vw = window.innerWidth;

    let flexGridContainers = 0;
    let overflowOffenders = 0;
    let clippedElements = 0;
    let smallHitTargets = 0;
    let lowContrastRisks = 0;
    let interactiveCount = 0;

    for (const el of all) {
      if (boxes.length >= limit) break;
      const style = getComputedStyle(el);
      if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0) continue;
      const rect = el.getBoundingClientRect();
      if (rect.width < 1 || rect.height < 1) continue;

      const zParsed = style.zIndex === "auto" ? 0 : Number.parseInt(style.zIndex, 10) || 0;
      stackingSet.add(zParsed);

      const isFlexOrGrid = style.display.includes("flex") || style.display.includes("grid");
      if (isFlexOrGrid) flexGridContainers++;

      const role = el.getAttribute("role") || "";
      const tabIndex = el.getAttribute("tabindex");
      const isInteractive =
        INTERACTIVE_TAGS.has(el.tagName) ||
        role === "button" ||
        role === "link" ||
        role === "tab" ||
        (tabIndex !== null && Number(tabIndex) >= 0);

      if (isInteractive) interactiveCount++;

      const scrollOverX = el.scrollWidth > el.clientWidth + 1;
      const scrollOverY = el.scrollHeight > el.clientHeight + 1;
      const viewportOverX = rect.right > vw + 1;
      const overflowX = scrollOverX || viewportOverX;
      const overflowY = scrollOverY && (style.overflowY === "hidden" || style.overflowY === "clip");
      const clipped =
        ((style.overflowX === "hidden" || style.overflowX === "clip") && scrollOverX) ||
        ((style.overflowY === "hidden" || style.overflowY === "clip") && scrollOverY);

      if (overflowX) overflowOffenders++;
      if (clipped) clippedElements++;

      const smallHitTarget = isInteractive && (rect.width < 24 || rect.height < 24);
      if (smallHitTarget) smallHitTargets++;

      // Direct text node check for contrast risk
      let directText = "";
      for (const n of Array.from(el.childNodes)) {
        if (n.nodeType === 3 && n.textContent && n.textContent.trim()) {
          directText += n.textContent.trim() + " ";
        }
      }
      directText = directText.trim();

      let contrastRatio: number | null = null;
      let lowContrast = false;
      const fgRgba = parseRgba(style.color);
      const bgRgba = effectiveBg(el);
      if (directText.length > 0 && fgRgba && bgRgba) {
        contrastRatio = contrast([fgRgba[0], fgRgba[1], fgRgba[2]], [bgRgba[0], bgRgba[1], bgRgba[2]]);
        const fontSize = Number.parseFloat(style.fontSize) || 14;
        const threshold = fontSize >= 18.66 ? 3.0 : 4.5;
        lowContrast = contrastRatio < threshold;
        if (lowContrast) lowContrastRisks++;
      }

      boxes.push({
        id: boxes.length + 1,
        tag: el.tagName.toLowerCase(),
        role,
        selector: cssSelector(el),
        text: (directText || (el.textContent || "").trim()).slice(0, 64),
        x: Math.round(rect.left),
        y: Math.round(rect.top),
        width: Math.round(rect.width),
        height: Math.round(rect.height),
        zIndex: zParsed,
        display: style.display,
        position: style.position,
        isFlexOrGrid,
        isInteractive,
        overflowX,
        overflowY,
        clipped,
        smallHitTarget,
        lowContrast,
        contrastRatio,
        color: style.color,
        backgroundColor: `rgba(${bgRgba[0]}, ${bgRgba[1]}, ${bgRgba[2]}, ${bgRgba[3]})`,
      });
    }

    const stackingLayers = Array.from(stackingSet).sort((a, b) => a - b);
    return {
      boxes,
      audit: {
        totalInspected: boxes.length,
        flexGridContainers,
        stackingLayers,
        maxZIndex: stackingLayers.length > 0 ? stackingLayers[stackingLayers.length - 1] : 0,
        overflowOffenders,
        clippedElements,
        smallHitTargets,
        lowContrastRisks,
        interactiveCount,
      },
    };
  }, maxElements);
}

async function launchChromeBrowser() {
  const { chromium } = await loadPlaywright();
  return chromium.launch({
    channel: "chrome",
    headless: true,
    args: ["--no-first-run", "--disable-background-networking", "--disable-default-apps"],
  });
}

async function navigateResilient(page: any, url: string, waitUntil: "load" | "domcontentloaded" | "networkidle", timeoutMs: number) {
  try {
    await page.goto(url, { waitUntil, timeout: timeoutMs });
  } catch (err) {
    if (waitUntil === "networkidle") {
      await page.goto(url, { waitUntil: "load", timeout: timeoutMs });
    } else {
      throw err;
    }
  }
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
}

export async function cdpInspectUrl(rawUrl: string, options: InspectOptions = {}): Promise<CdpInspectSnapshot> {
  const url = validateTargetUrl(rawUrl);
  const desktopSize = options.desktopViewport ?? { width: 1280, height: 800 };
  const compactSize = options.compactViewport ?? { width: 420, height: 720 };
  const timeoutMs = options.timeoutMs ?? 20000;
  const waitUntil = options.waitUntil ?? "networkidle";
  const maxElements = options.maxElements ?? 140;

  const browser = await launchChromeBrowser();
  const networkMap = new Map<string, { startTs: number; record: NetworkEventRecord }>();
  const consoleErrors: ConsoleEventRecord[] = [];
  const pageErrors: string[] = [];

  try {
    const context = await browser.newContext({ viewport: desktopSize, deviceScaleFactor: 1 });
    const page = await context.newPage();
    const cdp = await context.newCDPSession(page);

    await cdp.send("DOM.enable");
    await cdp.send("CSS.enable");
    await cdp.send("Performance.enable");
    await cdp.send("Network.enable");
    await cdp.send("Runtime.enable");
    await cdp.send("Page.enable");
    await cdp.send("Log.enable");

    cdp.on("Network.requestWillBeSent", (evt: any) => {
      networkMap.set(evt.requestId, {
        startTs: typeof evt.timestamp === "number" ? evt.timestamp : performance.now() / 1000,
        record: {
          requestId: String(evt.requestId),
          url: String(evt.request?.url || ""),
          method: String(evt.request?.method || "GET"),
          resourceType: String(evt.type || "Other"),
          status: null,
          mimeType: "",
          durationMs: 0,
          encodedDataLength: 0,
          failed: false,
        },
      });
    });

    cdp.on("Network.responseReceived", (evt: any) => {
      const entry = networkMap.get(evt.requestId);
      if (entry) {
        entry.record.status = typeof evt.response?.status === "number" ? evt.response.status : null;
        entry.record.mimeType = String(evt.response?.mimeType || "");
      }
    });

    cdp.on("Network.loadingFinished", (evt: any) => {
      const entry = networkMap.get(evt.requestId);
      if (entry) {
        const endTs = typeof evt.timestamp === "number" ? evt.timestamp : entry.startTs;
        entry.record.durationMs = Math.max(0, Number(((endTs - entry.startTs) * 1000).toFixed(2)));
        entry.record.encodedDataLength = Math.round(evt.encodedDataLength || 0);
      }
    });

    cdp.on("Network.loadingFailed", (evt: any) => {
      const entry = networkMap.get(evt.requestId);
      if (entry) {
        const endTs = typeof evt.timestamp === "number" ? evt.timestamp : entry.startTs;
        entry.record.durationMs = Math.max(0, Number(((endTs - entry.startTs) * 1000).toFixed(2)));
        entry.record.failed = true;
        entry.record.errorText = String(evt.errorText || "Network error");
      }
    });

    cdp.on("Runtime.consoleAPICalled", (evt: any) => {
      if (evt.type === "error" || evt.type === "warning") {
        const text = (evt.args || [])
          .map((a: any) => a.value ?? a.description ?? a.type ?? "")
          .join(" ")
          .trim();
        consoleErrors.push({
          level: String(evt.type),
          text,
          source: "console",
          lineNumber: evt.stackTrace?.callFrames?.[0]?.lineNumber ?? null,
          timestamp: new Date().toISOString(),
        });
      }
    });

    cdp.on("Runtime.exceptionThrown", (evt: any) => {
      const detail = evt.exceptionDetails;
      const msg = detail?.exception?.description || detail?.text || "Uncaught runtime exception";
      consoleErrors.push({
        level: "exception",
        text: String(msg),
        source: String(detail?.url || "runtime"),
        lineNumber: typeof detail?.lineNumber === "number" ? detail.lineNumber : null,
        timestamp: new Date().toISOString(),
      });
    });

    cdp.on("Log.entryAdded", (evt: any) => {
      if (evt.entry && (evt.entry.level === "error" || evt.entry.level === "warning")) {
        consoleErrors.push({
          level: String(evt.entry.level),
          text: String(evt.entry.text || ""),
          source: String(evt.entry.source || "browser"),
          lineNumber: typeof evt.entry.lineNumber === "number" ? evt.entry.lineNumber : null,
          timestamp: new Date().toISOString(),
        });
      }
    });

    page.on("pageerror", (err: Error) => {
      pageErrors.push(err.message || String(err));
    });

    await navigateResilient(page, url, waitUntil, timeoutMs);

    const title = await page.title();
    const metricsRes = await cdp.send("Performance.getMetrics");
    const metrics = parseCdpMetrics(metricsRes.metrics);

    const desktopAudit = await runInPageXRayAudit(page, maxElements);
    const desktopShot = await cdp.send("Page.captureScreenshot", { format: "png" });
    const desktopBase64 = String(desktopShot.data || "");

    const desktop: ViewportCapture = {
      label: "desktop",
      width: desktopSize.width,
      height: desktopSize.height,
      screenshotBase64: desktopBase64,
      screenshotBytes: Buffer.from(desktopBase64, "base64").byteLength,
      xRayBoxes: desktopAudit.boxes,
      audit: desktopAudit.audit,
    };

    let compact: ViewportCapture | null = null;
    if (options.includeCompact !== false) {
      await cdp.send("Emulation.setDeviceMetricsOverride", {
        width: compactSize.width,
        height: compactSize.height,
        deviceScaleFactor: 1,
        mobile: true,
      });
      await page.setViewportSize(compactSize);
      await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));

      const compactAudit = await runInPageXRayAudit(page, maxElements);
      const compactShot = await cdp.send("Page.captureScreenshot", { format: "png" });
      const compactBase64 = String(compactShot.data || "");

      compact = {
        label: "compact",
        width: compactSize.width,
        height: compactSize.height,
        screenshotBase64: compactBase64,
        screenshotBytes: Buffer.from(compactBase64, "base64").byteLength,
        xRayBoxes: compactAudit.boxes,
        audit: compactAudit.audit,
      };
    }

    const networkRequests = Array.from(networkMap.values()).map((v) => v.record);
    const snapshot: CdpInspectSnapshot = {
      id: makeSnapshotId("xray"),
      kind: "inspect",
      url,
      title: title || url,
      createdAt: new Date().toISOString(),
      metrics,
      desktop,
      compact,
      networkRequests,
      consoleErrors,
      pageErrors,
      summary: `CDP X-Ray ${url} | Nodes=${metrics.nodes} Layout=${metrics.layoutCount} Style=${metrics.recalcStyleCount} Heap=${(metrics.jsHeapUsedSize / 1048576).toFixed(2)}MB | Boxes=${desktop.xRayBoxes.length} Overflow=${desktop.audit.overflowOffenders} SmallHits=${desktop.audit.smallHitTargets} ContrastRisks=${desktop.audit.lowContrastRisks} Errors=${consoleErrors.length + pageErrors.length}`,
    };

    if (options.persist !== false) {
      const store = new CdpSnapshotStore(options.dbPath);
      try {
        store.saveInspect(snapshot);
      } finally {
        store.close();
      }
    }

    return snapshot;
  } finally {
    await browser.close();
  }
}

export async function cdpCompareStates(
  rawUrlA: string,
  rawUrlB: string,
  options: CompareOptions = {},
): Promise<StateComparisonReport> {
  const urlA = validateTargetUrl(rawUrlA);
  const urlB = validateTargetUrl(rawUrlB);

  const snapA = await cdpInspectUrl(urlA, {
    ...options,
    desktopViewport: options.viewportA ?? options.desktopViewport ?? { width: 1280, height: 800 },
    includeCompact: false,
  });

  const snapB = await cdpInspectUrl(urlB, {
    ...options,
    desktopViewport: options.viewportB ?? options.desktopViewport ?? { width: 1280, height: 800 },
    includeCompact: false,
  });

  const mapA = new Map<string, XRayElementBox>();
  for (const box of snapA.desktop.xRayBoxes) {
    if (!mapA.has(box.selector)) mapA.set(box.selector, box);
  }

  const layoutShifts: LayoutShiftEntry[] = [];
  for (const boxB of snapB.desktop.xRayBoxes) {
    const boxA = mapA.get(boxB.selector);
    if (!boxA) continue;
    const dx = boxB.x - boxA.x;
    const dy = boxB.y - boxA.y;
    const dWidth = boxB.width - boxA.width;
    const dHeight = boxB.height - boxA.height;
    const shiftMagnitude = Number((Math.hypot(dx, dy) + Math.hypot(dWidth, dHeight)).toFixed(2));
    if (shiftMagnitude > 0) {
      layoutShifts.push({
        selector: boxB.selector,
        dx,
        dy,
        dWidth,
        dHeight,
        shiftMagnitude,
      });
    }
  }
  layoutShifts.sort((a, b) => b.shiftMagnitude - a.shiftMagnitude);

  const deltas = {
    nodes: snapB.metrics.nodes - snapA.metrics.nodes,
    layoutCount: snapB.metrics.layoutCount - snapA.metrics.layoutCount,
    recalcStyleCount: snapB.metrics.recalcStyleCount - snapA.metrics.recalcStyleCount,
    jsHeapUsedSize: snapB.metrics.jsHeapUsedSize - snapA.metrics.jsHeapUsedSize,
    scriptDuration: Number((snapB.metrics.scriptDuration - snapA.metrics.scriptDuration).toFixed(6)),
    taskDuration: Number((snapB.metrics.taskDuration - snapA.metrics.taskDuration).toFixed(6)),
    overflowOffenders: snapB.desktop.audit.overflowOffenders - snapA.desktop.audit.overflowOffenders,
    smallHitTargets: snapB.desktop.audit.smallHitTargets - snapA.desktop.audit.smallHitTargets,
    lowContrastRisks: snapB.desktop.audit.lowContrastRisks - snapA.desktop.audit.lowContrastRisks,
  };

  const report: StateComparisonReport = {
    id: makeSnapshotId("cmp"),
    kind: "compare",
    urlA,
    urlB,
    createdAt: new Date().toISOString(),
    snapshotAId: snapA.id,
    snapshotBId: snapB.id,
    metricsA: snapA.metrics,
    metricsB: snapB.metrics,
    deltas,
    layoutShifts: layoutShifts.slice(0, 50),
    screenshotABase64: snapA.desktop.screenshotBase64,
    screenshotBBase64: snapB.desktop.screenshotBase64,
    summary: `CDP State Diff | dNodes=${deltas.nodes} dLayout=${deltas.layoutCount} dHeap=${(deltas.jsHeapUsedSize / 1024).toFixed(1)}KB dOverflow=${deltas.overflowOffenders} LayoutShifts=${layoutShifts.length}`,
  };

  if (options.persist !== false) {
    const store = new CdpSnapshotStore(options.dbPath);
    try {
      store.saveCompare(report);
    } finally {
      store.close();
    }
  }

  return report;
}

export async function cdpTraceInteraction(
  rawUrl: string,
  clickSelector: string,
  options: TraceOptions = {},
): Promise<InteractionTraceReport> {
  const url = validateTargetUrl(rawUrl);
  const selector = String(clickSelector || "").trim();
  if (!selector) {
    throw new Error("clickSelector is required.");
  }

  const viewport = options.viewport ?? { width: 1280, height: 800 };
  const timeoutMs = options.timeoutMs ?? 20000;
  const settleMs = options.settleMs ?? 220;
  const maxElements = options.maxElements ?? 140;

  const browser = await launchChromeBrowser();
  try {
    const context = await browser.newContext({ viewport, deviceScaleFactor: 1 });
    const page = await context.newPage();
    const cdp = await context.newCDPSession(page);

    await cdp.send("DOM.enable");
    await cdp.send("CSS.enable");
    await cdp.send("Performance.enable");
    await cdp.send("Runtime.enable");
    await cdp.send("Page.enable");

    await navigateResilient(page, url, "networkidle", timeoutMs);

    const beforeMetricsRes = await cdp.send("Performance.getMetrics");
    const beforeMetrics = parseCdpMetrics(beforeMetricsRes.metrics);
    const beforeShot = await cdp.send("Page.captureScreenshot", { format: "png" });
    const beforeXRay = await runInPageXRayAudit(page, maxElements);

    // Install real in-page MutationObserver prior to clicking
    await page.evaluate(() => {
      const started = performance.now();
      const records: Array<Record<string, unknown>> = [];

      function shortSel(node: Node | null): string {
        if (!node || node.nodeType !== 1) return node?.nodeName?.toLowerCase() || "#text";
        const el = node as Element;
        if (el.id) return `#${el.id}`;
        const cls = el.classList && el.classList.length ? "." + Array.from(el.classList).slice(0, 2).join(".") : "";
        return `${el.tagName.toLowerCase()}${cls}`;
      }

      const observer = new MutationObserver((list) => {
        for (const m of list) {
          if (records.length >= 250) break;
          const targetEl = m.target.nodeType === 1 ? (m.target as Element) : null;
          records.push({
            type: m.type,
            targetSelector: shortSel(m.target),
            attributeName: m.attributeName || null,
            oldValue: m.oldValue !== null ? String(m.oldValue).slice(0, 120) : null,
            newValue:
              m.type === "attributes" && targetEl && m.attributeName
                ? String(targetEl.getAttribute(m.attributeName) ?? "").slice(0, 120)
                : m.type === "characterData"
                  ? String(m.target.textContent ?? "").slice(0, 120)
                  : null,
            addedNodes: m.addedNodes ? m.addedNodes.length : 0,
            removedNodes: m.removedNodes ? m.removedNodes.length : 0,
            timestampMs: Number((performance.now() - started).toFixed(2)),
          });
        }
      });

      observer.observe(document.documentElement, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeOldValue: true,
        characterData: true,
        characterDataOldValue: true,
      });

      (window as any).__cdpMutationTrace = { observer, records };
    });

    let clicked = false;
    let clickError: string | undefined;
    try {
      await page.locator(selector).first().click({ timeout: Math.min(timeoutMs, 8000) });
      clicked = true;
    } catch (err) {
      clickError = err instanceof Error ? err.message : String(err);
    }

    await page.waitForTimeout(settleMs);
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));

    const mutations = (await page.evaluate(() => {
      const holder = (window as any).__cdpMutationTrace;
      if (!holder) return [];
      holder.observer.disconnect();
      return holder.records;
    })) as MutationRecordEntry[];

    const afterMetricsRes = await cdp.send("Performance.getMetrics");
    const afterMetrics = parseCdpMetrics(afterMetricsRes.metrics);
    const afterShot = await cdp.send("Page.captureScreenshot", { format: "png" });
    const afterXRay = await runInPageXRayAudit(page, maxElements);

    const mutationSummary = {
      total: mutations.length,
      childList: mutations.filter((m) => m.type === "childList").length,
      attributes: mutations.filter((m) => m.type === "attributes").length,
      characterData: mutations.filter((m) => m.type === "characterData").length,
      addedNodes: mutations.reduce((acc, m) => acc + (m.addedNodes || 0), 0),
      removedNodes: mutations.reduce((acc, m) => acc + (m.removedNodes || 0), 0),
    };

    const metricDeltas = {
      nodes: afterMetrics.nodes - beforeMetrics.nodes,
      layoutCount: afterMetrics.layoutCount - beforeMetrics.layoutCount,
      recalcStyleCount: afterMetrics.recalcStyleCount - beforeMetrics.recalcStyleCount,
      jsHeapUsedSize: afterMetrics.jsHeapUsedSize - beforeMetrics.jsHeapUsedSize,
      scriptDuration: Number((afterMetrics.scriptDuration - beforeMetrics.scriptDuration).toFixed(6)),
      taskDuration: Number((afterMetrics.taskDuration - beforeMetrics.taskDuration).toFixed(6)),
    };

    const report: InteractionTraceReport = {
      id: makeSnapshotId("trace"),
      kind: "trace",
      url,
      clickSelector: selector,
      createdAt: new Date().toISOString(),
      clicked,
      clickError,
      beforeMetrics,
      afterMetrics,
      metricDeltas,
      mutations,
      mutationSummary,
      beforeScreenshotBase64: String(beforeShot.data || ""),
      afterScreenshotBase64: String(afterShot.data || ""),
      beforeXRayBoxes: beforeXRay.boxes,
      afterXRayBoxes: afterXRay.boxes,
      summary: `CDP Trace click(${selector}) | clicked=${clicked} mutations=${mutationSummary.total} (+${mutationSummary.addedNodes}/-${mutationSummary.removedNodes}) dLayout=${metricDeltas.layoutCount} dStyle=${metricDeltas.recalcStyleCount} dNodes=${metricDeltas.nodes}`,
    };

    if (options.persist !== false) {
      const store = new CdpSnapshotStore(options.dbPath);
      try {
        store.saveTrace(report);
      } finally {
        store.close();
      }
    }

    return report;
  } finally {
    await browser.close();
  }
}

export function exportOverlayHtml(
  snapshotId: string,
  options: { dbPath?: string; outputPath?: string } = {},
): { snapshotId: string; html: string; bytes: number; outputPath?: string } {
  const store = new CdpSnapshotStore(options.dbPath);
  let snapshot: unknown;
  let allSnapshots: SnapshotListItem[];
  try {
    snapshot = store.getSnapshot(snapshotId);
    allSnapshots = store.listSnapshots(25);
  } finally {
    store.close();
  }

  if (!snapshot) {
    throw new Error(`Snapshot "${snapshotId}" not found in SQLite WAL store.`);
  }

  const templatePath = resolve(import.meta.dir, "../ui/debugger-cockpit.html");
  if (!existsSync(templatePath)) {
    throw new Error(`Debugger UI template missing at ${templatePath}`);
  }

  const template = readFileSync(templatePath, "utf8");
  const bootstrapPayload = JSON.stringify({ active: snapshot, history: allSnapshots }).replace(/<\/script/gi, "<\\/script");
  const scriptTag = `<script id="cdp-bootstrap-data" type="application/json">${bootstrapPayload}</script>`;
  const html = template.includes("<!--CDP_BOOTSTRAP_SLOT-->")
    ? template.replace("<!--CDP_BOOTSTRAP_SLOT-->", scriptTag)
    : template.replace("</body>", `${scriptTag}\n</body>`);

  let writtenPath: string | undefined;
  if (options.outputPath) {
    writtenPath = resolve(options.outputPath);
    const dir = dirname(writtenPath);
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
    writeFileSync(writtenPath, html, "utf8");
  }

  return {
    snapshotId,
    html,
    bytes: Buffer.byteLength(html, "utf8"),
    outputPath: writtenPath,
  };
}
