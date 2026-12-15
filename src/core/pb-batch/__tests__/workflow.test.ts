import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { BatchPlanInputs } from "../cases";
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

const SID = "batch-1";
const BASE = "m-batch/src/main/java/x/batch";
const RES = "m-batch/src/main/resources/mapper";
const JOB = `${BASE}/chunk/job/SampleJob.java`;
const STEP = `${BASE}/chunk/step/SampleStep.java`;
const DTO = `${BASE}/model/dto/SampleFileDto.java`;
const INPUTS: BatchPlanInputs = {
  job_name: "SampleJob",
  case: "chunk-csv-to-db",
  package_path: "x.batch",
  writer_statement_id: "x.batch.mapper.SampleMapper.insertSample",
  db_dto: "x.batch.model.dto.SampleDto",
  layout: { dto_name: "SampleFileDto", format: "csv", has_header: false, fields: [{ name: "field0", java_type: "String", description: "d" }] },
  files: [JOB, STEP, DTO],
};
let cwd: string;

function put(rel: string, content: string): void {
  fs.mkdirSync(path.dirname(path.join(cwd, rel)), { recursive: true });
  fs.writeFileSync(path.join(cwd, rel), content);
}

beforeEach(() => {
  cwd = fs.mkdtempSync(path.join(os.tmpdir(), "pb-batch-"));
  const mapper = (body: string) => `<mapper namespace="x.batch.mapper.SampleMapper">${body}</mapper>`;
  const stmts = `<select id="selectSample">SELECT 1 <if test="runEndKey != null">#{runStartKey} #{runEndKey}</if></select><insert id="insertSample">INSERT</insert>`;
  put(`${RES}/oracle/batch/S.xml`, mapper(stmts));
  put(`${RES}/postgres/batch/S.xml`, mapper(stmts));
  startSession(SID, "CSV 파일을 DB에 적재하는 SampleJob", cwd);
});

afterEach(() => {
  endSession(SID);
  fs.rmSync(cwd, { recursive: true, force: true });
});

const done = (input: Parameters<typeof completeStage>[1]) => completeStage(SID, input);
const submit = (inputs: Partial<BatchPlanInputs>) => done({ stage: "plan", note: "the plan", inputs });

function writeFile(file: string, content: string): string | null {
  const abs = path.join(cwd, file);
  const rejection = gateTool(SID, "write", { filePath: abs });
  if (rejection) return rejection;
  put(file, content);
  noteToolResult(SID, "write", {}, "ok", { filePath: abs });
  return null;
}

function approvePlan(inputs: Partial<BatchPlanInputs> = INPUTS): void {
  submit(inputs);
  noteUserMessage(SID, Date.now() + 1);
  done({ stage: "plan", user_approved: true });
}

function reachVerify(step = fillTemplate("ChunkCsvToDbStepTemplate.java")): void {
  approvePlan();
  writeFile(JOB, fillTemplate("ChunkJobTemplate.java"));
  writeFile(STEP, step);
  writeFile(DTO, fillTemplate("FileDtoTemplate.java").replace("    @FixedData(1)\n", "").replace("import kr.co.openlabs.fico.framework.internal.annotations.FixedData;\n", ""));
  done({ stage: "execute" });
}

function readReport(): string {
  const root = path.join(cwd, ".fico", "report", "f-pb-batch-code");
  return fs.readFileSync(path.join(root, fs.readdirSync(root)[0]!, "report.md"), "utf-8");
}

describe("stage graph", () => {
  test("stages are plan, execute, verify, report", () => {
    expect(Object.keys(STAGES)).toEqual(["plan", "execute", "verify", "report"]);
    expect(renderStageGuide("plan")).toContain("[f-pb-batch-code] Current stage: plan (plan → execute → verify → report)");
  });

  test("starts in plan and blocks writes and bash", () => {
    expect(getSession(SID)!.stage).toBe("plan");
    expect(gateTool(SID, "write", { filePath: path.join(cwd, JOB) })).toContain("plan");
    expect(gateTool(SID, "bash", { command: "ls" })).toContain("plan");
  });
});

