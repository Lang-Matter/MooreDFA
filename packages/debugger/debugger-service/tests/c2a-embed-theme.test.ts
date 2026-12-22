import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const BOOTSTRAP_SOURCE = readFileSync(join(import.meta.dir, "..", "public", "bootstrap.js"), "utf8");

function runBootstrap(initialTheme: "dark" | "light") {
  const attrs: Record<string, string> = {};
  if (initialTheme === "light") attrs["data-theme"] = "light";
  const store: Record<string, string> = { "dbg-theme": initialTheme };
  let messageHandler: ((ev: unknown) => void) | null = null;
  const windowMock = {
    location: { search: "/?embed=canvas-stage" },
    parent: null as unknown,
    addEventListener(type: string, handler: (ev: unknown) => void) {
      if (type === "message") messageHandler = handler;
    },
    dispatchEvent() {},
  };
  const documentMock = {
    documentElement: {
      setAttribute(key: string, value: string) {
        attrs[key] = value;
      },
      removeAttribute(key: string) {
        delete attrs[key];
      },
    },
  };
  const localStorageMock = {
    getItem(key: string) {
      return store[key] ?? null;
    },
    setItem(key: string, value: string) {
      store[key] = value;
    },
  };
  const CustomEventMock = class {
    constructor(public type: string, public init?: unknown) {}
  };
  new Function("window", "document", "localStorage", "CustomEvent", BOOTSTRAP_SOURCE)(
    windowMock,
    documentMock,
    localStorageMock,
    CustomEventMock,
  );
  return {
    attrs,
    store,
    send(data: unknown, origin = "http://127.0.0.1:4129") {
      if (!messageHandler) throw new Error("message handler was not registered");
      messageHandler({ data, origin, source: windowMock.parent });
    },
  };
}

describe("C2A-02 embed omf:theme message validation", () => {
  test("rejects bogus, missing, numeric and invalid theme payloads without mutating DOM or localStorage", () => {
    const env = runBootstrap("dark");
    env.send({ type: "omf:theme", theme: "bogus-string" });
    env.send({ type: "omf:theme" });
    env.send({ type: "omf:theme", theme: 42 });
    env.send({ type: "omf:theme", theme: { value: "dark" } });
    expect(env.attrs["data-theme"]).toBeUndefined();
    expect(env.store["dbg-theme"]).toBe("dark");
  });

  test("applies valid dark/darcula/light themes only", () => {
    const env = runBootstrap("dark");
    env.send({ type: "omf:theme", theme: "light" });
    expect(env.attrs["data-theme"]).toBe("light");
    expect(env.store["dbg-theme"]).toBe("light");
    env.send({ type: "omf:theme", theme: "darcula" });
    expect(env.attrs["data-theme"]).toBeUndefined();
    expect(env.store["dbg-theme"]).toBe("dark");
  });
});
