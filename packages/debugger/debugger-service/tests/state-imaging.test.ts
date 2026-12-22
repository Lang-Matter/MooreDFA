import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { startDebuggerServer, type RunningDebuggerServer } from "../server.ts";

let currentAuthHeaders: Record<string, string> = {};

function startTempServer(dbPath: string): RunningDebuggerServer {
  const running = startDebuggerServer({
    port: 0,
    hostname: "127.0.0.1",
    workspaceRoot: join(import.meta.dir, ".."),
    dbPath,
  });
  currentAuthHeaders = { ...running.authHeaders };
  return running;
}

function post(base: string, path: string, body: unknown) {
  return fetch(base + path, {
    method: "POST",
    headers: { "content-type": "application/json", origin: "http://127.0.0.1:4132", ...currentAuthHeaders },
    body: JSON.stringify(body),
  });
}

const BASE_DEFINITION = {
  name: "Structured Moore Machine",
  machineKind: "moore",
  states: [
    { id: "Q1", kind: "initial", output: "0" },
    { id: "Q2", kind: "normal", output: "0" },
    { id: "Q3", kind: "accept", output: "1" },
  ],
  transitions: [
    { from: "Q1", to: "Q2", event: "start" },
    { from: "Q2", to: "Q3", event: "complete" },
  ],
};

