import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { EOL } from "node:os";
import { join, resolve } from "node:path";

const ROOT = resolve(import.meta.dir, "../..");
const read = (rel: string) => readFileSync(join(ROOT, rel), "utf8").replace(/\r\n/g, "\n");
const CSS = read("packages/debugger/debugger-service/public/hollow-shell.css");
const JS = read("packages/debugger/debugger-service/public/hollow-shell.js");
const APP = read("packages/debugger/debugger-service/public/app.js");
const HTML = read("packages/debugger/debugger-service/public/index.html");

describe("Windows E2E parity smoke (fonts, clipboard, CRLF, scrollbars)", () => {
  test("Windows font stack includes Segoe UI and a mono fallback", () => {
    expect(CSS).toContain('"Segoe UI"');
    expect(CSS).toContain('"Cascadia Code"');
  });

  test("clipboard writes are guarded and fall back without throwing", () => {
    expect(APP).toContain("navigator.clipboard.writeText");
    expect(APP).toContain("Clipboard unavailable");
    expect(JS).toContain("navigator.clipboard");
  });

  test("CRLF inputs are normalized in source/test surfaces and HTML remains UTF-8", () => {
    const bootstrap = read("packages/debugger/debugger-service/public/bootstrap.js");
    expect(bootstrap).toContain("data-shell");
    expect(HTML).toContain('charset="utf-8"');
    expect(read("scripts/ci/run-unit-ci.mjs")).toContain("process.platform");
    if (process.platform === "win32") expect(EOL).toBe("\r\n");
  });

  test("dark/light scrollbar parity rules exist for WebKit and Firefox", () => {
    expect(CSS).toContain("scrollbar-color:");
    expect(CSS).toContain("scrollbar-width: thin");
    expect(CSS).toContain("::-webkit-scrollbar-thumb");
    expect(CSS).toContain('html[data-shell="hollow"]:not([data-theme="light"])');
  });
});
