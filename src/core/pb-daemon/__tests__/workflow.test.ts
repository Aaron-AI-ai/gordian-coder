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

const SID = "daemon-1";
const BASE = "d-daemon/src/main/java/x/daemon";
const IN = `${BASE}/model/vo/SONAS003In.java`;
const OUT = `${BASE}/model/vo/SONAS003Out.java`;
const SERVICE = `${BASE}/service/SONAS003Service.java`;
const INPUTS = { program_id: "SONAS003", group_name: "Daemon", package_path: "x.daemon", files: [IN, OUT, SERVICE] };
const FIELD = [{ fieldName: "a", length: 1 }];
const spec = (data: unknown) => `Resource: x\nMIME: application/json\n${JSON.stringify({ success: true, data })}`;
const SPEC_OK = spec({ inputMessage: { fields: FIELD }, outputMessage: { fields: FIELD } });
const fetch = (id: string, output: string) =>
  noteToolResult(SID, "read_mcp_resource", { server: "fico-mcp", uri: `fico://program-detail/Daemon/${id}` }, output);
let cwd: string;

beforeEach(() => {
  cwd = fs.mkdtempSync(path.join(os.tmpdir(), "pb-daemon-"));
  fs.mkdirSync(path.join(cwd, "d-daemon"));
  startSession(SID, "SONAS003", cwd);
  fetch("SONAS003", SPEC_OK);
});

afterEach(() => {
  endSession(SID);
  fs.rmSync(cwd, { recursive: true, force: true });
});

const done = (input: Parameters<typeof completeStage>[1]) => completeStage(SID, input);
const submit = (inputs: Partial<typeof INPUTS>) => done({ stage: "plan", note: "the plan", inputs: inputs as typeof INPUTS });

function writeFile(file: string, content: string): string | null {
  const abs = path.join(cwd, file);
  const rejection = gateTool(SID, "write", { filePath: abs });
  if (rejection) return rejection;
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content);
  noteToolResult(SID, "write", {}, "ok", { filePath: abs });
  return null;
}

function approvePlan(): void {
  submit(INPUTS);
  noteUserMessage(SID, Date.now() + 1);
  done({ stage: "plan", user_approved: true });
}

function reachVerify(service = fillTemplate("DaemonServiceTemplate.java")): void {
  approvePlan();
  writeFile(IN, fillTemplate("DaemonVoInTemplate.java"));
  writeFile(OUT, fillTemplate("DaemonVoOutTemplate.java"));
  writeFile(SERVICE, service);
  done({ stage: "execute" });
}

function readReport(): string {
  const root = path.join(cwd, ".fico", "report", "f-pb-daemon-code");
  return fs.readFileSync(path.join(root, fs.readdirSync(root)[0]!, "report.md"), "utf-8");
}

describe("stage graph", () => {
  test("stages are plan, execute, verify, report", () => {
    expect(Object.keys(STAGES)).toEqual(["plan", "execute", "verify", "report"]);
    const guide = renderStageGuide("plan");
    expect(guide).toContain("[f-pb-daemon-code] Current stage: plan (plan → execute → verify → report)");
    expect(guide).not.toContain("cleanup");
  });
});

