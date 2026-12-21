import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { bashWritesGuarded, createRuleGuard } from "../rule-guard";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "rg-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const rule = (name: string, body: string, root = ".fico/rules") => {
  mkdirSync(join(dir, root), { recursive: true });
  writeFileSync(join(dir, root, name), body);
};
const LOG_RULE = `---
globs: "*.java"
condition: 'System\\.out\\.print'
---
Use the @Slf4j logger, not System.out.
`;
const A = (extra = {}) => ({ filePath: join(dir, "A.java"), ...extra });
const write = (g: ReturnType<typeof createRuleGuard>, content: string, o: { s?: string; id?: string } = {}) =>
  g.before(o.s ?? "s1", o.id ?? "c1", "write", A({ content }));

describe("rule guard: when it stays out of the way", () => {
  test("no rules folder at all", () => {
    expect(() => write(createRuleGuard(dir), "System.out.println(1);")).not.toThrow();
  });
  test("an empty rules folder", () => {
    mkdirSync(join(dir, ".fico/rules"), { recursive: true });
    expect(() => write(createRuleGuard(dir), "System.out.println(1);")).not.toThrow();
  });
  test("rules without a condition are review-only", () => {
    rule("style.md", `---\nglobs: "*.java"\n---\nBe nice.\n`);
    expect(() => write(createRuleGuard(dir), "System.out.println(1);")).not.toThrow();
  });
  test("files the glob does not cover", () => {
    rule("log.md", LOG_RULE);
    expect(() =>
      createRuleGuard(dir).before("s", "c", "write", { filePath: join(dir, "a.txt"), content: "System.out.println(1);" })
    ).not.toThrow();
  });
  test("tools other than edit/write", () => {
    rule("log.md", LOG_RULE);
    expect(() => createRuleGuard(dir).before("s", "c", "read", A({ content: "System.out.println(1);" }))).not.toThrow();
  });
  test("content that does not match", () => {
    rule("log.md", LOG_RULE);
    expect(() => write(createRuleGuard(dir), "log.info(1);")).not.toThrow();
  });
  test("an invalid regex is skipped, not fatal", () => {
    rule("bad.md", `---\nglobs: "*.java"\ncondition: '(unclosed'\n---\nx\n`);
    expect(() => write(createRuleGuard(dir), "anything")).not.toThrow();
  });
});

describe("rule guard: blocking", () => {
  beforeEach(() => rule("log.md", LOG_RULE));

  test("blocks a write that matches and shows the rule text", () => {
    expect(() => write(createRuleGuard(dir), "System.out.println(1);")).toThrow(/Use the @Slf4j logger/);
  });
  test("names the rule file and the attempt", () => {
    expect(() => write(createRuleGuard(dir), "System.out.println(1);")).toThrow(/log\.md.*1\/3|1\/3.*log\.md/s);
  });
  test("edit is checked on newString, not oldString", () => {
    const g = createRuleGuard(dir);
    expect(() => g.before("s", "c", "edit", A({ oldString: "System.out.println(1);", newString: "log.info(1);" }))).not.toThrow();
    expect(() => g.before("s", "c2", "edit", A({ oldString: "x", newString: "System.out.println(2);" }))).toThrow();
  });
  test("a relative path resolves against the project folder", () => {
    expect(() =>
      createRuleGuard(dir).before("s", "c", "write", { filePath: "src/A.java", content: "System.out.println(1);" })
    ).toThrow();
  });
  test("blocks up to the limit, then lets the write through with a warning", () => {
    const g = createRuleGuard(dir);
    for (let i = 1; i <= 3; i++) expect(() => write(g, "System.out.println(1);", { id: `c${i}` })).toThrow();
    expect(() => write(g, "System.out.println(1);", { id: "c4" })).not.toThrow();
    expect(g.after("c4", "write")).toMatch(/log\.md/);
    expect(g.after("c4", "write")).toBeUndefined();
  });
  test("later attempts get stronger wording", () => {
    const g = createRuleGuard(dir);
    const msg = (id: string) => {
      try {
        write(g, "System.out.println(1);", { id });
      } catch (e) {
        return (e as Error).message;
      }
      return "";
    };
    msg("a");
    expect(msg("b")).toMatch(/again/i);
    expect(msg("c")).toMatch(/last/i);
  });
  test("the count is per session and per rule", () => {
    const g = createRuleGuard(dir);
    for (let i = 0; i < 3; i++) expect(() => write(g, "System.out.println(1);", { id: `x${i}` })).toThrow();
    expect(() => write(g, "System.out.println(1);", { s: "other", id: "y" })).toThrow();
  });
  test("a fixed write does not use up anything", () => {
    const g = createRuleGuard(dir);
    expect(() => write(g, "System.out.println(1);", { id: "1" })).toThrow();
    expect(() => write(g, "log.info(1);", { id: "2" })).not.toThrow();
    expect(g.after("2", "write")).toBeUndefined();
  });
  test("ruleBlockLimit in the config changes the limit", () => {
    writeFileSync(join(dir, ".f-review.json"), JSON.stringify({ ruleBlockLimit: 1 }));
    const g = createRuleGuard(dir);
    expect(() => write(g, "System.out.println(1);", { id: "1" })).toThrow();
    expect(() => write(g, "System.out.println(1);", { id: "2" })).not.toThrow();
  });
});

