import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import { type SqlWikiDocInput, completeStage, endSession, gateTool, getSession, noteUserMessage, startSession } from "../workflow";
import { XML_PG, project, write } from "./fixtures";

const SID = "kb-1";
let root: string;
beforeEach(() => {
  root = project();
  startSession(SID, "", root);
});
afterEach(() => endSession(SID));

const doc = (key: string): SqlWikiDocInput => ({ key, description: "d", domain: "od", category: "ord", category_name: "주문", result_shape: "single", purpose: "p", search_when: "w" });
const keys = () => getSession(SID)!.batch;
const plan = (inputs = {}) => completeStage(SID, { stage: "plan", note: "계획", inputs });
const approve = () => {
  noteUserMessage(SID, Date.now() + 1000);
  return completeStage(SID, { stage: "plan", user_approved: true });
};
const describeBatch = () => completeStage(SID, { stage: "describe", docs: keys().map(doc) });
const out = () => path.join(root, ".fico/kb/sqls");

describe("plan", () => {
  test("reports counts and writes nothing before approval", () => {
    const result = plan();
    expect(result).toContain("statement 4개");
    expect(result).toContain("설명할 것 4개");
    expect(result).toContain(out());
    expect(fs.existsSync(out())).toBe(false);
    expect(completeStage(SID, { stage: "plan", user_approved: true })).toStartWith("Rejected");
    expect(gateTool(SID, "read", {})).toContain("waiting");
  });

  test("output folder: argument, then config, then default", () => {
    write(root, ".fico/config/fico_ai.json", '{"sqlWiki":{"dir":"docs/sqls"}}');
    expect(plan()).toContain(path.join(root, "docs/sqls"));
    expect(plan({ out_dir: "elsewhere" })).toContain(path.join(root, "elsewhere"));
  });

  test("refuses a target without statements, a missing target and a file as output", () => {
    fs.mkdirSync(path.join(root, "empty"));
    expect(plan({ target: "empty" })).toStartWith("Rejected");
    expect(plan({ target: "nope" })).toStartWith("Rejected");
    write(root, "afile", "x");
    expect(plan({ out_dir: "afile" })).toStartWith("Rejected");
  });

  test("writes and bash are refused", () => {
    for (const tool of ["write", "edit", "bash"]) expect(gateTool(SID, tool, {})).toContain("not allowed");
    expect(gateTool(SID, "read", {})).toBeNull();
  });
});

describe("describe and report", () => {
  test("approval writes skeletons and hands out the batch with its SQL", () => {
    plan();
    const result = approve();
    expect(result).toContain("SELECT ord_no FROM od_tbt_ord");
    expect(result).toContain("OrderService.find");
    expect(keys()).toHaveLength(4);
    expect(fs.existsSync(path.join(out(), `${keys()[0]}.md`))).toBe(true);
  });

  test("a missing key or field is refused, nothing is applied", () => {
    plan();
    approve();
    const [first, ...rest] = keys();
    expect(completeStage(SID, { stage: "describe", docs: rest.map(doc) })).toContain(first!);
    const bad = keys().map(doc);
    bad[0]!.search_when = " ";
    expect(completeStage(SID, { stage: "describe", docs: bad })).toContain("search_when");
    expect(completeStage(SID, { stage: "describe", docs: [...keys().map(doc), doc("x/y")] })).toContain("x/y");
    expect(fs.readFileSync(path.join(out(), `${first}.md`), "utf-8")).toContain("described: false");
    expect(completeStage(SID, { stage: "describe" })).toContain(first!);
  });

  test("all described leads to the report, and a rerun has nothing to describe", () => {
    plan();
    approve();
    expect(describeBatch()).toContain('stage "report"');
    const result = completeStage(SID, { stage: "report", note: "요약" });
    const file = /Report written: (.+)/.exec(result)![1]!;
    expect(fs.readFileSync(file, "utf-8")).toContain("요약");
    expect(getSession(SID)).toBeUndefined();

    startSession(SID, "", root);
    expect(plan()).toContain("설명할 것 0개");
    expect(approve()).toContain('stage "report"');
  });

  test("batches of 10, at most 100 a run", () => {
    const many = Array.from({ length: 105 }, (_, i) => `<select id="s${i}">SELECT a FROM t_${i}</select>`).join("\n");
    write(root, XML_PG, `<mapper namespace="z.Many">${many}</mapper>`);
    expect(plan({ target: XML_PG })).toContain("이번에 100개");
    approve();
    let batches = 0;
    while (getSession(SID)!.stage === "describe") {
      expect(keys().length).toBeLessThanOrEqual(10);
      describeBatch();
      batches++;
    }
    expect(batches).toBe(10);
    const report = completeStage(SID, { stage: "report", note: "n" });
    expect(fs.readFileSync(/Report written: (.+)/.exec(report)![1]!, "utf-8")).toContain("남은 설명: 5개");
  });
});
