import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import { completeStage, endSession, gateTool, getSession, noteUserMessage, startSession } from "../workflow";
import * as enrich from "../enrich";
import { UNIT_REJECT_LIMIT, unitCall, unitLooping } from "../units";
import { project, write } from "./fixtures";

const SID = "kb-1";
let root: string;
beforeEach(() => {
  root = project();
  startSession(SID, "", root);
});
afterEach(() => endSession(SID));

const doc = (key: string) => ({ key, description: `${key} 설명` });
const PG = "shop/shop-online/postgres/online/OrderMapper";
const plan = (inputs = {}) => completeStage(SID, { stage: "plan", note: "계획", inputs });
const approve = () => {
  noteUserMessage(SID, Date.now() + 1000);
  return completeStage(SID, { stage: "plan", user_approved: true });
};
const out = () => path.join(root, ".fico/kb/sqls");
const read = (file: string) => fs.readFileSync(path.join(out(), file), "utf-8");
const keys = () => getSession(SID)!.run!.keys;
/** `n` more statements in one XML. */
const many = (n: number) => write(root, "shop-online/src/main/resources/mapper/Many.xml", `<mapper namespace="z.Many">${Array.from({ length: n }, (_, i) => `<select id="q${i}">SELECT ${i} FROM t</select>`).join("")}</mapper>`);

