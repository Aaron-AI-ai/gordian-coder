import { afterEach, describe, expect, it } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { addRule, resetRuleAdd, MAX_TRIES, type RuleDraft } from "../add";
import { createRuleGuard, loadGuardRules } from "../../rule-guard";

const dirs: string[] = [];
const project = (): string => {
  const d = mkdtempSync(join(tmpdir(), "f-ruleadd-"));
  dirs.push(d);
  return d;
};
afterEach(() => {
  resetRuleAdd();
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});

const draft = (over: Partial<RuleDraft> = {}): RuleDraft => ({
  name: "no-system-out",
  text: "Do not print with System.out. Use the @Slf4j logger.",
  globs: ["*.java"],
  conditions: ["System\\.out\\.print"],
  bad: ['System.out.println("x");'],
  good: ['log.info("x");'],
  ...over,
});

describe("addRule — the file it writes", () => {
  it("writes .fico/rules/<name>.md with globs, condition and the text", () => {
    const d = project();
    const out = addRule("s", d, draft());
    expect(out).toContain(".fico/rules/no-system-out.md");
    expect(readFileSync(join(d, ".fico/rules/no-system-out.md"), "utf8")).toBe(
      `---\nglobs: "*.java"\ncondition: 'System\\.out\\.print'\n---\nDo not print with System.out. Use the @Slf4j logger.\n`
    );
  });

  it("several regexes become a - list, several globs one comma line", () => {
    const d = project();
    addRule("s", d, draft({ globs: ["*.java", "src/**/*.{kt,groovy}"], conditions: ["System\\.out\\.print", "printStackTrace\\("], bad: ["e.printStackTrace();"] }));
    const raw = readFileSync(join(d, ".fico/rules/no-system-out.md"), "utf8");
    expect(raw).toContain('globs: "*.java, src/**/*.{kt,groovy}"');
    expect(raw).toContain("condition:\n  - 'System\\.out\\.print'\n  - 'printStackTrace\\('\n");
  });

  it("creates the rules folder when the project has none", () => {
    const d = project();
    expect(existsSync(join(d, ".fico"))).toBe(false);
    addRule("s", d, draft());
    expect(existsSync(join(d, ".fico/rules/no-system-out.md"))).toBe(true);
  });

  it("the write-time guard really uses it: blocks the bad edit, lets the good one through", () => {
    const d = project();
    addRule("s", d, draft());
    expect(loadGuardRules(d).map((r) => r.file)).toEqual([".fico/rules/no-system-out.md"]);
    const guard = createRuleGuard(d);
    expect(() => guard.before("ses", "c1", "edit", { filePath: join(d, "A.java"), newString: 'System.out.println("hi");' })).toThrow(/Do not print with System\.out/);
    expect(() => guard.before("ses", "c2", "edit", { filePath: join(d, "A.java"), newString: 'log.info("hi");' })).not.toThrow();
    expect(() => guard.before("ses", "c3", "edit", { filePath: join(d, "notes.md"), newString: 'System.out.println("hi");' })).not.toThrow();
  });
});

describe("addRule — what it refuses, and says why", () => {
  const refused = (d: string, over: Partial<RuleDraft>) => {
    const out = addRule("s", d, draft(over));
    expect(out).toMatch(/^Not saved/);
    expect(existsSync(join(d, ".fico/rules/no-system-out.md"))).toBe(false);
    return out;
  };

  it("never overwrites: an existing rule of the same name, in any rules folder or subfolder", () => {
    const d = project();
    mkdirSync(join(d, ".fico/rules/sub"), { recursive: true });
    writeFileSync(join(d, ".fico/rules/sub/no-system-out.md"), "mine");
    const out = addRule("s", d, draft());
    expect(out).toMatch(/already exists/);
    expect(readFileSync(join(d, ".fico/rules/sub/no-system-out.md"), "utf8")).toBe("mine");
    expect(existsSync(join(d, ".fico/rules/no-system-out.md"))).toBe(false);
  });

  it("a name that is not a plain lowercase slug", () => {
    const d = project();
    for (const name of ["../evil", "a/b", "No-Caps", "", "a b", ".hidden", "x".repeat(80)]) {
      expect(addRule("s", d, draft({ name }))).toMatch(/^Not saved.*name/is);
      resetRuleAdd();
    }
    expect(existsSync(join(d, ".fico"))).toBe(false);
  });

  it("no globs (the rule would stop every write), or a glob that breaks the header", () => {
    const d = project();
    expect(refused(d, { globs: [] })).toMatch(/glob/i);
    expect(refused(d, { globs: ['*.java"\nmode: reference'] })).toMatch(/glob/i);
  });

  it("an invalid regex", () => {
    expect(refused(project(), { conditions: ["System(\\.out"] })).toMatch(/not a valid regex/i);
  });

  it("a regex that matches the empty string (it would match every write)", () => {
    expect(refused(project(), { conditions: ["a*"] })).toMatch(/empty/i);
  });

  it("a regex with a single quote, a newline, or no regex at all", () => {
    const d = project();
    expect(refused(d, { conditions: ["it's"] })).toMatch(/\\x27/);
    expect(refused(d, { conditions: ["a\nb"] })).toMatch(/one line/i);
    expect(refused(d, { conditions: [] })).toMatch(/condition/i);
  });

  it("empty or oversized rule text", () => {
    const d = project();
    expect(refused(d, { text: "  " })).toMatch(/text/i);
    expect(refused(d, { text: "x".repeat(2000) })).toMatch(/1500/);
  });

  it("a bad example the regex does not catch: names the example", () => {
    const out = refused(project(), { bad: ['System.out.println("x");', 'System . out . println("y");'] });
    expect(out).toContain(JSON.stringify('System . out . println("y");'));
    expect(out).not.toContain(JSON.stringify('System.out.println("x");')); // the one it did catch is not blamed
    expect(out).toMatch(/not matched/i);
  });

  it("a good example the regex catches: names the example, so the regex is too broad", () => {
    const out = refused(project(), { good: ["// System.out.print is banned here"] });
    expect(out).toContain("// System.out.print is banned here");
    expect(out).toMatch(/matched/i);
  });

  it("without at least one bad and one good example nothing is verified", () => {
    const d = project();
    expect(refused(d, { bad: [] })).toMatch(/bad_examples/);
    expect(refused(d, { good: [] })).toMatch(/good_examples/);
  });
});

describe("addRule — attempts", () => {
  it(`after ${MAX_TRIES} refusals in one session it says to stop; a save starts the count over`, () => {
    const d = project();
    const bad = draft({ conditions: ["Nothing"] });
    for (let i = 1; i < MAX_TRIES; i++) expect(addRule("s", d, bad)).toMatch(new RegExp(`attempt ${i}/${MAX_TRIES}`));
    const last = addRule("s", d, bad);
    expect(last).toMatch(/stop/i);
    expect(last).toMatch(/report/i);

    expect(addRule("other", d, bad)).toMatch(new RegExp(`attempt 1/${MAX_TRIES}`));
    expect(addRule("other", d, draft())).toContain("Saved");
    expect(addRule("other", d, draft({ name: "second", conditions: ["Nothing"] }))).toMatch(new RegExp(`attempt 1/${MAX_TRIES}`));
  });
});
