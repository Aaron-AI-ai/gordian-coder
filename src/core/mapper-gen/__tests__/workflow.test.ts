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

const SID = "mapper-1";
const MODULE = "m-online";
const BASE = `${MODULE}/src/main/java/x/online`;
const MAPPER = `${BASE}/mapper/OrderMapper.java`;
const PARAM = `${BASE}/model/dto/SelectOrdersParameter.java`;
const RESULT = `${BASE}/model/dto/SelectOrdersResult.java`;
const XML = `${MODULE}/src/main/resources/mapper/postgres/online/OrderMapper.xml`;
const INPUTS = {
  module: MODULE,
  query_type: "select_list",
  method_name: "selectOrders",
  mapper: "OrderMapper",
  package_path: "x.online",
  dbms: "postgresql",
  files: [MAPPER, PARAM, RESULT, XML],
};
let cwd: string;

beforeEach(() => {
  cwd = fs.mkdtempSync(path.join(os.tmpdir(), "mapper-gen-"));
  fs.mkdirSync(path.join(cwd, MODULE));
  startSession(SID, "m-online 모듈에 SELECT order_no FROM tb_order 매퍼 만들어줘", cwd);
});

afterEach(() => {
  endSession(SID);
  fs.rmSync(cwd, { recursive: true, force: true });
});

const done = (input: Parameters<typeof completeStage>[1]) => completeStage(SID, input);
const submit = (inputs: Partial<typeof INPUTS>) => done({ stage: "plan", note: "the plan", inputs: inputs as never });

function put(file: string, content: string): void {
  fs.mkdirSync(path.dirname(path.join(cwd, file)), { recursive: true });
  fs.writeFileSync(path.join(cwd, file), content);
}

function writeFile(file: string, content: string): string | null {
  const abs = path.join(cwd, file);
  const rejection = gateTool(SID, "write", { filePath: abs });
  if (rejection) return rejection;
  put(file, content);
  noteToolResult(SID, "write", {}, "ok", { filePath: abs });
  return null;
}

function approvePlan(inputs: Partial<typeof INPUTS> = INPUTS): void {
  expect(submit(inputs)).toStartWith("Plan recorded");
  noteUserMessage(SID, Date.now() + 1);
  done({ stage: "plan", user_approved: true });
}

function writeAll(): void {
  writeFile(MAPPER, fillTemplate("MapperInterfaceTemplate.java"));
  writeFile(PARAM, fillTemplate("ParameterTemplate.java"));
  writeFile(RESULT, fillTemplate("ResultTemplate.java"));
  writeFile(XML, fillTemplate("MapperXmlSelectListTemplate.xml"));
}

function reachVerify(): void {
  approvePlan();
  writeAll();
  done({ stage: "execute" });
}

function readReport(): string {
  const root = path.join(cwd, ".fico", "report", "f-db-access-mapper-gen");
  return fs.readFileSync(path.join(root, fs.readdirSync(root)[0]!, "report.md"), "utf-8");
}

describe("stage graph", () => {
  test("stages are plan, execute, verify, report and the plan asks for the module first", () => {
    expect(Object.keys(STAGES)).toEqual(["plan", "execute", "verify", "report"]);
    const guide = renderStageGuide("plan");
    expect(guide).toContain("f_db_access_mapper_gen_stage");
    expect(STAGES.plan.steps[0]).toContain("module");
    expect(STAGES.plan.steps[0]).toContain("END YOUR TURN");
    const plan = STAGES.plan.steps.join("\n");
    expect(plan).toContain("fico://databases/{db_id}/tables/{table}/info");
    expect(plan).toMatch(/not connected.*ask the user.*END YOUR TURN/);
  });
});

