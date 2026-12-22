import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import { planEntries, writeEntries } from "../../sql-wiki/docs";
import { scanTarget } from "../../sql-wiki/scan";
import { project } from "../../sql-wiki/__tests__/fixtures";
import { REPORT_DIR, completeStage, endSession, gateTool, getSession, noteToolResult, noteUserMessage, search, startSession } from "../workflow";

const SID = "by-wiki";
const KEY = "shop/shop-online/postgres/online/OrderMapper/selectOrder";
const INPUTS = { db_id: "pg", dbms: "postgresql" as const, tables: ["od_tbt_ord"], query_types: ["select" as const] };
const SQL = "SELECT ord_no FROM od_tbt_ord WHERE 1=1 AND acnt_no = #{acntNo}";
let cwd: string;

beforeEach(() => {
  cwd = project();
  startSession(SID, "계좌별 주문 조회", cwd);
  noteToolResult(SID, "read_mcp_resource", { server: "fico-mcp", uri: "fico://databases/pg/tables/od_tbt_ord/info" }, "{}");
});
afterEach(() => {
  endSession(SID);
  fs.rmSync(cwd, { recursive: true, force: true });
});

const wiki = () => {
  const out = path.join(cwd, ".fico/kb/sqls");
  const scan = scanTarget(".", cwd, out);
  writeEntries(scan, planEntries(scan, out).entries, out);
};
const find = () => search(SID, cwd, { query: "주문", tables: ["od_tbt_ord"], dbms: "postgresql" });
const plan = (references?: string[]) => completeStage(SID, { stage: "plan", note: "p\n## 확인할 기준\n없음", inputs: { ...INPUTS, references } });
const approve = () => {
  noteUserMessage(SID, Date.now() + 1);
  return completeStage(SID, { stage: "plan", user_approved: true });
};
const explain = (sql: string, output: object, db_id = "pg") => noteToolResult(SID, "fico-mcp_explain_sql", {}, JSON.stringify(output), { db_id, sql });
const pass = () => completeStage(SID, { stage: "verify", result: "pass", note: "ok" });
const report = () => {
  completeStage(SID, { stage: "report", note: "done" });
  const dir = path.join(cwd, REPORT_DIR);
  return fs.readFileSync(path.join(dir, fs.readdirSync(dir)[0]!, "report.md"), "utf-8");
};

describe("plan", () => {
  test("needs a search, then a reference that came from it", () => {
    wiki();
    expect(plan()).toContain("search the SQL wiki first");
    find();
    expect(plan()).toContain(`- ${KEY}`);
    expect(plan(["made/up"])).toContain("did not come from");
    expect(plan([KEY])).toContain("Plan recorded");
    expect(approve()).toContain("SELECT ord_no FROM od_tbt_ord WHERE 1=1 AND ord_no = #{ordNo}");
  });

  test("a search without a query is refused and does not count", () => {
    expect(search(SID, cwd, {} as never)).toStartWith("Rejected");
    expect(plan()).toContain("search the SQL wiki first");
  });

  test("earlier reports are not read: they answer other requests", () => {
    for (const [tool, args] of [
      ["read", { filePath: `${cwd}/.fico/report/f-sql-query-by-wiki/report-1/report.md` }],
      ["grep", { pattern: "CNC_CNT", path: ".fico/report" }],
      ["glob", { pattern: "**/*.md", path: `${cwd}\\.fico\\report` }],
    ] as const) expect(gateTool(SID, tool, args)).toContain("earlier report");
    expect(gateTool(SID, "read", { filePath: `${cwd}/.fico/kb/sqls/index.md` })).toBeNull();
  });

  test("a search without the database is refused and does not count", () => {
    expect(search(SID, cwd, { query: "주문", tables: ["od_tbt_ord"] })).toContain("`dbms` is missing");
    expect(plan()).toContain("search the SQL wiki first");
  });

  test("without a wiki the schema alone is enough", () => {
    expect(find()).toContain("schema alone");
    expect(plan()).toContain("Plan recorded");
    expect(approve()).toContain("No similar SQL is followed");
    completeStage(SID, { stage: "generate", sql: SQL });
    explain(SQL, { valid: true });
    expect(pass()).toContain("Verification passed");
    expect(report()).toContain("참고 SQL: 없음");
  });

  test("a plan without inputs is shown the argument, filled with what was fetched", () => {
    find();
    expect(completeStage(SID, { stage: "plan", note: "p" })).toContain('"db_id":"pg","dbms":"oracle | postgresql","tables":["od_tbt_ord"]');
  });

  test("a plan must say what the request leaves open", () => {
    find();
    expect(completeStage(SID, { stage: "plan", note: "p", inputs: INPUTS })).toContain("## 확인할 기준");
    expect(getSession(SID)!.plan).toBeUndefined();
    expect(plan()).toContain("Plan recorded");
  });

  test('"none" is a valid answer when nothing found is similar', () => {
    wiki();
    find();
    expect(plan(["none"])).toContain("Plan recorded");
  });
});