describe("plan", () => {
  test("reports counts and writes nothing before approval", () => {
    const result = plan();
    expect(result).toContain("statement 4개");
    expect(result).toContain("전체 4, 설명 완료 0, 남음 4");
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
  test("approval writes every document and lists a small rest inline", () => {
    plan();
    const result = approve();
    expect(result).toContain("SELECT ord_no FROM od_tbt_ord");
    expect(result).toContain("OrderService.java:11");
    expect(result).not.toContain("subagent per unit");
    expect(result).not.toContain("[열기]");
    expect(keys()).toHaveLength(4);
    expect(gateTool(SID, "task", { subagent_type: "f-sql-wiki-worker" })).toBeNull();
    expect(gateTool(SID, "task", { subagent_type: "general" })).toContain("Only the f-sql-wiki-worker");
    expect(gateTool(SID, "task", {})).toContain("Only the f-sql-wiki-worker");
    expect(gateTool(SID, "write", {})).toContain("not allowed");
  });

  test("what is sent is saved at once; a new session continues with the rest", () => {
    plan();
    approve();
    const [first, second] = keys();
    expect(completeStage(SID, { stage: "describe", docs: [doc(first!), doc("x/y"), { key: second!, description: " " }] })).toContain("Saved 1.");
    expect(read(`${first}.md`)).toContain(`${first} 설명`);
    expect(completeStage(SID, { stage: "describe", docs: [doc("x/y")] })).toStartWith("Rejected");
    expect(fs.readFileSync(path.join(root, ".fico/report/f-sql-wiki/progress.md"), "utf-8")).toContain("완료 1, 남음 3");
    endSession(SID);
    startSession(SID, "", root);
    expect(plan()).toContain("전체 4, 설명 완료 1, 남음 3");
  });

  test("all described leads to the report, and the indexes carry the descriptions", () => {
    plan();
    approve();
    expect(completeStage(SID, { stage: "describe", docs: keys().map(doc) })).toContain("Current stage: report");
    expect(read(`${PG}/index.md`)).toContain("설명");
    expect(completeStage(SID, { stage: "report", note: "끝" })).toContain("Report written");
    startSession(SID, "", root);
    expect(plan()).toContain("남음 0");
    expect(approve()).toContain("Current stage: report");
  });

  test("a large rest is split into units for subagents, with no limit per run", () => {
    many(130);
    plan();
    const result = approve();
    expect(keys()).toHaveLength(134);
    expect(result).toContain("남음 134");
    expect(result).toContain("unit 7:");
    expect(result).not.toContain("unit 9:");
    expect(result).not.toContain("SELECT 7 FROM t");
    expect(completeStage(SID, { stage: "describe", self: true })).toContain("### ");
  });

  test("asking again without docs is rejected, so the loop guard can stop it", () => {
    plan();
    approve();
    expect(completeStage(SID, { stage: "describe" })).toContain("남음 4");
    for (let i = 0; i < 2; i++) expect(completeStage(SID, { stage: "describe" })).toStartWith("Rejected: no `docs`");
    completeStage(SID, { stage: "describe", docs: [doc(keys()[0]!)] });
    expect(completeStage(SID, { stage: "describe" })).toContain("남음 3");
  });

  test("the subagent tool reads and saves only the keys of an approved run", () => {
    plan();
    expect(unitCall({ mode: "describe", wiki: path.join(root, "other"), keys: [] })).toStartWith("Rejected");
    approve();
    const [first] = keys();
    expect(unitCall({ mode: "describe", wiki: out(), keys: [first!, "../../settings"] })).toContain(first!);
    expect(unitCall({ mode: "describe", wiki: out(), keys: ["../../settings"] })).toStartWith("Rejected");
    expect(unitCall({ mode: "describe", wiki: out(), docs: [doc("../x")] })).toStartWith("Rejected");
    expect(unitCall({ mode: "describe", wiki: out(), docs: keys().map(doc) })).toStartWith("Saved 4.");
    expect(completeStage(SID, { stage: "describe" })).toContain("Current stage: report");
  });

  test("a worker that sends neither keys nor docs is told what to send, and stopped when it repeats", () => {
    plan();
    approve();
    const empty = unitCall({ mode: "describe", wiki: out() });
    expect(empty).toStartWith("Rejected");
    expect(empty).toContain("`keys`");
    expect(unitCall({ mode: "describe", wiki: out(), keys: [] })).toStartWith("Rejected");
    for (let i = 1; i < UNIT_REJECT_LIMIT; i++) expect(unitLooping("w1", empty)).toBe(false);
    expect(unitLooping("w1", empty)).toBe(true);
    // an accepted call, or another session, starts the count again
    expect(unitLooping("w2", empty)).toBe(false);
    expect(unitLooping("w2", "Saved 4.")).toBe(false);
    for (let i = 1; i < UNIT_REJECT_LIMIT; i++) expect(unitLooping("w2", empty)).toBe(false);
  });

  test("the unit tool is closed once the workflow reports", () => {
    plan();
    approve();
    const all = keys();
    completeStage(SID, { stage: "describe", docs: all.map(doc) });
    completeStage(SID, { stage: "report", note: "done" });
    expect(unitCall({ mode: "describe", wiki: out(), docs: [doc(all[0]!)] })).toStartWith("Rejected");
  });
});

describe("enrich", () => {
  const EID = "kb-e";
  const detail = (key: string) => ({ key, domain: "od", category: "ord", category_name: "주문", result_shape: "single" as const, purpose: "p", search_when: "w" });
  const enrichPlan = (inputs = {}) => enrich.completeStage(EID, { stage: "plan", note: "계획", inputs });
  const enrichApprove = () => {
    enrich.noteUserMessage(EID, Date.now() + 1000);
    return enrich.completeStage(EID, { stage: "plan", user_approved: true });
  };
  beforeEach(() => {
    plan();
    approve();
    enrich.startSession(EID, "", root);
  });
  afterEach(() => enrich.endSession(EID));

  test("needs only the wiki, writes the detail, and skips it next time", () => {
    fs.rmSync(path.join(root, "shop-online"), { recursive: true });
    expect(enrichPlan({ path: PG })).toContain("상세 설명할 것 2개");
    expect(enrichApprove()).toContain("SELECT ord_no FROM od_tbt_ord");
    const run = enrich.getSession(EID)!.run!;
    expect(enrich.completeStage(EID, { stage: "describe", docs: run.keys.map(detail) })).toContain("Current stage: report");
    expect(read(`${PG}/selectOrder.md`)).toContain("언제 참고하나");
    expect(enrich.completeStage(EID, { stage: "report", note: "끝" })).toContain("Report written");
    enrich.startSession(EID, "", root);
    expect(enrichPlan({ path: PG })).toStartWith("Rejected: nothing to enrich");
  });

  test("starts only its own worker subagent", () => {
    enrichPlan({ path: PG });
    enrichApprove();
    expect(enrich.gateTool(EID, "task", { subagent_type: "general" })).toContain("Only the f-sql-wiki-worker");
    expect(enrich.gateTool(EID, "task", { subagent_type: "f-sql-wiki-worker" })).toBeNull();
  });

  test("refuses a folder outside the wiki and a place that is no wiki", () => {
    expect(enrichPlan({ path: "shop-online" })).toStartWith("Rejected");
    expect(enrichPlan({ path: "../../.." })).toStartWith("Rejected");
    expect(enrichPlan({ wiki: "shop-online" })).toStartWith("Rejected");
  });
});