describe("plan gate", () => {
  test("a missing module is refused with the instruction to ask the user", () => {
    const res = submit({ ...INPUTS, module: "" });
    expect(res).toContain("- module:");
    expect(res).toContain("END YOUR TURN");
  });

  test("a module that is not in the project is refused", () => {
    const res = submit({ ...INPUTS, module: "nope-online", files: INPUTS.files.map((f) => f.replace(MODULE, "nope-online")) });
    expect(res).toContain("module nope-online does not exist");
    expect(res).toContain("END YOUR TURN");
  });

  test("unknown query type or dbms is refused", () => {
    expect(submit({ ...INPUTS, query_type: "merge" })).toContain("query_type must be one of");
    expect(submit({ ...INPUTS, dbms: "mysql" })).toContain("dbms must be oracle or postgresql");
  });

  test("files under a directory the project does not have are refused (paths from the git root)", () => {
    expect(submit({ ...INPUTS, files: INPUTS.files.map((f) => `repo/${f}`) })).toContain("repo is not a directory in the project root");
  });

  test("files outside the module are refused", () => {
    fs.mkdirSync(path.join(cwd, "other-online"), { recursive: true });
    expect(submit({ ...INPUTS, files: [...INPUTS.files, "other-online/x.java"] })).toContain("outside the module m-online: other-online/x.java");
  });

  test("required files are named, the Result only for selects", () => {
    expect(submit({ ...INPUTS, files: [MAPPER, PARAM, XML] })).toContain(`${BASE}/model/dto/SelectOrdersResult.java`);
    expect(submit({ ...INPUTS, files: [PARAM, RESULT, XML] })).toContain(`${BASE}/mapper/OrderMapper.java`);
    expect(submit({ ...INPUTS, files: [MAPPER, PARAM, RESULT] })).toContain("OrderMapper.xml");
    const ins = { ...INPUTS, query_type: "insert", method_name: "insertOrder", files: [MAPPER, `${BASE}/model/dto/InsertOrderParameter.java`, XML] };
    expect(submit(ins)).toStartWith("Plan recorded");
  });

  test("the XML of the other database is refused", () => {
    const ora = XML.replace("/postgres/", "/oracle/");
    expect(submit({ ...INPUTS, files: [MAPPER, PARAM, RESULT, ora] })).toContain(`${ora} is in the oracle directory but dbms is postgresql`);
    expect(submit({ ...INPUTS, dbms: "oracle", files: [MAPPER, PARAM, RESULT, ora] })).toStartWith("Plan recorded");
  });

  test("method names follow the query type", () => {
    expect(submit({ ...INPUTS, method_name: "getOrders", files: INPUTS.files.map((f) => f.replace("SelectOrders", "GetOrders")) })).toContain(
      "method_name getOrders must start with select or find",
    );
    const paging = { ...INPUTS, query_type: "select_paging", method_name: "selectOrderList" };
    expect(submit({ ...paging, files: [MAPPER, `${BASE}/model/dto/SelectOrderListParameter.java`, `${BASE}/model/dto/SelectOrderListResult.java`, XML] })).toContain(
      "must end with Paging",
    );
    expect(submit({ ...INPUTS, query_type: "delete", method_name: "removeOrder", files: [MAPPER, `${BASE}/model/dto/RemoveOrderParameter.java`, XML] })).toContain(
      "must start with delete",
    );
  });

  test("an existing DTO or an existing method name is refused", () => {
    put(PARAM, "class X {}");
    expect(submit(INPUTS)).toContain(`already exist: ${PARAM}`);
    fs.rmSync(path.join(cwd, PARAM));
    put(MAPPER, "interface OrderMapper {\n    List<X> selectOrders(X p);\n}\n");
    expect(submit(INPUTS)).toContain("selectOrders already exists in");
    fs.rmSync(path.join(cwd, MAPPER));
    put(XML, '<mapper><select id="selectOrders"></select></mapper>');
    expect(submit(INPUTS)).toContain("selectOrders already exists in");
  });

  test("tools are refused while the plan waits; repeated calls request an abort", () => {
    submit(INPUTS);
    for (let i = 0; i < MAX_WAIT_CALLS; i++) expect(gateTool(SID, "read", {})).toContain("END YOUR TURN");
    expect(takeAbortRequest(SID)).toBe(true);
  });

  test("approving with a reworded note and only some inputs approves the recorded plan (on-stk-ord stall)", () => {
    submit(INPUTS);
    noteUserMessage(SID, Date.now() + 1);
    const res = done({ stage: "plan", note: "short restatement", user_approved: true, inputs: { dbms: "postgresql", files: INPUTS.files } as never });
    expect(res).toContain("Current stage: execute");
  });

  test("a partial revision changes only the named field", () => {
    submit(INPUTS);
    const ora = XML.replace("/postgres/", "/oracle/");
    expect(done({ stage: "plan", note: "now oracle", inputs: { dbms: "oracle", files: [MAPPER, PARAM, RESULT, ora] } as never })).toStartWith("Plan recorded");
    expect(getSession(SID)!.inputs!.method_name).toBe("selectOrders");
  });

  test("approval needs a real user message", () => {
    submit(INPUTS);
    expect(done({ stage: "plan", user_approved: true })).toContain("has not replied");
    noteUserMessage(SID, Date.now() + 1);
    expect(done({ stage: "plan", user_approved: true })).toContain("Current stage: execute");
  });
});