describe("Letter H (first) state imaging", () => {
  test("creates content-addressed layered images, dedupes, inspects, exports/imports, and reloads in place or as new", async () => {
    const dir = mkdtempSync(join(tmpdir(), "moore-images-"));
    const running = startTempServer(join(dir, "debugger.sqlite"));
    const base = running.url;
    try {
      const compiled = await post(base, "/api/automaton/compile-definition", BASE_DEFINITION).then((r) => r.json() as Promise<any>);
      const automatonId = compiled.automaton.automatonId as string;
      await post(base, "/api/reverse/dispatch", { verb: "step", origin: "cli", args: { automatonId, event: "start" } });

      const createdRes = await post(base, "/api/images", { automatonId, note: "checkpoint q2" });
      expect(createdRes.status).toBe(201);
      const created = (await createdRes.json()) as any;
      expect(created.ok).toBe(true);
      expect(created.created).toBe(true);
      const image = created.image;
      expect(image.imageId).toMatch(/^img-[0-9a-f]{12}$/);
      expect(image.digest).toMatch(/^sha256:[0-9a-f]{64}$/);
      expect(image.automatonId).toBe(automatonId);
      expect(image.currentState).toBe("Q2");
      expect(image.stepCount).toBe(1);
      expect(image.manifest.layers.map((l: any) => l.kind)).toEqual(["config", "state", "frames"]);
      expect(image.manifest.layers.every((l: any) => l.digest.startsWith("sha256:") && l.sizeBytes > 0)).toBe(true);

      const dupRes = await post(base, "/api/images", { automatonId }).then((r) => r.json() as Promise<any>);
      expect(dupRes.created).toBe(false);
      expect(dupRes.image.imageId).toBe(image.imageId);

      const inspected = await post(base, "/api/images/inspect", { imageId: image.imageId }).then((r) => r.json() as Promise<any>);
      expect(inspected.ok).toBe(true);
      expect(inspected.verified).toBe(true);
      expect(inspected.computedDigest).toBe(image.digest);
      expect(inspected.declaredDigest).toBe(image.digest);
      expect(inspected.layerCount).toBe(3);

      const list = await fetch(base + "/api/images").then((r) => r.json() as Promise<any>);
      expect(list.ok).toBe(true);
      expect(list.images.some((entry: any) => entry.imageId === image.imageId)).toBe(true);

      const exported = await post(base, "/api/images/export", { imageId: image.imageId }).then((r) => r.json() as Promise<any>);
      expect(exported.ok).toBe(true);
      expect(exported.image.digest).toBe(image.digest);
      expect(exported.image.automaton.currentState).toBe("Q2");
      const importedSame = await post(base, "/api/images/import", { image: exported.image }).then((r) => r.json() as Promise<any>);
      expect(importedSame.created).toBe(false);
      expect(importedSame.image.imageId).toBe(image.imageId);

      const tampered = JSON.parse(JSON.stringify(exported.image));
      tampered.automaton.currentState = "Q3";
      const badImport = await post(base, "/api/images/import", { image: tampered });
      expect(badImport.status).toBe(400);
      expect(((await badImport.json()) as any).error).toContain("digest mismatch");

      await post(base, "/api/reverse/dispatch", { verb: "step", origin: "cli", args: { automatonId, event: "complete" } });
      const q3Image = await post(base, "/api/images", { automatonId, note: "q3" }).then((r) => r.json() as Promise<any>);
      expect(q3Image.image.digest).not.toBe(image.digest);
      const configLayerQ2 = image.manifest.layers.find((l: any) => l.kind === "config").digest;
      const configLayerQ3 = q3Image.image.manifest.layers.find((l: any) => l.kind === "config").digest;
      expect(configLayerQ3).toBe(configLayerQ2);
      const stateLayerQ2 = image.manifest.layers.find((l: any) => l.kind === "state").digest;
      const stateLayerQ3 = q3Image.image.manifest.layers.find((l: any) => l.kind === "state").digest;
      expect(stateLayerQ3).not.toBe(stateLayerQ2);

      const reloadInPlace = await post(base, "/api/images/reload", {
        imageId: image.imageId,
        mode: "in-place",
      }).then((r) => r.json() as Promise<any>);
      expect(reloadInPlace.ok).toBe(true);
      expect(reloadInPlace.mode).toBe("in-place");
      expect(reloadInPlace.automaton.automatonId).toBe(automatonId);
      expect(reloadInPlace.automaton.currentState).toBe("Q2");
      expect(reloadInPlace.automaton.stepCount).toBe(1);
      expect(reloadInPlace.automaton.frozen).toBe(false);
      expect(reloadInPlace.framesRestored).toBe(1);
      expect(reloadInPlace.previousAutomaton.currentState).toBe("Q3");
      const stepAfterReload = await post(base, "/api/reverse/dispatch", {
        verb: "step",
        origin: "cli",
        args: { automatonId, event: "complete" },
      }).then((r) => r.json() as Promise<any>);
      expect(stepAfterReload.automaton.currentState).toBe("Q3");

      await post(base, "/api/automaton/freeze", { automatonId, frozen: true });
      const frozenImage = await post(base, "/api/reverse/dispatch", {
        verb: "image.create",
        origin: "cli",
        args: { automatonId, note: "frozen image" },
      }).then((r) => r.json() as Promise<any>);
      expect(frozenImage.ok).toBe(true);
      expect(frozenImage.image.frozen).toBe(true);
      const reloadUnfrozen = await post(base, "/api/images/reload", {
        imageId: frozenImage.image.imageId,
        mode: "in-place",
      }).then((r) => r.json() as Promise<any>);
      expect(reloadUnfrozen.automaton.frozen).toBe(false);
      const reloadPreserveFrozen = await post(base, "/api/images/reload", {
        imageId: frozenImage.image.imageId,
        mode: "in-place",
        preserveFrozen: true,
      }).then((r) => r.json() as Promise<any>);
      expect(reloadPreserveFrozen.automaton.frozen).toBe(true);
      await post(base, "/api/automaton/freeze", { automatonId, frozen: false });

      const reloadNew = await post(base, "/api/reverse/dispatch", {
        verb: "image.reload",
        origin: "cli",
        args: { imageId: image.imageId, mode: "new" },
      }).then((r) => r.json() as Promise<any>);
      expect(reloadNew.ok).toBe(true);
      expect(reloadNew.mode).toBe("new");
      expect(reloadNew.automaton.automatonId).not.toBe(automatonId);
      expect(reloadNew.automaton.currentState).toBe("Q2");
      expect(reloadNew.automaton.stepCount).toBe(1);
      expect(reloadNew.framesRestored).toBe(1);
      expect(reloadNew.frames.length).toBe(1);
      const newId = reloadNew.automaton.automatonId;
      const stepNew = await post(base, "/api/reverse/dispatch", {
        verb: "step",
        origin: "cli",
        args: { automatonId: newId, event: "complete" },
      }).then((r) => r.json() as Promise<any>);
      expect(stepNew.automaton.currentState).toBe("Q3");

      const missing = await post(base, "/api/images/reload", { imageId: "img-doesnotexist" });
      expect(missing.status).toBe(400);
      const badCreate = await post(base, "/api/images", { automatonId: "aut-missing" });
      expect(badCreate.status).toBe(400);
    } finally {
      running.stop();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