describe("rule guard: several patterns", () => {
  test("a list of conditions, any one blocks", () => {
    rule("multi.md", `---\nglobs: "*.java"\ncondition:\n  - 'printStackTrace\\('\n  - "TODO_REMOVE"\n---\nNo debug leftovers.\n`);
    const g = createRuleGuard(dir);
    expect(() => write(g, "e.printStackTrace();", { id: "1" })).toThrow(/No debug leftovers/);
    expect(() => write(g, "// TODO_REMOVE", { id: "2" })).toThrow(/No debug leftovers/);
    expect(() => write(g, "clean();", { id: "3" })).not.toThrow();
  });
  test("one bad pattern in a list does not disable the others", () => {
    rule("multi.md", `---\nglobs: "*.java"\ncondition:\n  - '(bad'\n  - 'FORBIDDEN'\n---\nno\n`);
    expect(() => write(createRuleGuard(dir), "FORBIDDEN")).toThrow();
  });
  test("two rules matching at once are both reported", () => {
    rule("a.md", `---\nglobs: "*.java"\ncondition: 'AAA'\n---\nrule-a-text\n`);
    rule("b.md", `---\nglobs: "*.java"\ncondition: 'BBB'\n---\nrule-b-text\n`);
    expect(() => write(createRuleGuard(dir), "AAA BBB")).toThrow(/rule-a-text[\s\S]*rule-b-text/);
  });
  test("works with CRLF and a BOM", () => {
    rule("crlf.md", "\uFEFF" + LOG_RULE.replace(/\n/g, "\r\n"));
    expect(() => write(createRuleGuard(dir), "System.out.println(1);")).toThrow();
  });
  test("honours rulesDir from the config", () => {
    rule("log.md", LOG_RULE, "my/rules");
    writeFileSync(join(dir, ".f-review.json"), JSON.stringify({ rulesDir: "my/rules" }));
    expect(() => write(createRuleGuard(dir), "System.out.println(1);")).toThrow();
  });
});

describe("bashWritesGuarded", () => {
  const globs = ["*.java"];
  test.each([
    "sed -i 's/a/b/' src/A.java",
    "sed -i'' -e 's/a/b/' A.java",
    "perl -pi -e 's/a/b/' A.java",
    "echo hi > A.java",
    "cat <<EOF >> src/A.java",
    "printf x | tee A.java",
    "python3 -c \"open('A.java','w').write('x')\"",
    "python3 - <<'EOF'\nfrom pathlib import Path\nPath('A.java').write_text('x')\nEOF",
    "cp /tmp/x A.java",
    "mv /tmp/x src/A.java",
    "awk -i inplace '{print}' A.java",
  ])("flags %s", (cmd) => expect(bashWritesGuarded(cmd, globs)).toBe(true));

  test.each([
    "cat A.java",
    "grep -n foo A.java > out.txt",
    "./gradlew compileJava 2>&1 | tail -5",
    "sed -n '1,20p' A.java",
    "git diff A.java",
    "sed -i 's/a/b/' notes.txt",
    "ls src",
  ])("leaves %s alone", (cmd) => expect(bashWritesGuarded(cmd, globs)).toBe(false));
});

describe("rule guard: bash bypass", () => {
  beforeEach(() => rule("log.md", LOG_RULE));
  const sh = (g: ReturnType<typeof createRuleGuard>, command: string, id = "c") => g.before("s", id, "bash", { command });

  test("blocks sed -i on a guarded file and points at edit/write", () => {
    expect(() => sh(createRuleGuard(dir), "sed -i 's/a/b/' A.java")).toThrow(/edit|write/);
  });
  test("lets unrelated bash through", () => {
    expect(() => sh(createRuleGuard(dir), "./gradlew compileJava")).not.toThrow();
  });
  test("a rule with no globs does not make every write-like command a bypass", () => {
    rmSync(join(dir, ".fico"), { recursive: true, force: true });
    rule("all.md", `---\ncondition: 'FORBIDDEN'\n---\nno\n`);
    expect(() => sh(createRuleGuard(dir), "echo hi > notes.txt")).not.toThrow();
  });
  test("is off when there are no conditional rules", () => {
    rmSync(join(dir, ".fico"), { recursive: true, force: true });
    expect(() => sh(createRuleGuard(dir), "sed -i 's/a/b/' A.java")).not.toThrow();
  });
  test("passes with a warning after the limit", () => {
    const g = createRuleGuard(dir);
    for (let i = 0; i < 3; i++) expect(() => sh(g, "sed -i 's/a/b/' A.java", `b${i}`)).toThrow();
    expect(() => sh(g, "sed -i 's/a/b/' A.java", "b4")).not.toThrow();
    expect(g.after("b4", "bash")).toMatch(/not checked|bypass|without/i);
  });
});

describe("a very large write is still checked in full", () => {
  test("a violation anywhere is found: the start, far past 200k, and the very end", () => {
    rule("no-out.md", LOG_RULE);
    const g = createRuleGuard(dir);
    const pad = (n: number) => "x".repeat(n);
    const hit = "System.out.println(1);";
    expect(() => write(g, `${hit}\n${pad(500_000)}`, { id: "a" })).toThrow(/Use the @Slf4j/);
    expect(() => write(g, `${pad(300_000)}\n${hit}`, { id: "b" })).toThrow(/Use the @Slf4j/);
    expect(() => write(g, `${pad(1_200_000)}${hit}`, { id: "c" })).toThrow(/Use the @Slf4j/);
  });

  test("a violation that straddles a window boundary is found", () => {
    rule("no-out.md", LOG_RULE);
    const g = createRuleGuard(dir);
    const hit = "System.out.println(1);";
    for (const edge of [200_000, 190_000, 390_000]) {
      const text = `${"x".repeat(edge - 5)}${hit}${"x".repeat(1000)}`;
      expect(() => write(g, text, { id: `e${edge}` })).toThrow(/Use the @Slf4j/);
    }
  });

  test("a large clean write passes", () => {
    rule("no-out.md", LOG_RULE);
    expect(() => write(createRuleGuard(dir), "x".repeat(900_000))).not.toThrow();
  });
});
