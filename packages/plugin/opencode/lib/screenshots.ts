import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { BridgeConfig, CaptureMode } from "./config.ts";

export interface CaptureRequest {
  mode: CaptureMode;
  url: string;
  outPath: string;
  config: BridgeConfig;
}

export interface CaptureResult {
  method: string;
  targetUrl: string;
  bytes: number;
  extraFiles: string[];
}

export type CaptureFn = (request: CaptureRequest) => Promise<CaptureResult>;

function findChrome(explicit: string): string | null {
  const candidates = [
    explicit,
    process.env.CHROME_PATH || "",
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
  ].filter(Boolean);
  for (const c of candidates) {
    try {
      if (fs.existsSync(c)) return c;
    } catch {}
  }
  return null;
}

async function loadPlaywright(): Promise<any | null> {
  for (const candidate of ["playwright", "playwright-core"]) {
    try {
      return await import(candidate);
    } catch {
      // try next provider
    }
  }
  return null;
}

async function captureWithPlaywright(url: string, outPath: string, config: BridgeConfig): Promise<boolean> {
  const pw = await loadPlaywright();
  if (!pw?.chromium) return false;
  let browser: any = null;
  try {
    browser = await pw.chromium.launch({
      channel: fs.existsSync("C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe") ? "chrome" : undefined,
      headless: true,
      args: ["--hide-scrollbars", "--disable-gpu"],
    });
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 960 }, deviceScaleFactor: 1 });
    const page = await ctx.newPage();
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: Math.min(config.commandTimeoutMs, 15000) });
    await page.waitForTimeout(600);
    await page.screenshot({ path: outPath, fullPage: false });
    await browser.close();
    browser = null;
    return fs.existsSync(outPath);
  } catch {
    try {
      await browser?.close();
    } catch {}
    return false;
  }
}

/** Async process runner with hard timeout + process-tree kill; keeps /health responsive during captures. */
async function runCaptureProcess(cmd: string, args: string[], timeoutMs: number): Promise<void> {
  try {
    const proc = Bun.spawn({
      cmd: [cmd, ...args],
      stdin: "ignore",
      stdout: "ignore",
      stderr: "ignore",
      windowsHide: true,
    });
    let timer: ReturnType<typeof setTimeout> | null = null;
    const timeoutPromise = new Promise<void>((resolve) => {
      timer = setTimeout(() => {
        try {
          if (process.platform === "win32") {
            Bun.spawn({ cmd: ["taskkill", "/PID", String(proc.pid), "/T", "/F"], stdin: "ignore", stdout: "ignore", stderr: "ignore", windowsHide: true });
          } else {
            try {
              process.kill(-proc.pid, "SIGKILL");
            } catch {
              proc.kill();
            }
          }
        } catch {}
        resolve();
      }, timeoutMs);
    });
    try {
      await Promise.race([proc.exited.then(() => undefined), timeoutPromise]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  } catch {}
}

async function captureWithChromeCli(url: string, outPath: string, config: BridgeConfig): Promise<boolean> {
  const chrome = findChrome(config.chromePath);
  if (!chrome) return false;
  const profileDir = path.join(os.tmpdir(), `moore-shot-${process.pid}-${Date.now()}`);
  try {
    fs.mkdirSync(profileDir, { recursive: true });
  } catch {}
  const args = [
    "--headless=new",
    "--disable-gpu",
    "--hide-scrollbars",
    "--no-first-run",
    "--no-default-browser-check",
    `--user-data-dir=${profileDir}`,
    `--window-size=1440,960`,
    `--screenshot=${outPath}`,
    url,
  ];
  await runCaptureProcess(chrome, args, config.commandTimeoutMs);
  try {
    fs.rmSync(profileDir, { recursive: true, force: true });
  } catch {}
  return fs.existsSync(outPath) && fs.statSync(outPath).size > 0;
}

/**
 * Capture a screenshot of the Moore Automaton UI (default) via Playwright or Chrome headless CLI.
 */
export const captureScreenshot: CaptureFn = async (request) => {
  const { mode, url, outPath, config } = request;
  if (config.screenshotsDisabled) {
    throw new Error("screenshot capture disabled (MOORE_SCREENSHOTS_DISABLED)");
  }
  if (mode === "desktop") {
    throw new Error("desktop screenshot capture is not permitted");
  }
  fs.mkdirSync(path.dirname(outPath), { recursive: true });
  const extraFiles: string[] = [];

  let method = "";
  const targetUrl = url;
  if (await captureWithPlaywright(url, outPath, config)) method = "playwright";
  else if (await captureWithChromeCli(url, outPath, config)) method = "chrome-headless-cli";
  else throw new Error(`page screenshot failed for ${url}`);

  return { method, targetUrl, bytes: fs.statSync(outPath).size, extraFiles };
};
