import fs from "node:fs";
import path from "node:path";
const { chromium } = await import("../../studio/node_modules/playwright/index.mjs");

const outDir = path.resolve(import.meta.dir, "..", "data", "review-shots");
fs.mkdirSync(outDir, { recursive: true });

const browser = await chromium.launch({ channel: "chrome", headless: true });
const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 } });
const page = await ctx.newPage();

const errors = [];
page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
page.on("pageerror", (e) => errors.push(String(e)));

await page.goto("http://127.0.0.1:4129/", { waitUntil: "networkidle" });
await page.waitForTimeout(500);
await page.screenshot({ path: path.join(outDir, "01-dark-desktop.png") });

const mooreBtn = page.locator("button", { hasText: /Moore/i }).first();
if (await mooreBtn.count()) {
  await mooreBtn.click();
  await page.waitForTimeout(450);
}
await page.screenshot({ path: path.join(outDir, "02-moore-dark.png") });

// Switch to Light Paper mode
const themeBtn = page.locator("[data-testid='btn-theme'], button[aria-label*='theme' i], button:has-text('Theme')").first();
if (await themeBtn.count()) {
  await themeBtn.click();
  await page.waitForTimeout(300);
}
await page.screenshot({ path: path.join(outDir, "03-moore-light-paper.png") });

const desktopOverflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
await page.setViewportSize({ width: 420, height: 720 });
await page.waitForTimeout(300);
const compactOverflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
await page.screenshot({ path: path.join(outDir, "04-compact-420.png") });

await browser.close();
console.log(JSON.stringify({ ok: errors.length === 0, errors, desktopOverflow, compactOverflow, outDir }, null, 2));
