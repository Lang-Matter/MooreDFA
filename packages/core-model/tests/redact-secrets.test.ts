import { describe, expect, test } from "bun:test";
import { redactSecrets } from "../src/index.ts";

function to64k(unit: string): string {
  return unit.repeat(Math.ceil(65536 / unit.length)).slice(0, 65536);
}

function medianCallMs(input: string): number {
  for (let i = 0; i < 10; i++) redactSecrets(input);
  const batches: number[] = [];
  for (let batch = 0; batch < 5; batch++) {
    const t0 = performance.now();
    for (let i = 0; i < 10; i++) redactSecrets(input);
    batches.push((performance.now() - t0) / 10);
  }
  batches.sort((a, b) => a - b);
  return batches[2]!;
}

describe("core-model redactSecrets", () => {
  test("redacts all supported secret classes and is idempotent", () => {
    const ghp = `ghp_${"A".repeat(28)}`;
    const openrouter = `sk-or-v1-${"R".repeat(20)}`;
    const anthropic = `sk-ant-${"N".repeat(20)}`;
    const openai = `sk-proj-${"B".repeat(24)}`;
    const aws = `AKIA${"C".repeat(16)}`;
    const slack = `xoxb-${"S".repeat(16)}`;
    const atlassian = `ATATT3x${"T".repeat(24)}`;
    const google = `AIza${"D".repeat(33)}`;
    const oauth = `ya29.${"E".repeat(12)}.${"F".repeat(16)}`;
    const jwt = `eyJ${"G".repeat(12)}.eyJ${"H".repeat(12)}.${"I".repeat(12)}`;

    const input = [
      ghp,
      openrouter,
      anthropic,
      openai,
      aws,
      slack,
      atlassian,
      google,
      oauth,
      jwt,
      "Bearer bearer_secret_123",
      "Basic dXNlcjpwYXNz",
      "https://alice:hunter2@example.com/api",
      'PINCHTAB_TOKEN="pinchtab_secret"',
      "AWS_SECRET_ACCESS_KEY='aws_secret_value'",
      '{"ANTIGRAVITY_CSRF_TOKEN":"csrf_secret"}',
      "x-codeium-csrf-token: codeium_secret",
      "?api_key=query_secret&amp;access_token=token_secret",
      "next=https%3A%2F%2Fb.test%3Fapi_key%3Dencoded_secret",
      "r=https%253A%252F%252Fc.test%253Fapi_key%253Ddouble_secret",
    ].join(" ");

    const out = redactSecrets(input);
    for (const secret of [
      ghp,
      openrouter,
      anthropic,
      openai,
      aws,
      slack,
      atlassian,
      google,
      oauth,
      jwt,
      "bearer_secret_123",
      "dXNlcjpwYXNz",
      "hunter2",
      "pinchtab_secret",
      "aws_secret_value",
      "csrf_secret",
      "codeium_secret",
      "query_secret",
      "token_secret",
      "encoded_secret",
      "double_secret",
    ]) {
      expect(out, `secret leaked: ${secret}`).not.toContain(secret);
    }
    expect(out).toContain("[REDACTED:OPENROUTER_KEY]");
    expect(out).toContain("[REDACTED:ANTHROPIC_KEY]");
    expect(out).toContain("[REDACTED:OPENAI_KEY]");
    expect(out).toContain("[REDACTED:GITHUB_TOKEN]");
    expect(out).toContain("[REDACTED:AWS_KEY]");
    expect(out).toContain("[REDACTED:SLACK_TOKEN]");
    expect(out).toContain("[REDACTED:ATLASSIAN_TOKEN]");
    expect(out).toContain("[REDACTED:GOOGLE_KEY]");
    expect(out).toContain("[REDACTED:GOOGLE_OAUTH]");
    expect(out).toContain("[REDACTED:JWT]");
    expect(out).toContain("[REDACTED:BEARER]");
    expect(out).toContain("[REDACTED:BASIC]");
    expect(out).toContain("[REDACTED:URL_CREDS]");
    expect(out).toContain("[REDACTED:QUERY_SECRET]");
    expect(redactSecrets(out)).toBe(out);
    expect(redactSecrets(input)).toBe(out);
  });

  test("redacts closed and unclosed PEM private-key blocks without leaking bodies", () => {
    const closed = redactSecrets(
      "before\n-----BEGIN RSA PRIVATE KEY-----\nBODY_SECRET\n-----END RSA PRIVATE KEY-----\nafter",
    );
    expect(closed).toBe("before\n[REDACTED:PEM_KEY]\nafter");

    const unclosed = redactSecrets(
      "-----BEGIN RSA PRIVATE KEY-----\nUNCLOSED_SECRET\n-----BEGIN FAKE-----\nTAIL_SECRET",
    );
    expect(unclosed).not.toContain("UNCLOSED_SECRET");
    expect(unclosed).not.toContain("TAIL_SECRET");
    expect(unclosed).not.toContain("PRIVATE KEY");
    expect(redactSecrets(unclosed)).toBe(unclosed);
  });

  test("handles 64KB adversarial inputs in strictly linear time (<10ms per call, zero catastrophic backtracking)", () => {
    const vectors: Array<{ name: string; input: string }> = [
      { name: "plain filler", input: to64k("a") },
      { name: "repeated unclosed PEM headers", input: to64k("-----BEGIN RSA PRIVATE KEY-----\n") },
      { name: "repeated quoted secret key bait", input: to64k('PINCHTAB_TOKEN="') },
      { name: "repeated URL credential bait", input: to64k("https://u:p@h ") },
      { name: "repeated query secret bait", input: to64k("?api_key=") },
      { name: "repeated OpenAI prefix bait", input: to64k("sk-") },
      { name: "repeated Bearer prefix bait", input: to64k("Bearer ") },
    ];
    for (const vector of vectors) {
      expect(vector.input.length).toBe(65536);
      const elapsed = medianCallMs(vector.input);
      // AGY review: 1ms was a Windows timing flake (1.263ms / 1.047ms locally); 10ms still catches
      // super-linear backtracking while tolerating CI/Windows scheduler jitter.
      expect(elapsed, `${vector.name} took ${elapsed.toFixed(3)}ms`).toBeLessThan(10);
    }
  });
});
