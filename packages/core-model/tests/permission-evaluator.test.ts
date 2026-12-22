import { describe, expect, test } from "bun:test";
import {
  classifyPathSecurity,
  evaluatePathPermission,
  evaluatePermission,
  evaluateShellPermission,
  matchCommandPattern,
  matchPathPattern,
  tokenizeShellCommand,
  type PermissionRule,
} from "../src/permission-evaluator.ts";

describe("permission-evaluator: shell tokenizer", () => {
  test("splits chained commands and detects substitution/metacharacters without expanding *", () => {
    const chain = tokenizeShellCommand("git status && rm -rf / ; echo done | cat");
    expect(chain.ok).toBe(true);
    expect(chain.chained).toBe(true);
    expect(chain.segments).toEqual([
      ["git", "status"],
      ["rm", "-rf", "/"],
      ["echo", "done"],
      ["cat"],
    ]);
    expect(chain.metacharacters).toEqual(["&&", ";", "|"]);

    const substitution = tokenizeShellCommand("echo $(curl http://evil)");
    expect(substitution.commandSubstitution).toBe(true);
    expect(substitution.metacharacters).toContain("$(");

    const backtick = tokenizeShellCommand("echo `id`");
    expect(backtick.commandSubstitution).toBe(true);

    const wildcard = tokenizeShellCommand("ls *.ts");
    expect(wildcard.tokens).toEqual(["ls", "*.ts"]);
    expect(wildcard.metacharacters).toEqual([]);

    const quoted = tokenizeShellCommand('git commit -m "a && b"');
    expect(quoted.chained).toBe(false);
    expect(quoted.tokens).toEqual(["git", "commit", "-m", "a && b"]);

    expect(tokenizeShellCommand('echo "unterminated').ok).toBe(false);
  });

  test("preserves Windows backslash path separators while keeping metacharacter escapes", () => {
    const win = tokenizeShellCommand("bun C:\\Work\\proj\\ok-hook.mjs");
    expect(win.ok).toBe(true);
    expect(win.tokens).toEqual(["bun", "C:\\Work\\proj\\ok-hook.mjs"]);
    expect(classifyPathSecurity(win.tokens[1]!)).toBe("drive-abs");
    expect(tokenizeShellCommand("echo a\\;b").tokens).toEqual(["echo", "a;b"]);
    expect(tokenizeShellCommand("echo a\\ b").tokens).toEqual(["echo", "a b"]);
  });
});

describe("permission-evaluator: rule matching and fail-closed defaults", () => {
  test("defaults to ask (never allow) and applies last-match-wins", () => {
    const unknown = evaluateShellPermission("git status");
    expect(unknown.verdict).toBe("ask");
    expect(unknown.blockedBy).toBe("default");

    const rules: PermissionRule[] = [
      { id: "allow-git", tool: "Bash", pattern: "git status", verdict: "allow" },
      { id: "deny-git", tool: "Bash", pattern: "git *", verdict: "deny" },
    ];
    expect(evaluateShellPermission("git status", rules).verdict).toBe("deny");
    expect(evaluateShellPermission("git status", rules).matchedRule).toBe("deny-git");

    const reversed: PermissionRule[] = [
      { id: "deny-git", tool: "Bash", pattern: "git *", verdict: "deny" },
      { id: "allow-git", tool: "Bash", pattern: "git status", verdict: "allow" },
    ];
    const last = evaluateShellPermission("git status", reversed);
    expect(last.verdict).toBe("allow");
    expect(last.matchedRule).toBe("allow-git");
  });

  test("bare * and tool * rules never widen permissions", () => {
    const rules: PermissionRule[] = [
      { id: "star-pattern", tool: "Bash", pattern: "*", verdict: "allow" },
      { id: "star-tool", tool: "*", pattern: "rm -rf /", verdict: "allow" },
    ];
    const evalResult = evaluateShellPermission("rm -rf /", rules);
    expect(evalResult.verdict).toBe("ask");
    expect(evalResult.matchedRule).toBeNull();
    expect(evalResult.blockedBy).toBe("wildcard");
    expect(matchCommandPattern("*", ["rm", "-rf", "/"])).toBe(false);
  });

  test("metacharacter chaining requires every segment to match an allow rule", () => {
    const rules: PermissionRule[] = [
      { id: "allow-git", tool: "Bash", pattern: "git *", verdict: "allow" },
      { id: "allow-echo", tool: "Bash", pattern: "echo *", verdict: "allow" },
    ];
    const chainedUnsafe = evaluateShellPermission("git status && rm -rf /", rules);
    expect(chainedUnsafe.verdict).toBe("ask");
    expect(chainedUnsafe.segments).toHaveLength(2);

    const chainedAllowed = evaluateShellPermission("git status && echo ok", rules);
    expect(chainedAllowed.verdict).toBe("allow");

    const deniedSegment = evaluateShellPermission("git status && rm -rf /", [
      ...rules,
      { id: "deny-rm", tool: "Bash", pattern: "rm *", verdict: "deny" },
    ]);
    expect(deniedSegment.verdict).toBe("deny");
  });

  test("command substitution, redirects, and unbalanced quotes fail closed to ask", () => {
    const allowAll: PermissionRule[] = [
      { id: "allow-echo", tool: "Bash", pattern: "echo *", verdict: "allow" },
    ];
    expect(evaluateShellPermission("echo $(id)", allowAll).verdict).toBe("ask");
    expect(evaluateShellPermission("echo `id`", allowAll).verdict).toBe("ask");
    expect(evaluateShellPermission("echo hi > /tmp/out", allowAll).verdict).toBe("ask");
    expect(evaluateShellPermission('echo "unterminated', allowAll).verdict).toBe("ask");
  });
});

