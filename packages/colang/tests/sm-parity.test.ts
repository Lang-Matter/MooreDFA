import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { compileColangToSm } from "../src/index.ts";
import { canonicalSmText, smIdentity, validateSmDocument, validateSmText } from "../../debugger/debugger-service/src/sm-filetype.ts";

const validDir = join(import.meta.dir, "fixtures", "valid");
const validNames = readdirSync(validDir).filter((name) => name.endsWith(".co")).sort();

describe(".sm v0 parity", () => {
  test("every valid Colang fixture emits a document accepted by validateSmDocument and validateSmText", () => {
    for (const name of validNames) {
      const source = readFileSync(join(validDir, name), "utf8");
      const result = compileColangToSm(source);
      expect(result.ok).toBe(true);
      if (!result.ok) continue;
      const documentValidation = validateSmDocument(result.document);
      expect(documentValidation.errors).toEqual([]);
      expect(documentValidation.valid).toBe(true);
      const textValidation = validateSmText(result.canonicalSm);
      expect(textValidation.errors).toEqual([]);
      expect(textValidation.valid).toBe(true);
      expect(canonicalSmText(result.document)).toBe(result.canonicalSm);
      expect(smIdentity(result.document)).toBe(result.identity);
      expect(createHash("sha256").update(result.canonicalSm, "utf8").digest("hex")).toBe(result.identity);
      const imported = JSON.parse(result.canonicalSm);
      expect(validateSmDocument(imported).valid).toBe(true);
    }
  });

  test("moore-machine-b canonical text and identity match sm-filetype exactly", () => {
    const result = compileColangToSm(readFileSync(join(validDir, "moore-machine-b.co"), "utf8"));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(canonicalSmText(JSON.parse(result.canonicalSm))).toBe(result.canonicalSm);
    expect(smIdentity(JSON.parse(result.canonicalSm))).toBe(result.identity);
  });
});
