import { describe, expect, test } from "bun:test";
import { addedLines, applyPreexisting, verdict, type Finding } from "../contract";
import { targetVars } from "../evidence/template";

const diff = ["@@ -1,3 +1,4 @@", " a", "+b", " c", "-d", "+e", "@@ -20 +30,2 @@", " x", "+y"].join("\n");
const f = (over: Partial<Finding>): Finding => ({
  category: "correctness", severity: "blocker", file: "A.java", rule: "r", message: "m", preexisting: true, ...over,
});

describe("pre-existing findings", () => {
  test("addedLines reads new-side line numbers of + rows", () => {
    expect([...addedLines(diff)]).toEqual([2, 4, 31]);
  });

  test("an old blocker is tagged and does not fail the gate", () => {
    const out = applyPreexisting([f({ line: 1 })], diff, "ko");
    expect(out[0]!.message).toBe("[기존] m");
    expect(verdict(out, "nit")).toEqual({ pass: true, failing: 0 });
  });

  test("tagging twice keeps one tag", () => {
    const once = applyPreexisting([f({ line: 1 })], diff, "ko");
    expect(applyPreexisting(once, diff, "ko")[0]!.message).toBe("[기존] m");
  });

  test("an old non-blocker is dropped", () => {
    expect(applyPreexisting([f({ severity: "major", line: 1 })], diff, "ko")).toEqual([]);
  });

  test("an added line cannot be called pre-existing", () => {
    const out = applyPreexisting([f({ line: 2 })], diff, "ko");
    expect(out[0]).toMatchObject({ message: "m", preexisting: undefined });
    expect(verdict(out, "blocker").pass).toBe(false);
  });

  test("without a diff (whole/segment review) the flag is ignored", () => {
    const out = applyPreexisting([f({ severity: "minor", line: 1 })], undefined, "ko");
    expect(out).toHaveLength(1);
    expect(out[0]!.preexisting).toBeUndefined();
  });

  test("only diff mode tells the reviewer to limit to this change", () => {
    expect(targetVars("diff", "d").review_instruction).toContain("preexisting");
    expect(targetVars("whole", "d").review_instruction).not.toContain("preexisting");
    expect(targetVars("segment", "d", { start: 1, end: 2 }).review_instruction).not.toContain("preexisting");
  });
});