describe("verify", () => {
  beforeEach(() => {
    wiki();
    find();
    plan([KEY]);
    approve();
  });

  test("a pass waits for EXPLAIN of exactly the submitted SQL", () => {
    completeStage(SID, { stage: "generate", sql: SQL });
    explain("SELECT 1", { valid: true });
    explain(SQL, { valid: true }, "other-db");
    expect(pass()).toContain("explain_sql");
    explain(`${SQL} ;`, { valid: true });
    expect(pass()).toContain("Verification passed");
    const text = report();
    expect(text).toContain(`참고 SQL: ${KEY}`);
    expect(text).toContain("통과 1, 오류 0, 확인 못 함 0");
  });

  test("a pass without a note is taken, a fail without one is not", () => {
    completeStage(SID, { stage: "generate", sql: SQL });
    explain(SQL, { valid: true });
    expect(completeStage(SID, { stage: "verify", result: "fail" })).toContain("needs a `note`");
    expect(completeStage(SID, { stage: "verify", result: "pass" })).toContain("Verification passed");
  });

  test("a database error goes back to generate with its message", () => {
    completeStage(SID, { stage: "generate", sql: SQL });
    explain(SQL, { valid: false, db_error: 'column "acnt_no" does not exist' });
    expect(pass()).toContain('column "acnt_no" does not exist');
    expect(getSession(SID)!.stage).toBe("generate");
  });

  test("without the tool or the database the run still ends, and the report says it was not checked", () => {
    completeStage(SID, { stage: "generate", sql: SQL });
    expect(pass()).toStartWith("Rejected");
    expect(pass()).toContain("Verification passed");
    expect(report()).toContain("확인 못 함 1");
  });

  test("SQL without WHERE 1=1 is refused even though valid", () => {
    const sql = "SELECT ord_no FROM od_tbt_ord WHERE acnt_no = #{acntNo}";
    completeStage(SID, { stage: "generate", sql });
    explain(sql, { valid: true });
    expect(pass()).toContain("WHERE 1=1");
  });

  test("a continue key joined with || goes back to generate", () => {
    const sql = "SELECT ord_no FROM od_tbt_ord WHERE 1=1 AND acnt_no || ord_no > #{acntNo} || #{ordNo} ORDER BY acnt_no, ord_no";
    completeStage(SID, { stage: "generate", sql });
    explain(sql, { valid: true });
    expect(pass()).toContain("`||`");
    expect(getSession(SID)!.stage).toBe("generate");
  });

  test("NOT IN over a column the fetched schema allows to be NULL goes back to generate", () => {
    const columns = [{ name: "ord_no", type: "CHAR(10)", nullable: false }, { name: "org_ord_no", type: "CHAR(10)", nullable: true }];
    noteToolResult(SID, "read_mcp_resource", { uri: "fico://databases/pg/tables/od_tbt_ord/info" }, JSON.stringify({ tables_info: [{ table_name: "od_tbt_ord", primary_key: ["ord_no"], columns }] }));
    const sql = "SELECT ord_no FROM od_tbt_ord WHERE 1=1 AND ord_no NOT IN (SELECT org_ord_no FROM od_tbt_ord)";
    completeStage(SID, { stage: "generate", sql });
    explain(sql, { valid: true });
    expect(pass()).toContain("NOT EXISTS");
  });
});
