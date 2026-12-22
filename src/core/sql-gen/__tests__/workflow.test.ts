import { SQL_WIKI_STEP } from "../../sql-wiki/consume";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  MAX_REWORK,
  MAX_WAIT_CALLS,
  STAGES,
  completeStage,
  endSession,
  gateTool,
  getSession,
  noteToolResult,
  noteUserMessage,
  renderStageGuide,
  startSession,
  takeAbortRequest,
} from "../workflow";
import { fillTemplate } from "./fixtures";

const SID = "sql-1";
const INPUTS = { db_id: "local", dbms: "postgresql" as const, tables: ["emp", "dept"], query_types: ["select" as const, "update" as const] };
const GOOD_SQL = `${fillTemplate("select-where.sql")};\n${fillTemplate("update-where.sql", "dept")};`;
const INFO_OK = '{"success": true, "data": {"columns": []}}';
let cwd: string;

const info = (db: string, tables: string, output = INFO_OK) =>
  noteToolResult(SID, "read_mcp_resource", { server: "fico-mcp", uri: `fico://databases/${db}/tables/${tables}/info` }, output);

beforeEach(() => {
  cwd = fs.mkdtempSync(path.join(os.tmpdir(), "sql-gen-"));
  startSession(SID, "emp 와 dept 조회/수정 쿼리", cwd);
});

afterEach(() => {
  endSession(SID);
  fs.rmSync(cwd, { recursive: true, force: true });
});

const done = (input: Parameters<typeof completeStage>[1]) => completeStage(SID, input);
const submit = (inputs: object = INPUTS) => done({ stage: "plan", note: "the plan", inputs: inputs as typeof INPUTS });

function approvePlan(): void {
  info("local", "emp,dept");
  submit();
  noteUserMessage(SID, Date.now() + 1);
  done({ stage: "plan", user_approved: true });
}

function reachVerify(sql = GOOD_SQL): void {
  approvePlan();
  done({ stage: "generate", sql });
}

function readReport(): string {
  const root = path.join(cwd, ".fico", "report", "f-sql-query-gen");
  return fs.readFileSync(path.join(root, fs.readdirSync(root)[0]!, "report.md"), "utf-8");
}

describe("stage graph", () => {
  test("stages are plan, generate, verify, report", () => {
    expect(Object.keys(STAGES)).toEqual(["plan", "generate", "verify", "report"]);
    expect(renderStageGuide("plan")).toContain("[f-sql-query-gen] Current stage: plan (plan → generate → verify → report)");
  });

  test("write, bash and task are blocked in every stage", () => {
    for (const stage of ["plan", "generate", "verify", "report"] as const) {
      for (const tool of ["write", "edit", "apply_patch", "bash", "task"]) expect(STAGES[stage].blocked).toContain(tool);
    }
    approvePlan();
    for (const tool of ["write", "bash", "task"]) expect(gateTool(SID, tool, { filePath: "x" })).toContain("generate");
    done({ stage: "generate", sql: GOOD_SQL });
    for (const tool of ["write", "bash", "task"]) expect(gateTool(SID, tool, { filePath: "x" })).toContain("verify");
    done({ stage: "verify", result: "pass", note: "ok" });
    for (const tool of ["write", "bash", "task"]) expect(gateTool(SID, tool, { filePath: "x" })).toContain("report");
  });

  test("read-only tools pass the gate", () => {
    expect(gateTool(SID, "read", { filePath: "x" })).toBeNull();
    expect(gateTool(SID, "read_mcp_resource", {})).toBeNull();
  });
});

