import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { completeStage, endSession, gateTool, getSession, noteToolResult, renderStageGuide, startSession } from "../workflow";

const SID = "ug-1";
const row = (className: string, methodName: string) => ({
  className,
  methodName,
  importInfo: `kr.co.openlabs.fico.framework.utils.${className}`,
  signature: `${className}.${methodName}(a, b)`,
});
const body = (data: unknown[]) => `Resource: x\nMIME: application/json\n${JSON.stringify({ message: { successCd: 0 }, data, success: true })}`;
const DATE_CLASS = body([row("DateUtils", "getDaysBetween"), row("DateUtils", "getAge")]);

const fetch = (uri: string, output: string, server = "fico-mcp") => noteToolResult(SID, "read_mcp_resource", { server, uri }, output);
const answer = (functions: Array<{ class: string; method: string }>, note = "DateUtils.getDaysBetween 을 쓰세요") =>
  completeStage(SID, { stage: "answer", note, functions });

beforeEach(() => {
  startSession(SID, "두 날짜 사이 일수 구하는 함수?", "/p");
});

afterEach(() => {
  endSession(SID);
});

describe("gate", () => {
  test("blocks writes, bash and task, allows the skill and fico-mcp reads", () => {
    for (const tool of ["write", "edit", "apply_patch", "bash", "task"]) expect(gateTool(SID, tool, {})).toMatch(/not allowed/);
    for (const tool of ["skill", "read_mcp_resource", "list_mcp_resources"]) expect(gateTool(SID, tool, {})).toBeNull();
  });

  test("is silent outside the workflow", () => {
    expect(gateTool("other", "write", {})).toBeNull();
  });

  test("the guide names the skill, the stage tool and both fico-mcp lookups", () => {
    const guide = renderStageGuide("answer");
    expect(guide).toContain("f-pb-utils-guide");
    expect(guide).toContain("f_pb_utils_guide_stage");
    expect(guide).toContain("fico://utils/{keyword}");
    expect(guide).toContain("fico://utils/class/{ClassName}");
  });
});

describe("answer", () => {
  test("refuses an answer before any fico-mcp lookup", () => {
    expect(answer([])).toMatch(/^Rejected: .*fico:\/\/utils/s);
    expect(getSession(SID)).toBeDefined();
  });

  test("refuses a missing note", () => {
    fetch("fico://utils/class/DateUtils", DATE_CLASS);
    expect(completeStage(SID, { stage: "answer", functions: [] })).toMatch(/^Rejected: .*note/);
  });

  test("refuses a function fico-mcp did not return", () => {
    fetch("fico://utils/class/DateUtils", DATE_CLASS);
    expect(answer([{ class: "StringUtils", method: "isEmpty" }])).toMatch(/^Rejected: .*StringUtils\.isEmpty.*fico:\/\/utils\/class\/StringUtils/s);
    expect(answer([{ class: "DateUtils", method: "getDaysDiff" }])).toMatch(/^Rejected: .*DateUtils\.getDaysDiff/s);
  });

  test("accepts functions from a keyword search, a class lookup or the full list, matching the class by simple name or FQCN", () => {
    fetch("fico://utils/mask", body([row("StringUtils", "masking")]));
    fetch("fico://utils/class/DateUtils", DATE_CLASS);
    expect(
      answer([
        { class: "StringUtils", method: "masking" },
        { class: "kr.co.openlabs.fico.framework.utils.DateUtils", method: "getAge" },
      ]),
    ).toMatch(/^Answer accepted/);
  });

  test("a failed or foreign lookup does not count", () => {
    fetch("fico://utils/class/DateUtils", 'Resource: x\nMIME: application/json\n{"error": "[401] Unauthorized", "status": 401}');
    fetch("fico://utils/class/DateUtils", DATE_CLASS, "other");
    fetch("fico://databases", DATE_CLASS);
    expect(answer([{ class: "DateUtils", method: "getDaysBetween" }])).toMatch(/^Rejected: .*fico:\/\/utils/s);
  });

  test("an empty but successful lookup allows a no-util answer, not a made-up function", () => {
    fetch("fico://utils/lzo", body([]));
    expect(answer([{ class: "CompressionUtils", method: "compressLzo" }])).toMatch(/^Rejected/);
    expect(answer([], "등록된 FICO Util 이 없습니다")).toMatch(/^Answer accepted/);
  });

  test("a verified answer closes the session", () => {
    fetch("fico://utils/class/DateUtils", DATE_CLASS);
    expect(answer([{ class: "DateUtils", method: "getDaysBetween" }])).toMatch(/^Answer accepted/);
    expect(getSession(SID)).toBeUndefined();
  });

  test("refuses the wrong stage name", () => {
    expect(completeStage(SID, { stage: "report" as never, note: "x" })).toMatch(/^Rejected: the current stage is answer/);
  });
});