describe("permission-evaluator: Windows UNC, device paths, and traversal", () => {
  test("blocks Windows UNC and device paths fail-closed regardless of allow rules", () => {
    const allowAll: PermissionRule[] = [
      { id: "allow-any", tool: "Bash", pattern: "type *", verdict: "allow" },
    ];
    const unc = evaluateShellPermission("type \\\\server\\share\\secret.txt", allowAll);
    expect(unc.verdict).toBe("deny");
    expect(unc.reason.toLowerCase()).toContain("unc");

    const device1 = evaluateShellPermission("type \\\\?\\C:\\Windows\\win.ini", allowAll);
    expect(device1.verdict).toBe("deny");
    const device2 = evaluateShellPermission("type \\\\.\\pipe\\evil", allowAll);
    expect(device2.verdict).toBe("deny");

    const uncPath = evaluatePathPermission("\\\\server\\share\\x", [
      { id: "allow-read", tool: "Read", path: "/**", verdict: "allow" },
    ]);
    expect(uncPath.verdict).toBe("deny");
    const devicePath = evaluatePathPermission("\\\\.\\PhysicalDrive0", []);
    expect(devicePath.verdict).toBe("deny");
  });

  test("blocks .. traversal escapes and respects mount containment", () => {
    const rules: PermissionRule[] = [
      { id: "allow-write", tool: "Write", path: "/workspace/**", verdict: "allow" },
    ];
    const mountTable = [{ root: "/workspace", readOnly: false }];
    const inside = evaluatePathPermission("/workspace/sub/../a.ts", rules, {
      tool: "Write",
      cwd: "/workspace",
      operation: "write",
      mountTable,
    });
    expect(inside.verdict).toBe("allow");

    const escape = evaluatePathPermission("/workspace/../../etc/passwd", rules, {
      tool: "Write",
      cwd: "/workspace",
      operation: "write",
      mountTable,
    });
    expect(escape.verdict).toBe("deny");
    expect(escape.reason).toContain("traversal");

    const relativeEscape = evaluatePathPermission("../secret", rules, {
      tool: "Write",
      cwd: "/workspace",
      operation: "write",
      mountTable,
    });
    expect(relativeEscape.verdict).toBe("deny");

    const commandEscape = evaluateShellPermission("cat ../../etc/passwd", [], {
      cwd: "/workspace",
      mountTable,
    });
    expect(commandEscape.verdict).toBe("deny");
  });

  test("mount table denies writes to read-only mounts and asks outside mounts", () => {
    const rules: PermissionRule[] = [
      { id: "allow-read", tool: "Read", path: "/**", verdict: "allow" },
      { id: "allow-write", tool: "Write", path: "/**", verdict: "allow" },
    ];
    const mountTable = [
      { root: "/workspace", verdict: "allow" as const, readOnly: true },
    ];
    expect(
      evaluatePathPermission("/workspace/a.ts", rules, { tool: "Read", operation: "read", mountTable }).verdict,
    ).toBe("allow");
    const writeRo = evaluatePathPermission("/workspace/a.ts", rules, {
      tool: "Write",
      operation: "write",
      mountTable,
    });
    expect(writeRo.verdict).toBe("deny");
    expect(writeRo.reason).toContain("read-only");

    const outside = evaluatePathPermission("/etc/hosts", rules, {
      tool: "Read",
      operation: "read",
      mountTable,
    });
    expect(outside.verdict).toBe("ask");
    expect(outside.reason).toContain("mount");
  });

  test("matchPathPattern is segment-aware and rejects bare * and traversal patterns", () => {
    expect(matchPathPattern("/workspace/**", "/workspace/a/b.ts")).toBe(true);
    expect(matchPathPattern("/workspace/*.ts", "/workspace/a.ts")).toBe(true);
    expect(matchPathPattern("/workspace/*.ts", "/workspace/sub/a.ts")).toBe(false);
    expect(matchPathPattern("*", "/workspace/a.ts")).toBe(false);
    expect(matchPathPattern("../../**", "/workspace/a.ts")).toBe(false);
  });

  test("combined command+path request fails closed on the more restrictive verdict", () => {
    const rules: PermissionRule[] = [
      { id: "allow-bash", tool: "Bash", pattern: "cat *", verdict: "allow" },
    ];
    const result = evaluatePermission(
      {
        tool: "Bash",
        command: "cat /etc/hosts",
        path: "/etc/hosts",
        cwd: "/workspace",
        mountTable: [{ root: "/workspace", verdict: "allow", readOnly: false }],
      },
      rules,
    );
    expect(result.verdict).toBe("ask");
  });
});
