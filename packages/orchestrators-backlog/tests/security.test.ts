import { afterEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  SecurityError,
  assertContainedPath,
  isValidUuid,
  redactSecrets,
  safeJsonParse,
  sha256Hex,
  stripExtendedLengthPrefix,
  toFileUri,
} from "../src/security.ts";

const tempDirs: string[] = [];

function makeTempDir(prefix = "gobp-sec-"): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore cleanup failures on Windows locks
    }
  }
});

describe("security", () => {
  test("validates UUIDs strictly", () => {
    expect(isValidUuid("13d134cb-8d3c-43c4-ac14-591590db7ebf")).toBe(true);
    expect(isValidUuid("00000000-0000-0000-0000-000000000000")).toBe(true);
    expect(isValidUuid("not-a-uuid")).toBe(false);
    expect(isValidUuid("13d134cb-8d3c-43c4-ac14-591590db7eb")).toBe(false);
    expect(isValidUuid(123)).toBe(false);
  });

  test("contains valid paths and handles Win32 extended-length prefix cleanly", () => {
    const root = makeTempDir();
    const nested = path.join(root, "a", "b.jsonl");
    fs.mkdirSync(path.dirname(nested), { recursive: true });
    fs.writeFileSync(nested, "{}\n", "utf8");
    const canonical = assertContainedPath(nested, [root]);
    expect(canonical.toLowerCase()).toContain("b.jsonl");

    expect(stripExtendedLengthPrefix("\\\\?\\C:\\Users\\Alice\\file.txt")).toBe("C:\\Users\\Alice\\file.txt");
    expect(stripExtendedLengthPrefix("\\\\?\\C:/Users/Alice/file.txt")).toBe("C:/Users/Alice/file.txt");
    expect(stripExtendedLengthPrefix("\\\\?\\UNC\\server\\share\\file.txt")).toBe("\\\\?\\UNC\\server\\share\\file.txt");

    if (process.platform === "win32") {
      const extPath = `\\\\?\\${path.resolve(nested)}`;
      expect(assertContainedPath(extPath, [root]).toLowerCase()).toContain("b.jsonl");
    }
  });

  test("rejects traversal, UNC, ADS, drive-relative, NTFS reserved names, and escapes", () => {
    const root = makeTempDir();
    const other = makeTempDir();
    const outsideFile = path.join(other, "secret.txt");
    fs.writeFileSync(outsideFile, "nope", "utf8");

    expect(() => assertContainedPath(path.join(root, "..", "escape.txt"), [root])).toThrow(SecurityError);
    expect(() => assertContainedPath("\\\\server\\share\\file.txt", [root])).toThrow(SecurityError);
    expect(() => assertContainedPath("\\\\?\\UNC\\server\\share\\file.txt", [root])).toThrow(SecurityError);
    expect(() => assertContainedPath("//server/share/file.txt", [root])).toThrow(SecurityError);
    expect(() => assertContainedPath(`${root}\\file.txt:stream`, [root])).toThrow(SecurityError);
    expect(() => assertContainedPath("C:", [root])).toThrow(SecurityError);
    for (const reserved of ["CON.txt", "nul", "COM0", "LPT0.log", "CONIN$", "CONOUT$", "CLOCK$"]) {
      expect(() => assertContainedPath(path.join(root, reserved), [root])).toThrow(SecurityError);
    }
    expect(() => assertContainedPath(outsideFile, [root])).toThrow(SecurityError);
    expect(() => assertContainedPath("file\0.txt", [root])).toThrow(SecurityError);
  });

  test("rejects dangling symlinks when host permits creating them", () => {
    const root = makeTempDir();
    const linkPath = path.join(root, "dangling-link");
    const missingTarget = path.join(root, "does-not-exist-target");
    try {
      fs.symlinkSync(missingTarget, linkPath, "file");
    } catch {
      return;
    }
    expect(() => assertContainedPath(linkPath, [root])).toThrow(SecurityError);
  });

  test("safeJsonParse rejects prototype pollution keys", () => {
    expect(() => safeJsonParse('{"__proto__":{"polluted":true}}')).toThrow(SecurityError);
    expect(() => safeJsonParse('{"constructor":{"prototype":{}}}')).toThrow(SecurityError);
    expect(() => safeJsonParse('{"prototype":{}}')).toThrow(SecurityError);
    expect(safeJsonParse<{ ok: boolean }>('{"ok":true}').ok).toBe(true);
  });

  test("redactSecrets scrubs JSON-escaped, Basic auth, URL creds, ya29, trailing-hyphen tokens, and resists PEM ReDoS", () => {
    const ghp = `ghp_${"A".repeat(28)}`;
    const openai = `sk-proj-${"B".repeat(28)}-`;
    const aws = `AKIA${"C".repeat(16)}`;
    const google = `AIza${"D".repeat(33)}-`;
    const oauth = `ya29.${"E".repeat(12)}.${"F".repeat(16)}-`;
    const redacted = redactSecrets(
      `tokens ${ghp} ${openai} ${aws} ${google} ${oauth} Bearer supersecret123 Authorization: Basic dXNlcjpwYXNz https://alice:hunter2@example.com/api \\"PINCHTAB_TOKEN\\":\\"json\\\\Tok123\\" PINCHTAB_TOKEN=\\"eqTok456\\" {"ANTIGRAVITY_CSRF_TOKEN":"csrf\\\\esc999"} x-codeium-csrf-token: csrf999 AWS_SECRET_ACCESS_KEY=awssec777`,
    );
    for (const secret of [ghp, openai, aws, google, oauth, "supersecret123", "dXNlcjpwYXNz", "hunter2", "json", "Tok123", "eqTok456", "esc999", "csrf999", "awssec777"]) {
      expect(redacted).not.toContain(secret);
    }
    expect(redacted).toContain("[REDACTED:GITHUB_TOKEN]");
    expect(redacted).toContain("[REDACTED:OPENAI_KEY]");
    expect(redacted).toContain("[REDACTED:AWS_KEY]");
    expect(redacted).toContain("[REDACTED:GOOGLE_KEY]");
    expect(redacted).toContain("[REDACTED:GOOGLE_OAUTH]");
    expect(redacted).toContain("[REDACTED:BASIC]");
    expect(redacted).toContain("[REDACTED:URL_CREDS]");

    // 2000 repeated unclosed PEM headers must complete in strict O(n) linear time
    const maliciousPem = "-----BEGIN RSA PRIVATE KEY-----\n".repeat(2000);
    const t0 = performance.now();
    const pemOut = redactSecrets(maliciousPem);
    expect(performance.now() - t0).toBeLessThan(200);
    expect(pemOut).not.toContain("PRIVATE KEY");

    // Non-key BEGIN marker between keys must not swallow or leak unclosed key tail
    const mixedPem = "-----BEGIN RSA PRIVATE KEY-----\nSECRET_BODY_LINE\n-----BEGIN FAKE-----\nTAIL_SECRET";
    const mixedOut = redactSecrets(mixedPem);
    expect(mixedOut).not.toContain("SECRET_BODY_LINE");
    expect(mixedOut).not.toContain("TAIL_SECRET");

    // Unclosed/truncated secrets, sibling field preservation, JSON.stringify cmd wrapper, and idempotence
    const unclosedSamples = [
      'PINCHTAB_TOKEN="super_secret_unclosed_111',
      "PINCHTAB_TOKEN='single_secret_unclosed_222",
      '{"cmd":"PINCHTAB_TOKEN=\\"truncated_json_secret_333',
    ];
    for (const sample of unclosedSamples) {
      const scrubbed = redactSecrets(sample);
      expect(scrubbed).not.toContain("super_secret_unclosed_111");
      expect(scrubbed).not.toContain("single_secret_unclosed_222");
      expect(scrubbed).not.toContain("truncated_json_secret_333");
      expect(redactSecrets(scrubbed)).toBe(scrubbed);
    }

    const siblingJson = '{"PINCHTAB_TOKEN":"abc_secret","next":"keep_me"}';
    const siblingOut = redactSecrets(siblingJson);
    expect(siblingOut).not.toContain("abc_secret");
    expect(siblingOut).toContain('"next":"keep_me"');
    expect(redactSecrets(siblingOut)).toBe(siblingOut);

    const wrappedCmd = JSON.stringify({ cmd: 'PINCHTAB_TOKEN="super_secret_999" foo="public_bar"', ok: true });
    const wrappedOut = redactSecrets(wrappedCmd);
    expect(wrappedOut).not.toContain("super_secret_999");
    expect(wrappedOut).toContain('foo=\\"public_bar\\"');
    expect(wrappedOut).toContain('"ok":true');
    expect(redactSecrets(wrappedOut)).toBe(wrappedOut);

    // URL query/fragment/matrix/HTML/JSON-escaped secrets & Markdown links preserve delimiters and stay idempotent
    const urlStr =
      "https://example.com/cb?api_key=k_12345&amp;access_token=at_67890;refresh_token=rt_111;other=keep#id_token=id_222\\u0026private_token=pt_333 my_api_key=safe_keep [link](https://x.test?apikey=md_999)";
    const urlOut = redactSecrets(urlStr);
    for (const val of ["k_12345", "at_67890", "rt_111", "id_222", "pt_333", "md_999"]) {
      expect(urlOut).not.toContain(val);
    }
    expect(urlOut).toContain("api_key=[REDACTED:QUERY_SECRET]");
    expect(urlOut).toContain("&amp;access_token=[REDACTED:QUERY_SECRET]");
    expect(urlOut).toContain(";refresh_token=[REDACTED:QUERY_SECRET];other=keep");
    expect(urlOut).toContain("#id_token=[REDACTED:QUERY_SECRET]");
    expect(urlOut).toContain("\\u0026private_token=[REDACTED:QUERY_SECRET]");
    expect(urlOut).toContain("my_api_key=safe_keep");
    expect(urlOut).toContain("[link](https://x.test?apikey=[REDACTED:QUERY_SECRET])");
    expect(redactSecrets(urlOut)).toBe(urlOut);

    // Case-insensitive API_KEY, trailing comma preservation, and percent-encoded nested redirect URLs
    const nestedUrl =
      "url=https://a.test/cb?API_KEY=upper_123, status=200 next=https%3A%2F%2Fb.test%3Fapi_key%3Denc_key_1%26access_token%3Denc_at_2%23id_token%3Denc_id_3%3brefresh_token%3Denc_rt_4%2ctail=ok";
    const nestedOut = redactSecrets(nestedUrl);
    for (const secret of ["upper_123", "enc_key_1", "enc_at_2", "enc_id_3", "enc_rt_4"]) {
      expect(nestedOut).not.toContain(secret);
    }
    expect(nestedOut).toContain("API_KEY=[REDACTED:QUERY_SECRET], status=200");
    expect(nestedOut).toContain("%3Fapi_key%3D[REDACTED:QUERY_SECRET]%26access_token%3D[REDACTED:QUERY_SECRET]%23id_token%3D[REDACTED:QUERY_SECRET]%3brefresh_token%3D[REDACTED:QUERY_SECRET]%2ctail=ok");
    expect(redactSecrets(nestedOut)).toBe(nestedOut);

    // Pass 7: bounded url-creds scheme avoids quadratic ReDoS on 100k 'a' chars
    const tCred = performance.now();
    redactSecrets(`${"a".repeat(100_000)}://u:p@h`);
    expect(performance.now() - tCred).toBeLessThan(50);

    // Pass 7: %20 stop in single-encoded redirect & double-encoded redirect secret redaction
    const enc20 = redactSecrets("next=https%3A%2F%2Fb.test%3Fapi_key%3Dsec_space_1%20next=ok");
    expect(enc20).not.toContain("sec_space_1");
    expect(enc20).toContain("%3Fapi_key%3D[REDACTED:QUERY_SECRET]%20next=ok");
    expect(redactSecrets(enc20)).toBe(enc20);

    const dblEnc = redactSecrets("r=https%253A%252F%252Fc.test%253Fapi_key%253Ddbl_secret_1%2526access_token%253Ddbl_tok_2%2520end=1");
    expect(dblEnc).not.toContain("dbl_secret_1");
    expect(dblEnc).not.toContain("dbl_tok_2");
    expect(dblEnc).toContain("%253Fapi_key%253D[REDACTED:QUERY_SECRET]%2526access_token%253D[REDACTED:QUERY_SECRET]%2520end=1");
    expect(redactSecrets(dblEnc)).toBe(dblEnc);

    expect(sha256Hex("hello")).toBe("2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824");
  });

  test("toFileUri preserves drive root slash, rejects drive-relative/relative/UNC/traversal, and handles spaces", () => {
    expect(toFileUri("C:\\")).toBe("file:///C:/");
    expect(toFileUri("C:\\Users\\Alice\\my file.jsonl")).toBe("file:///C:/Users/Alice/my%20file.jsonl");
    expect(toFileUri("/tmp/a b/c.jsonl")).toBe("file:///tmp/a%20b/c.jsonl");
    expect(() => toFileUri("C:")).toThrow(SecurityError);
    expect(() => toFileUri("relative/path.jsonl")).toThrow(SecurityError);
    expect(() => toFileUri("C:\\a\\..\\b.jsonl")).toThrow(SecurityError);
    expect(() => toFileUri("C:\\a\\%2e%2e\\b.jsonl")).toThrow(SecurityError);
    expect(() => toFileUri("\\\\host\\share\\x")).toThrow(SecurityError);
  });
});
