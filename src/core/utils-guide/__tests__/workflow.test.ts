import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { completeStage, endSession, gateTool, getSession, noteToolResult, renderStageGuide, startSession } from "../workflow";

const SID = "ug-1";
const GUIDE = "/p/.opencode/skills/f-pb-fico-utils-guide/references/fico-fwk-core/dateutils-guide.en.md";
const DATE_SECTION = "### getDaysBetween(String, String)\n```java\npublic static int getDaysBetween(String fromDate, String toDate)\n```";
let cwd: string;

const read = (filePath: string, output: string) => noteToolResult(SID, "read", {}, output, { filePath });
const answer = (functions: Array<{ class: string; method: string }>, note = "DateUtils.getDaysBetween 을 쓰세요") =>
  completeStage(SID, { stage: "answer", note, functions });

function readReport(): string {
  const root = path.join(cwd, ".fico", "report", "f-pb-fico-utils-guide");
  return fs.readFileSync(path.join(root, fs.readdirSync(root)[0]!, "report.md"), "utf-8");
}

beforeEach(() => {
  cwd = fs.mkdtempSync(path.join(os.tmpdir(), "utils-guide-"));
  startSession(SID, "두 날짜 사이 일수 구하는 함수?", cwd);
});

afterEach(() => {
  endSession(SID);
  fs.rmSync(cwd, { recursive: true, force: true });
});

describe("gate", () => {
  test("blocks writes, bash and task, allows reading", () => {
    for (const tool of ["write", "edit", "apply_patch", "bash", "task"]) expect(gateTool(SID, tool, {})).toMatch(/not allowed/);
    for (const tool of ["skill", "read", "grep", "glob"]) expect(gateTool(SID, tool, {})).toBeNull();
  });

  test("is silent outside the workflow", () => {
    expect(gateTool("other", "write", {})).toBeNull();
  });

  test("the guide names the skill and the stage tool", () => {
    const guide = renderStageGuide("answer");
    expect(guide).toContain("f-pb-fico-utils-guide");
    expect(guide).toContain("f_pb_fico_utils_guide_stage");
  });
});

describe("answer", () => {
  test("refuses an answer before any guide was read", () => {
    expect(answer([])).toMatch(/^Rejected: .*no guide/);
    expect(getSession(SID)).toBeDefined();
  });

  test("refuses a missing note", () => {
    read(GUIDE, DATE_SECTION);
    expect(completeStage(SID, { stage: "answer", functions: [] })).toMatch(/^Rejected: .*note/);
  });

  test("refuses a function whose guide was not read", () => {
    read(GUIDE, DATE_SECTION);
    expect(answer([{ class: "StringUtils", method: "isEmpty" }])).toMatch(/^Rejected: .*stringutils-guide\.en\.md/s);
  });

  test("refuses a method that is not in what was read of its guide", () => {
    read(GUIDE, DATE_SECTION);
    expect(answer([{ class: "DateUtils", method: "getDaysDiff" }])).toMatch(/^Rejected: .*DateUtils\.getDaysDiff/s);
  });

  test("a grep hit counts as reading that guide", () => {
    noteToolResult(SID, "grep", {}, `Found 1 matches\n${GUIDE}:\n  Line 120: public static int getDaysBetween(String fromDate, String toDate)`, { pattern: "Between" });
    expect(answer([{ class: "DateUtils", method: "getDaysBetween" }])).toMatch(/^Report written/);
  });

  test("reads of other files do not count", () => {
    read("/p/src/Foo.java", "getDaysBetween(");
    expect(answer([{ class: "DateUtils", method: "getDaysBetween" }])).toMatch(/^Rejected/);
  });

  test("a verified answer writes the report and closes the session", () => {
    read(GUIDE, DATE_SECTION);
    const result = answer([{ class: "DateUtils", method: "getDaysBetween" }]);
    expect(result).toMatch(/^Report written: .*report\.md/);
    expect(getSession(SID)).toBeUndefined();
    const report = readReport();
    expect(report).toContain("두 날짜 사이 일수 구하는 함수?");
    expect(report).toContain("DateUtils.getDaysBetween");
    expect(report).toContain("dateutils-guide.en.md");
    expect(report).toContain("DateUtils.getDaysBetween 을 쓰세요");
  });

  test("an answer with no function (no util exists) is accepted once a guide was read", () => {
    read(GUIDE, DATE_SECTION);
    expect(answer([], "해당 기능의 FICO Util 은 없습니다")).toMatch(/^Report written/);
  });

  test("refuses the wrong stage name", () => {
    expect(completeStage(SID, { stage: "report" as never, note: "x" })).toMatch(/^Rejected: the current stage is answer/);
  });
});
