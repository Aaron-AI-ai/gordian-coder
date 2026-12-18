import { describe, expect, test, beforeEach, afterEach } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createJavaEditGuard, javaSyntaxProblem } from "../java-edit-guard";

const GOOD = "class A {\n  int x = 1;\n  int y = 2;\n}\n";
const MISSING_SEMI = "class A {\n  int x = 1\n  int y = 2;\n}\n";
const MISSING_BRACE = "class A {\n  void f() {\n}\n";

describe("javaSyntaxProblem", () => {
  test("valid source has no problem", () => {
    expect(javaSyntaxProblem(GOOD)).toBeNull();
  });
  test("names the line of a syntax error", () => {
    expect(javaSyntaxProblem(MISSING_SEMI)).toMatch(/line 3/);
  });
  test("an unclosed block is reported at the end of the file", () => {
    expect(javaSyntaxProblem(MISSING_BRACE)).toMatch(/end of the file/);
  });
});

describe("createJavaEditGuard", () => {
  let dir: string;
  let file: string;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "jeg-"));
    file = join(dir, "A.java");
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  const edit = (guard: ReturnType<typeof createJavaEditGuard>, next: string, tool = "edit", id = "c1") => {
    const args = { filePath: file };
    guard.before(id, tool, args);
    writeFileSync(file, next);
    return guard.after(id, tool);
  };

  test("warns when an edit breaks a file that parsed before", () => {
    writeFileSync(file, GOOD);
    const note = edit(createJavaEditGuard(dir), MISSING_SEMI);
    expect(note).toContain("A.java");
    expect(note).toMatch(/line 3/);
    expect(note).toMatch(/parsed before/);
  });

  test("stays silent when the edit keeps the file valid", () => {
    writeFileSync(file, GOOD);
    expect(edit(createJavaEditGuard(dir), GOOD.replace("2", "3"))).toBeUndefined();
  });

  test("stays silent when the file was already broken before the edit", () => {
    writeFileSync(file, MISSING_SEMI);
    expect(edit(createJavaEditGuard(dir), MISSING_BRACE)).toBeUndefined();
  });

  test("warns when a new file is written broken", () => {
    expect(edit(createJavaEditGuard(dir), MISSING_SEMI, "write")).toContain("A.java");
  });

  test("ignores other tools and non-java files", () => {
    writeFileSync(file, GOOD);
    const guard = createJavaEditGuard(dir);
    expect(guard.before("c", "bash", { filePath: file })).toBeUndefined();
    expect(guard.after("c", "bash")).toBeUndefined();
    const txt = join(dir, "a.txt");
    writeFileSync(txt, "x");
    guard.before("d", "edit", { filePath: txt });
    writeFileSync(txt, "{{{");
    expect(guard.after("d", "edit")).toBeUndefined();
  });

  test("resolves a relative path against the project directory", () => {
    writeFileSync(file, GOOD);
    const guard = createJavaEditGuard(dir);
    guard.before("r", "edit", { filePath: "A.java" });
    writeFileSync(file, MISSING_SEMI);
    expect(guard.after("r", "edit")).toContain("A.java");
  });

  test("an after call without a matching before does nothing", () => {
    writeFileSync(file, MISSING_SEMI);
    expect(createJavaEditGuard(dir).after("none", "edit")).toBeUndefined();
  });
});