describe("plan gate", () => {
  test("a plan without any schema fetch is refused", () => {
    const out = submit();
    expect(out).toContain("not fetched");
    expect(out).toContain("local/emp");
    expect(getSession(SID)!.plan).toBeUndefined();
  });

  test("a failed fetch does not count", () => {
    info("local", "emp,dept", '{"success": false, "error": "no such table"}');
    info("local", "emp,dept", "Failed to read MCP resource: boom");
    expect(submit()).toContain("not fetched");
  });

  test("a fetch from another server or for another db does not count", () => {
    noteToolResult(SID, "read_mcp_resource", { server: "other", uri: "fico://databases/local/tables/emp,dept/info" }, INFO_OK);
    info("prod", "emp,dept");
    expect(submit()).toContain("not fetched");
  });

  test("only some of the planned tables fetched names the missing one", () => {
    info("local", "emp");
    const out = submit();
    expect(out).toContain("local/dept");
    expect(out).not.toContain("local/emp");
    expect(getSession(SID)!.plan).toBeUndefined();
  });

  test("comma lists, encoded commas, spaces and case are matched", () => {
    info("local", "EMP%2C%20Dept");
    expect(submit()).toContain("Plan recorded");
  });

  test("separate fetches add up", () => {
    info("local", "emp");
    info("local", "dept");
    expect(submit()).toContain("Plan recorded");
  });

  test("a complete fetch records the plan", () => {
    info("local", "emp,dept");
    expect(submit()).toContain("Plan recorded");
    expect(getSession(SID)!.plan).toBe("the plan");
  });

  test.each([
    ["db_id", { db_id: " " }],
    ["dbms", { dbms: "mysql" }],
    ["tables", { tables: ["{table}"] }],
    ["query_types", { query_types: [] }],
    ["query_types", { query_types: ["merge"] }],
  ])("a bad %s is refused", (field, bad) => {
    info("local", "emp,dept");
    const out = submit({ ...INPUTS, ...bad });
    expect(out).toContain("Rejected");
    expect(out).toContain(field);
    expect(getSession(SID)!.plan).toBeUndefined();
  });

  test("tables left out are the fetched ones; what the session cannot know is still asked", () => {
    info("local", "emp,dept");
    expect(submit({ ...INPUTS, tables: undefined })).toContain('tables=["emp","dept"]');
    expect(getSession(SID)!.inputs!.tables).toEqual(["emp", "dept"]);
  });

  test("a call without inputs is refused for what the session does not know, not for the fetched tables", () => {
    info("local", "emp");
    const out = submit({});
    expect(out).toContain("dbms");
    expect(out).not.toContain("- tables");
    expect(out).not.toContain("- db_id");
  });

  test("tools are refused while the plan waits; repeated calls request an abort", () => {
    info("local", "emp,dept");
    submit();
    expect(gateTool(SID, "read", { filePath: "x" })).toContain("END YOUR TURN");
    for (let i = 1; i < MAX_WAIT_CALLS; i++) gateTool(SID, "read", {});
    expect(takeAbortRequest(SID)).toBe(true);
    expect(takeAbortRequest(SID)).toBe(false);
  });

  test("approving with a reworded note and only some inputs approves the recorded plan", () => {
    info("local", "emp,dept");
    submit();
    noteUserMessage(SID, Date.now() + 1);
    done({ stage: "plan", note: "short restatement", inputs: { dbms: "postgresql" } as typeof INPUTS, user_approved: true });
    expect(getSession(SID)!.stage).toBe("generate");
  });

  test("approval needs a real user message", () => {
    info("local", "emp,dept");
    submit();
    expect(done({ stage: "plan", user_approved: true })).toContain("not replied");
    noteUserMessage(SID, Date.now() + 1);
    done({ stage: "plan", user_approved: true });
    expect(getSession(SID)!.stage).toBe("generate");
  });

  test("a stage tool call for another stage is rejected", () => {
    expect(done({ stage: "verify", result: "pass", note: "x" })).toContain("current stage is plan");
  });
});