describe("execute and verify", () => {
  test("plan blocks writes and bash", () => {
    expect(gateTool(SID, "write", { filePath: path.join(cwd, MAPPER) })).toContain("not allowed in the plan stage");
    expect(gateTool(SID, "bash", { command: "ls" })).toContain("not allowed in the plan stage");
  });

  test("writes outside files are refused in execute", () => {
    approvePlan();
    expect(writeFile(`${MODULE}/src/main/resources/application.yml`, "x")).toContain("is not in the approved plan");
    expect(writeFile(MAPPER, fillTemplate("MapperInterfaceTemplate.java"))).toBeNull();
  });

  test("verify pass on the filled templates moves to report", () => {
    reachVerify();
    expect(done({ stage: "verify", result: "pass", note: "ok" })).toContain("Current stage: report");
  });

  test("an existing Mapper keeps its methods; dropping one goes back to execute", () => {
    const before = fillTemplate("MapperInterfaceTemplate.java", "selectOrderOne", "select_one");
    put(MAPPER, before);
    approvePlan();
    const both = before.replace(
      "    SelectOrderOneResult selectOrderOne(SelectOrderOneParameter param);",
      "    SelectOrderOneResult selectOrderOne(SelectOrderOneParameter param);\n\n    List<SelectOrdersResult> selectOrders(SelectOrdersParameter param);",
    ).replace("import org.apache.ibatis.annotations.Mapper;", "import java.util.List;\n\nimport org.apache.ibatis.annotations.Mapper;")
      .replace("import x.online.model.dto.SelectOrderOneResult;", "import x.online.model.dto.SelectOrderOneResult;\nimport x.online.model.dto.SelectOrdersParameter;\nimport x.online.model.dto.SelectOrdersResult;");
    writeFile(MAPPER, fillTemplate("MapperInterfaceTemplate.java"));
    writeFile(PARAM, fillTemplate("ParameterTemplate.java"));
    writeFile(RESULT, fillTemplate("ResultTemplate.java"));
    writeFile(XML, fillTemplate("MapperXmlSelectListTemplate.xml"));
    done({ stage: "execute" });
    const res = done({ stage: "verify", result: "pass", note: "ok" });
    expect(res).toContain("existing method selectOrderOne was removed");
    expect(res).toContain("Current stage: execute");
    writeFile(MAPPER, both);
    done({ stage: "execute" });
    expect(done({ stage: "verify", result: "pass", note: "ok" })).toContain("Current stage: report");
  });

  test("a planned file that was never written is reported", () => {
    approvePlan();
    writeFile(MAPPER, fillTemplate("MapperInterfaceTemplate.java"));
    done({ stage: "execute" });
    expect(done({ stage: "verify", result: "pass", note: "ok" })).toContain(`${XML}: file does not exist`);
  });

  test("rework limit leads to an INCOMPLETE report", () => {
    reachVerify();
    for (let i = 0; i < MAX_REWORK; i++) {
      expect(done({ stage: "verify", result: "fail", note: "bad" })).toContain("Current stage: execute");
      done({ stage: "execute" });
    }
    expect(done({ stage: "verify", result: "fail", note: "bad" })).toContain("INCOMPLETE");
    done({ stage: "report", note: "sum" });
    expect(readReport()).toContain("미완료");
  });
});

describe("report", () => {
  test("report needs a note, writes the file and closes the session", () => {
    reachVerify();
    done({ stage: "verify", result: "pass", note: "all rules ok" });
    expect(done({ stage: "report" })).toContain("needs a `note`");
    expect(done({ stage: "report", note: "done" })).toContain("Report written");
    const report = readReport();
    expect(report).toContain("- 모듈: m-online");
    expect(report).toContain("- 메서드: OrderMapper.selectOrders (select_list, postgresql)");
    expect(report).toContain(`- ${XML}`);
    expect(report).toContain("all rules ok");
    expect(getSession(SID)).toBeUndefined();
  });
});

test("the plan stage looks at the SQL wiki before writing", () => {
  expect(STAGES.plan.steps).toContain(SQL_WIKI_STEP);
});