describe("plan gate", () => {
  test("rejects a plan without case and tells the model to ask", () => {
    const out = submit({ ...INPUTS, case: undefined });
    expect(out).toContain("case");
    expect(out).toContain("END YOUR TURN");
    expect(getSession(SID)!.plan).toBeUndefined();
  });

  test("rejects a plan without a job name", () => {
    expect(submit({ ...INPUTS, job_name: "" })).toContain("job_name");
  });

  test("rejects files that do not match the case layout", () => {
    const out = submit({ ...INPUTS, case: "chunk-db-to-db", reader_query_id: "x.batch.mapper.SampleMapper.selectSample", layout: undefined });
    expect(out).toContain("model/dto/SampleFileDto.java");
    expect(getSession(SID)!.plan).toBeUndefined();
  });

  test("rejects missing planned files and files outside the package", () => {
    expect(submit({ ...INPUTS, files: [JOB, STEP] })).toContain("model/dto/SampleFileDto.java");
    expect(submit({ ...INPUTS, files: [JOB, STEP, "m-batch/src/main/java/y/model/dto/SampleFileDto.java"] })).toContain("x/batch/");
  });

  test("rejects a statement missing from a dbms folder", () => {
    put(`${RES}/oracle/batch/S.xml`, `<mapper namespace="x.batch.mapper.SampleMapper"><select id="selectSample">S</select></mapper>`);
    const out = submit(INPUTS);
    expect(out).toContain("mapper/oracle");
    expect(out).toContain("/f-db-access-mapper-gen");
  });

  test("rejects existing files", () => {
    put(STEP, "class X {}");
    const out = submit(INPUTS);
    expect(out).toContain("already exist");
    expect(out).toContain(STEP);
  });

  test("rejects files under a directory the project does not have (paths from the git root)", () => {
    const out = submit({ ...INPUTS, files: INPUTS.files.map((f) => `repo/${f}`) });
    expect(out).toContain("repo is not a directory in the project root");
  });

  test("rejects paths outside the project", () => {
    expect(submit({ ...INPUTS, files: [JOB, STEP, `../${DTO}`] })).toContain("inside the project");
  });

  test("a complete plan is recorded; tools wait for the user", () => {
    expect(submit(INPUTS)).toContain("Plan recorded");
    expect(gateTool(SID, "read", { filePath: "x" })).toContain("END YOUR TURN");
    for (let i = 1; i < MAX_WAIT_CALLS; i++) gateTool(SID, "read", {});
    expect(takeAbortRequest(SID)).toBe(true);
  });

  test("approving with the same note and inputs again does not resubmit", () => {
    const sent = { ...INPUTS, files: [JOB.replace(/\//g, "\\"), path.join(cwd, STEP), `./${DTO}`] };
    submit(sent);
    noteUserMessage(SID, Date.now() + 1);
    done({ stage: "plan", note: "the plan", inputs: { ...sent, files: [...sent.files].reverse() }, user_approved: true });
    expect(getSession(SID)!.stage).toBe("execute");
  });

  test("approving with a reworded note and only some inputs approves the recorded plan", () => {
    submit(INPUTS);
    noteUserMessage(SID, Date.now() + 1);
    done({ stage: "plan", note: "short restatement", inputs: { files: INPUTS.files } as typeof INPUTS, user_approved: true });
    expect(getSession(SID)!.stage).toBe("execute");
  });

  test("a rejected plan keeps its fields: resending only db_dto asks only for what is still missing (on-stk-ord loop)", () => {
    const { db_dto, layout, ...rest } = INPUTS;
    expect(submit(rest)).toContain("db_dto");
    const out = submit({ db_dto, files: INPUTS.files } as typeof INPUTS);
    expect(out).toContain("layout");
    expect(out).not.toContain("job_name");
    expect(submit({ layout, files: [...INPUTS.files, ...INPUTS.files] } as typeof INPUTS)).toContain("Plan recorded");
    expect(getSession(SID)!.inputs!.files).toHaveLength(INPUTS.files.length);
  });

  test("approval needs a real user message", () => {
    submit(INPUTS);
    expect(done({ stage: "plan", user_approved: true })).toContain("not replied");
    noteUserMessage(SID, Date.now() + 1);
    done({ stage: "plan", user_approved: true });
    expect(getSession(SID)!.stage).toBe("execute");
  });
});

describe("execute and verify", () => {
  test("execute only writes planned files", () => {
    approvePlan();
    expect(writeFile(`${BASE}/mapper/SampleMapper.java`, "x")).toContain("not in the approved plan");
    expect(writeFile("m-batch/src/main/resources/application.yml", "x")).toContain("not in the approved plan");
    expect(writeFile(JOB, "x")).toBeNull();
  });

  test("normalizes backslash and absolute paths", () => {
    approvePlan({ ...INPUTS, files: [JOB.replace(/\//g, "\\"), path.join(cwd, STEP), `./${DTO}`] });
    expect(getSession(SID)!.stage).toBe("execute");
    expect(gateTool(SID, "write", { filePath: path.join(cwd, JOB) })).toBeNull();
    expect(gateTool(SID, "write", { filePath: path.join(cwd, DTO) })).toBeNull();
  });

  test("bash outside the plan is listed in the report", () => {
    reachVerify();
    getSession(SID)!.stage = "execute";
    gateTool(SID, "bash", { command: "touch stray.txt" });
    put("stray.txt", "x");
    noteToolResult(SID, "bash", {}, "", {});
    done({ stage: "execute" });
    done({ stage: "verify", result: "pass", note: "ok" });
    done({ stage: "report", note: "s" });
    expect(readReport()).toContain("stray.txt (bash로 생성)");
  });

  test("verify pass with an unreplaced placeholder goes back to execute", () => {
    reachVerify(fillTemplate("ChunkCsvToDbStepTemplate.java").replace("// TODO", "// {JobName} TODO"));
    expect(done({ stage: "verify", result: "pass", note: "ok" })).toContain("{JobName}");
    expect(getSession(SID)!.stage).toBe("execute");
    expect(getSession(SID)!.rework).toBe(1);
  });

  test("verify pass with a wrong statement id goes back to execute", () => {
    reachVerify(fillTemplate("ChunkCsvToDbStepTemplate.java").replace("insertSample", "insertOther"));
    expect(done({ stage: "verify", result: "pass", note: "ok" })).toContain("statementId");
  });

  test("rework limit reports INCOMPLETE", () => {
    reachVerify();
    for (let i = 0; i < MAX_REWORK; i++) {
      done({ stage: "verify", result: "fail", note: "bad" });
      done({ stage: "execute" });
    }
    expect(done({ stage: "verify", result: "fail", note: "bad" })).toContain("INCOMPLETE");
    done({ stage: "report", note: "s" });
    expect(readReport()).toContain("미완료");
  });
});

describe("report", () => {
  test("verify pass with filled templates writes the report and closes", () => {
    reachVerify();
    done({ stage: "verify", result: "pass", note: "rule findings" });
    expect(getSession(SID)!.stage).toBe("report");
    expect(done({ stage: "report" })).toContain("note");
    const out = done({ stage: "report", note: "made a batch" });
    const report = readReport();
    for (const text of ["# f-pb-batch-code 리포트", "chunk-csv-to-db", STEP, "rule findings", "made a batch", "--spring.batch.job.name=SampleJob"]) {
      expect(report).toContain(text);
    }
    expect(out).toContain("Report written");
    expect(getSession(SID)).toBeUndefined();
  });

  test("a parallel report names the parallel job and its parameters", () => {
    const files = [...INPUTS.files, `${BASE}/partition/job/ParallelSampleJob.java`, `${BASE}/partition/ParallelSamplePartitioner.java`];
    approvePlan({ ...INPUTS, parallel: true, files });
    getSession(SID)!.stage = "report";
    done({ stage: "report", note: "s" });
    const report = readReport();
    expect(report).toContain("--spring.batch.job.name=ParallelSampleJob");
    expect(report).toContain("gridSize");
    expect(report).toContain("startLine");
  });
});