describe("plan gate", () => {
  test("plan refuses missing package_path", () => {
    const out = submit({ ...INPUTS, package_path: " " });
    expect(out).toContain("package_path");
    expect(getSession(SID)!.plan).toBeUndefined();
  });

  test("plan refuses an empty-IO spec", () => {
    fetch("SONAS004", spec({ inputMessage: { fields: FIELD }, outputMessage: { fields: [] } }));
    const out = submit({ ...INPUTS, program_id: "SONAS004", files: [IN, OUT, SERVICE].map((f) => f.replace("SONAS003", "SONAS004")) });
    expect(out).toContain("FICO Admin");
    expect(out).toContain("출력");
  });

  test("plan refuses an unfetched spec", () => {
    expect(submit({ ...INPUTS, program_id: "SONAS009" })).toContain("not fetched");
  });

  test("plan refuses files without the Out VO", () => {
    const out = submit({ ...INPUTS, files: [IN, SERVICE] });
    expect(out).toContain("SONAS003Out.java");
    expect(getSession(SID)!.plan).toBeUndefined();
  });

  test("plan refuses when a target file exists and names it", () => {
    fs.mkdirSync(path.join(cwd, BASE, "service"), { recursive: true });
    fs.writeFileSync(path.join(cwd, SERVICE), "class X {}");
    const out = submit(INPUTS);
    expect(out).toContain("already exist");
    expect(out).toContain(SERVICE);
    expect(out).toContain("STOP");
    expect(getSession(SID)!.plan).toBeUndefined();
  });

  test.each([
    ["absolute", (f: string) => path.join(cwd, f)],
    ["./", (f: string) => `./${f}`],
    ["backslash", (f: string) => f.replace(/\//g, "\\")],
  ])("existence check matches %s paths", (_, form) => {
    fs.mkdirSync(path.join(cwd, BASE, "model/vo"), { recursive: true });
    fs.writeFileSync(path.join(cwd, IN), "class X {}");
    const out = submit({ ...INPUTS, files: [form(IN), form(OUT), form(SERVICE)] });
    expect(out).toContain("already exist");
  });

  test("bare file names or paths outside the module layout are refused", () => {
    expect(submit({ ...INPUTS, files: ["SONAS003In.java", "SONAS003Out.java", "SONAS003Service.java"] })).toContain("model/vo/");
    expect(submit({ ...INPUTS, files: [IN, OUT, "../x/service/SONAS003Service.java"] })).toContain("inside the project");
    expect(getSession(SID)!.plan).toBeUndefined();
  });

  test("files under a directory the project does not have are refused (paths from the git root)", () => {
    const out = submit({ ...INPUTS, files: INPUTS.files.map((f) => `on-test-lab/${f}`) });
    expect(out).toContain("on-test-lab is not a directory in the project root");
    expect(getSession(SID)!.plan).toBeUndefined();
    expect(submit(INPUTS)).toContain("Plan recorded");
  });

  test("execute writes only the exact planned path, not an existing same-named file deeper in the tree", () => {
    fs.mkdirSync(path.join(cwd, BASE, "service"), { recursive: true });
    fs.mkdirSync(path.join(cwd, "model"));
    fs.mkdirSync(path.join(cwd, "service"));
    fs.writeFileSync(path.join(cwd, SERVICE), "existing");
    submit({ ...INPUTS, files: ["model/vo/SONAS003In.java", "model/vo/SONAS003Out.java", "service/SONAS003Service.java"] });
    noteUserMessage(SID, Date.now() + 1);
    done({ stage: "plan", user_approved: true });
    expect(writeFile(SERVICE, "x")).toContain("not in the approved plan");
    expect(fs.readFileSync(path.join(cwd, SERVICE), "utf-8")).toBe("existing");
    expect(writeFile("./service\\SONAS003Service.java", "x")).toBeNull();
  });

  test("a complete plan with new files is recorded", () => {
    expect(submit(INPUTS)).toContain("Plan recorded");
    expect(getSession(SID)!.plan).toBe("the plan");
  });

  test("tools are refused while the plan waits; repeated calls request an abort", () => {
    submit(INPUTS);
    expect(gateTool(SID, "read", { filePath: "x" })).toContain("END YOUR TURN");
    for (let i = 1; i < MAX_WAIT_CALLS; i++) gateTool(SID, "read", {});
    expect(takeAbortRequest(SID)).toBe(true);
    expect(takeAbortRequest(SID)).toBe(false);
  });

  test("approving with a reworded note and only some inputs approves the recorded plan", () => {
    submit(INPUTS);
    noteUserMessage(SID, Date.now() + 1);
    done({ stage: "plan", note: "short restatement", inputs: { files: INPUTS.files } as typeof INPUTS, user_approved: true });
    expect(getSession(SID)!.stage).toBe("execute");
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
  test("plan blocks writes", () => {
    expect(gateTool(SID, "write", { filePath: path.join(cwd, IN) })).toContain("plan");
  });

  test("writes outside files are refused in execute", () => {
    approvePlan();
    expect(writeFile(`${BASE}/mapper/SONAS003Mapper.java`, "x")).toContain("not in the approved plan");
    expect(writeFile("d-daemon/src/main/resources/application.yml", "x")).toContain("not in the approved plan");
  });

  test("verify pass on the filled templates moves to report", () => {
    reachVerify();
    expect(getSession(SID)!.stage).toBe("verify");
    done({ stage: "verify", result: "pass", note: "ok" });
    expect(getSession(SID)!.stage).toBe("report");
  });

  test("verify pass with a Void service goes back to execute", () => {
    reachVerify(fillTemplate("DaemonServiceTemplate.java").replace("PBDaemonService<SONAS003In, SONAS003Out>", "PBDaemonService<SONAS003In, Void>"));
    const out = done({ stage: "verify", result: "pass", note: "ok" });
    expect(out).toContain("PBDaemonService<SONAS003In, SONAS003Out>");
    expect(getSession(SID)!.stage).toBe("execute");
    expect(getSession(SID)!.rework).toBe(1);
  });

  test("verify pass with only the Service written goes back to execute naming both VOs", () => {
    approvePlan();
    writeFile(SERVICE, fillTemplate("DaemonServiceTemplate.java"));
    done({ stage: "execute" });
    const out = done({ stage: "verify", result: "pass", note: "ok" });
    expect(out).toContain(`${IN}: file does not exist`);
    expect(out).toContain(`${OUT}: file does not exist`);
    expect(getSession(SID)!.stage).toBe("execute");
  });

  test("a placeholder left is overruled", () => {
    reachVerify(fillTemplate("DaemonServiceTemplate.java").replace("// TODO", "// {ServiceId} TODO"));
    expect(done({ stage: "verify", result: "pass", note: "ok" })).toContain("{ServiceId}");
  });

  test("rework limit leads to an INCOMPLETE report", () => {
    reachVerify();
    for (let i = 0; i < MAX_REWORK; i++) {
      done({ stage: "verify", result: "fail", note: "bad" });
      done({ stage: "execute" });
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

  test("report writes the file with the registration guide and closes the session", () => {
    reachVerify();
    done({ stage: "verify", result: "pass", note: "rule findings" });
    const out = done({ stage: "report", note: "made a daemon" });
    const report = readReport();
    for (const text of [
      "# f-pb-daemon-code 리포트",
      "Daemon/SONAS003",
      SERVICE,
      "rule findings",
      "made a daemon",
      "## 설정 등록 가이드",
      "daemon.queue.listeners[*].routing.services",
      '"SONAS003": "SONAS003Service"',
    ]) expect(report).toContain(text);
    expect(out).toContain("Report written");
    expect(out).toContain('"SONAS003": "SONAS003Service"');
    expect(getSession(SID)).toBeUndefined();
    expect(gateTool(SID, "write", { filePath: "x" })).toBeNull();
  });
});