describe("generate and verify", () => {
  test("an empty or blank sql is refused", () => {
    approvePlan();
    expect(done({ stage: "generate" })).toContain("sql");
    expect(done({ stage: "generate", sql: "  \n" })).toContain("sql");
    expect(getSession(SID)!.stage).toBe("generate");
  });

  test("a sql is stored and moves to verify", () => {
    reachVerify();
    expect(getSession(SID)!.stage).toBe("verify");
    expect(getSession(SID)!.sql).toBe(GOOD_SQL);
  });

  test("verify without result is a pass the plugin judges; a pass still needs a note here", () => {
    reachVerify();
    expect(done({ stage: "verify" })).toContain("note");
    expect(done({ stage: "verify", note: "ok" })).toContain("Verification passed");
  });

  test("verify pass on good SQL moves to report", () => {
    reachVerify();
    done({ stage: "verify", result: "pass", note: "ok" });
    expect(getSession(SID)!.stage).toBe("report");
  });

  test("verify fail goes back to generate and counts as rework", () => {
    reachVerify();
    const out = done({ stage: "verify", result: "fail", note: "wrong column" });
    expect(out).toContain("wrong column");
    expect(getSession(SID)!.stage).toBe("generate");
    expect(getSession(SID)!.rework).toBe(1);
  });

  test("verify pass is overruled by the mechanical check and goes back to generate", () => {
    reachVerify("SELECT * FROM emp WHERE 1=1");
    const out = done({ stage: "verify", result: "pass", note: "ok" });
    expect(out).toContain("SELECT *");
    expect(getSession(SID)!.stage).toBe("generate");
    expect(getSession(SID)!.rework).toBe(1);
  });

  test("a table outside the plan is overruled", () => {
    reachVerify("SELECT a FROM salary WHERE 1=1");
    expect(done({ stage: "verify", result: "pass", note: "ok" })).toContain("salary");
  });

  test("a rework resubmits the sql", () => {
    reachVerify("DELETE FROM emp");
    done({ stage: "verify", result: "pass", note: "ok" });
    done({ stage: "generate", sql: "DELETE FROM emp WHERE id = #{id}" });
    done({ stage: "verify", result: "pass", note: "ok" });
    expect(getSession(SID)!.stage).toBe("report");
    expect(getSession(SID)!.rework).toBe(1);
  });

  test("rework limit leads to an INCOMPLETE report", () => {
    reachVerify();
    for (let i = 0; i < MAX_REWORK; i++) {
      done({ stage: "verify", result: "fail", note: "bad" });
      done({ stage: "generate", sql: GOOD_SQL });
    }
    expect(done({ stage: "verify", result: "fail", note: "bad" })).toContain("INCOMPLETE");
    expect(getSession(SID)!.stage).toBe("report");
    done({ stage: "report", note: "s" });
    expect(readReport()).toContain("미완료");
  });
});

describe("report", () => {
  test("report needs a note", () => {
    reachVerify();
    done({ stage: "verify", result: "pass", note: "ok" });
    expect(done({ stage: "report" })).toContain("note");
    expect(getSession(SID)!.stage).toBe("report");
  });

  test("report writes the file with the SQL and closes the session", () => {
    reachVerify();
    done({ stage: "verify", result: "pass", note: "rule findings" });
    const out = done({ stage: "report", note: "made two queries" });
    const report = readReport();
    for (const text of [
      "# f-sql-query-gen 리포트",
      "emp 와 dept 조회/수정 쿼리",
      "local",
      "postgresql",
      "emp, dept",
      "the plan",
      "```sql\n" + GOOD_SQL + "\n```",
      "rule findings",
      "- 재작업 횟수: 0",
      "made two queries",
    ]) expect(report).toContain(text);
    expect(out).toContain("Report written");
    expect(out).toContain(GOOD_SQL);
    expect(getSession(SID)).toBeUndefined();
    expect(gateTool(SID, "write", { filePath: "x" })).toBeNull();
  });

  test("the report is the only file written and sits under the report dir", () => {
    reachVerify();
    done({ stage: "verify", result: "pass", note: "ok" });
    done({ stage: "report", note: "s" });
    expect(fs.readdirSync(cwd)).toEqual([".fico"]);
  });
});

test("the plan stage looks at the SQL wiki before writing", () => {
  expect(STAGES.plan.steps).toContain(SQL_WIKI_STEP);
});
