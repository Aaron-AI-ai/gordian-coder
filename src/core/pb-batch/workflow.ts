/**
 * /f-pb-batch-code harness: the stage graph and its per-session state.
 *
 * Same shape as /f-pb-daemon-code, for a Spring Batch job in the -batch module. The domain
 * knowledge lives in the `f-pb-batch-code` skill; this file owns the flow and the checks.
 * There is no FICO spec for a batch: every input comes from the user or the project.
 *
 *   plan → execute → verify ─pass→ report (closes the session)
 *             ↑_______fail___|
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { localFileStamp } from "../time";
import { BATCH_SKILL_NAME } from "../pb-online/names";
import { MAX_WAIT_CALLS, SessionStore, awaitingReply, noteReply, takeAbort, overlayInputs } from "../plan-gate";
import { type Stage, WRITES, snapshotFiles, targetsOf, toRelative } from "../pb-online/workflow";
import { BATCH_CASES, type BatchPlanInputs, CASES, expectedFileSuffixes, inputProblems } from "./cases";
import { mapperProblems } from "./mapper-index";
import { checkBatchFile } from "./batch-check";

export { BATCH_SKILL_NAME as SKILL_NAME, MAX_WAIT_CALLS };

export const COMMAND_NAME = "f-pb-batch-code";
export const STAGE_TOOL = "f_pb_batch_code_stage";
export const KB_TOOL = "f_pb_batch_code_kb_search";
export const REPORT_DIR = ".fico/report/f-pb-batch-code";
export const MAX_REWORK = 3;
// ponytail: in-memory like the online and daemon workflows, so a server restart drops the gate.
const MAX_SESSIONS = 50;
const TAG = `[${COMMAND_NAME}]`;
const ASK = "Find what the project can tell you. Ask the user for the rest and END YOUR TURN; do not guess or leave placeholders. Then submit the plan again.";

export type BatchStageId = "plan" | "execute" | "verify" | "report";

export const STAGES: Record<BatchStageId, Stage> = {
  plan: {
    goal: "Decide the case, the names, the Mapper and the file layout, then get the user's approval. Nothing is written here.",
    steps: [
      `Load the \`${BATCH_SKILL_NAME}\` skill with the skill tool. If it is missing, STOP and tell the user to run \`gdc fico-check\`; never invent the rules.`,
      "Read the skill's `docs/` rules and its `rules/` directory. `docs/batch-project-context.md` is an EXAMPLE project: take the real package and paths from this project.",
      `Decide the case keyword (${BATCH_CASES.join(", ")}) from the request with \`docs/case-selection.md\`. If it fits more than one case or none, show the candidates, ask the user and END YOUR TURN. Parallel is only for chunk cases whose writer is the DB.`,
      "If the request has no Job name, ask the user for it and END YOUR TURN. Never invent it.",
      "Find the module ending in `-batch` and its base package.",
      "If the query / statement ID or Mapper method was not given, list the candidates from the project's `*Mapper.java` and `mapper/**/*.xml`, ask the user to choose and END YOUR TURN. If nothing fits, tell the user to create it first with `/f-db-access-mapper-gen` and END YOUR TURN.",
      "For a case with a file, read the layout file if the request names one, otherwise ask the user for the fields (name, Java type, description, and length for fixed-length) and END YOUR TURN.",
      `Call ${STAGE_TOOL} with stage "plan", the plan as \`note\`, and \`inputs\` (job_name, case, parallel, package_path, the Mapper IDs, db_dto, datasources, layout, and files: every file to create as project-relative paths). The plugin checks them against the project and tells you what is missing. Write the plan for the user in your reply before this call; once it is accepted, END YOUR TURN. Any further tool call while the plan waits is refused, and repeated calls stop the turn.`,
      `After the user approves, call ${STAGE_TOOL} with stage "plan" and user_approved=true. If they ask for changes, submit a new \`note\` and ask again.`,
    ],
    tools: ["skill", "read", "glob", "grep"],
    mcp: [],
    blocked: [...WRITES, "bash"],
    finish: "`note` = the plan with `inputs` = all required fields, then `user_approved` = true after the user's reply",
  },
  execute: {
    goal: "Generate the approved files from the skill's templates and rules.",
    steps: [
      `Before writing, call ${KB_TOOL} once for each framework class the code will use (e.g. BaseJob, BaseChunk, BaseTasklet, BaseCsvFileReader, FixedDataFileReadTasklet), and follow the md pages it returns. Do not retry a query that found nothing. If the project has no KB, continue with the skill's rules.`,
      "Write only the plan's `files`; any other path is refused. Never create or edit application.yml, Mapper interfaces or Mapper XML.",
      "Replace every template `{Placeholder}` with a real value. Leave the business logic as the template's TODO.",
      "After writing, compile with bash when the project allows it (for example `./gradlew :<module>-batch:compileJava`) and fix any error before finishing execute. Do not create, delete or move files with bash: the plugin compares the project before and after every bash call and lists any change outside the plan in the report.",
    ],
    tools: [KB_TOOL, "read", "write", "edit", "grep", "bash"],
    mcp: [],
    blocked: ["task"],
    finish: "no arguments; at least one file must have been written",
  },
  verify: {
    goal: "Check every generated file. This stage is read-only, bash included: a fix goes back through execute.",
    steps: [
      "Apply `docs/pb-batch-verification-rule.md` to the generated files.",
      `Call ${KB_TOOL} for the framework APIs the generated code uses and compare its usage with the md pages. Name the pages you checked in \`note\`. If the project has no KB, say so in \`note\`.`,
      'Report honestly: `result` "fail" sends you back to execute to fix the listed problems.',
      'On "pass" the plugin also checks base classes, JOB_NAME, Step wiring, query/statement IDs, datasources, the parallel range, the TODO, the DTO fields and placeholders with a Java parser, and sends you back to execute if any are wrong. Review what it cannot judge: comments and the business-logic hints.',
    ],
    tools: [KB_TOOL, "read", "grep"],
    mcp: [],
    blocked: [...WRITES, "bash"],
    finish: '`result` = "pass" or "fail", `note` = findings per rule',
  },
  report: {
    goal: "Record what was done and close the workflow.",
    steps: ["Summarise the outcome, including the business-logic TODOs left for the developer and how to run the job."],
    tools: [STAGE_TOOL],
    mcp: [],
    blocked: [...WRITES, "bash"],
    finish: "`note` = the summary; the plugin writes the report file and closes the workflow",
  },
};

export interface BatchSession {
  stage: BatchStageId;
  request: string;
  cwd: string;
  touched: Set<string>;
  bashBefore?: Map<string, string>;
  outOfPlan: Set<string>;
  inputs?: BatchPlanInputs;
  plan?: string;
  planAt?: number;
  userRepliedAt?: number;
  rework: number;
  awaitingCalls: number;
  verification: "pending" | "passed" | "incomplete";
  verifyNote?: string;
}

export interface BatchStageInput {
  stage: BatchStageId;
  note?: string;
  inputs?: Partial<BatchPlanInputs>;
  user_approved?: boolean;
  result?: "pass" | "fail";
}

const sessions = new SessionStore<BatchSession>(MAX_SESSIONS);

export function startSession(sessionId: string, request: string, cwd: string): BatchSession {
  return sessions.start(sessionId, {
    stage: "plan",
    request,
    cwd,
    touched: new Set(),
    outOfPlan: new Set(),
    rework: 0,
    awaitingCalls: 0,
    verification: "pending",
  });
}

export const getSession = (sessionId: string): BatchSession | undefined => sessions.get(sessionId);
export function endSession(sessionId: string): void {
  sessions.delete(sessionId);
}

export function noteUserMessage(sessionId: string, createdAt: number): void {
  const session = sessions.get(sessionId);
  if (session) noteReply(session, createdAt);
}

export function takeAbortRequest(sessionId: string): boolean {
  const session = sessions.get(sessionId);
  return session ? takeAbort(session) : false;
}

export function renderStageGuide(stageId: BatchStageId): string {
  const stage = STAGES[stageId];
  const lines = [
    `${TAG} Current stage: ${stageId} (plan → execute → verify → report)`,
    `Goal: ${stage.goal}`,
    `Skill: ${BATCH_SKILL_NAME}`,
    "Steps:",
    ...stage.steps.map((step, i) => `${i + 1}. ${step}`),
    `Recommended tools: ${stage.tools.join(", ")}`,
  ];
  lines.push(`Blocked at this stage: ${stage.blocked.join(", ")}`);
  lines.push(`To finish this stage call ${STAGE_TOOL} with stage "${stageId}": ${stage.finish}.`);
  return lines.join("\n");
}

/** Project-relative, forward slashes, whatever form the model wrote the path in. */
const normalizePath = (cwd: string, file: string): string => toRelative(cwd, file.replace(/\\/g, "/"));

const inPlan = (session: BatchSession, file: string): boolean =>
  (session.inputs?.files ?? []).includes(normalizePath(session.cwd, file));

export function gateTool(sessionId: string, tool: string, args: Record<string, unknown>): string | null {
  const session = sessions.get(sessionId);
  if (!session) return null;
  if (tool !== STAGE_TOOL && awaitingReply(session)) {
    session.awaitingCalls += 1;
    return `${COMMAND_NAME}: the plan is waiting for the user's reply. Do not call ${tool} or any other tool. END YOUR TURN now.`;
  }
  if (STAGES[session.stage].blocked.includes(tool)) {
    return `${COMMAND_NAME}: ${tool} is not allowed in the ${session.stage} stage.\n\n${renderStageGuide(session.stage)}`;
  }
  if (tool === "apply_patch" && typeof args.patchText === "string" && /^\*\*\* (?:Delete File|Move to):/m.test(args.patchText)) {
    return `${COMMAND_NAME}: apply_patch may not delete or move files.`;
  }
  if (session.stage === "execute" && WRITES.includes(tool)) {
    const unplanned = targetsOf(tool, args).map((f) => normalizePath(session.cwd, f)).filter((f) => !inPlan(session, f));
    if (unplanned.length > 0) {
      return `${COMMAND_NAME}: ${unplanned.join(", ")} is not in the approved plan. Write only the planned files: ${(session.inputs?.files ?? []).join(", ")}. If another file is really needed, say so in the report.`;
    }
  }
  if (tool === "bash" && session.stage === "execute") session.bashBefore = snapshotFiles(session.cwd);
  return null;
}

export function noteToolResult(
  sessionId: string,
  tool: string,
  _metadata: Record<string, unknown>,
  _output: string,
  args: Record<string, unknown> = {},
): void {
  const session = sessions.get(sessionId);
  if (!session) return;
  if (tool === "bash") {
    noteBashChanges(session);
    return;
  }
  if (WRITES.includes(tool)) for (const file of targetsOf(tool, args)) session.touched.add(normalizePath(session.cwd, file));
}

function noteBashChanges(session: BatchSession): void {
  const before = session.bashBefore;
  session.bashBefore = undefined;
  if (!before) return;
  const after = snapshotFiles(session.cwd);
  for (const [file, stamp] of after) {
    if (before.get(file) === stamp) continue;
    if (inPlan(session, file)) session.touched.add(file);
    else session.outOfPlan.add(`${file} (bash로 ${before.has(file) ? "수정" : "생성"})`);
  }
  for (const file of before.keys()) if (!after.has(file)) session.outOfPlan.add(`${file} (bash로 삭제)`);
}

/** Same plan inputs, ignoring key order and how the file paths were written. */
function sameInputs(cwd: string, a: Partial<BatchPlanInputs>, b: Partial<BatchPlanInputs> | undefined): boolean {
  const canon = (v: Partial<BatchPlanInputs> | undefined): string => {
    const files = (Array.isArray(v?.files) ? v.files : []).map((f) => normalizePath(cwd, String(f).trim())).sort();
    const sorted = (x: unknown): unknown =>
      Array.isArray(x) ? x.map(sorted) : x && typeof x === "object" ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, sorted((x as Record<string, unknown>)[k])])) : x;
    return JSON.stringify(sorted({ ...v, files }));
  };
  return canon(a) === canon(b);
}

/** Problems with the planned file list: every expected file once, inside the package, nothing else. */
function fileProblems(inputs: BatchPlanInputs, files: string[]): string[] {
  const pkgDir = inputs.package_path.trim().replace(/\./g, "/");
  const want = expectedFileSuffixes(inputs).map((s) => `${pkgDir}/${s}`);
  const matches = (f: string, w: string) => f === w || f.endsWith(`/${w}`);
  const out: string[] = [];
  const missing = want.filter((w) => !files.some((f) => matches(f, w)));
  const extra = files.filter((f) => !want.some((w) => matches(f, w)));
  if (missing.length > 0 || extra.length > 0) {
    out.push(`files must be exactly these, under the -batch module's src/main/java: ${want.join(", ")}.`);
    if (missing.length > 0) out.push(`missing: ${missing.join(", ")}`);
    if (extra.length > 0) out.push(`not part of case ${inputs.case}${inputs.parallel ? " (parallel)" : ""}: ${extra.join(", ")}`);
  }
  return out;
}

function submitPlan(session: BatchSession, input: BatchStageInput): string {
  const problems = inputProblems(input.inputs);
  if (problems.length > 0) return `Rejected: the plan inputs are incomplete.\n${problems.map((p) => `- ${p}`).join("\n")}\n${ASK}`;
  const inputs = input.inputs as BatchPlanInputs;
  const files = inputs.files.map((f) => normalizePath(session.cwd, f.trim()));
  const outside = files.filter((f) => f === ".." || f.startsWith("../") || path.isAbsolute(f));
  if (outside.length > 0) return `Rejected: every file must be inside the project: ${outside.join(", ")}.`;
  const layout = fileProblems(inputs, files);
  if (layout.length > 0) return `Rejected: ${layout.join("\n")}`;
  const existing = files.filter((f) => fs.existsSync(path.resolve(session.cwd, f)));
  if (existing.length > 0) {
    return `Rejected: these files already exist: ${existing.join(", ")}. Tell the user which files exist and STOP; this command only creates new files. END YOUR TURN.`;
  }
  const mapper = mapperProblems(session.cwd, inputs);
  if (mapper.length > 0) return `Rejected: the Mapper references do not match the project.\n${mapper.map((p) => `- ${p}`).join("\n")}`;

  session.inputs = { ...inputs, files };
  session.plan = input.note;
  session.planAt = Date.now();
  session.userRepliedAt = undefined;
  session.awaitingCalls = 0;
  return "Plan recorded. Show it to the user and END YOUR TURN; do not continue until they reply.";
}

function findFileProblems(session: BatchSession): string[] {
  const inputs = session.inputs!;
  const problems: string[] = [];
  // Every planned file, not only the touched ones: a Job without its Step does not start.
  for (const file of inputs.files) {
    const abs = path.resolve(session.cwd, file);
    if (!fs.existsSync(abs)) {
      problems.push(`${file}: file does not exist`);
      continue;
    }
    problems.push(...checkBatchFile(file, fs.readFileSync(abs, "utf-8"), inputs));
  }
  return problems;
}

function advance(session: BatchSession, to: BatchStageId, lead: string): string {
  session.stage = to;
  return `${lead}\n\n${renderStageGuide(session.stage)}`;
}

/** How to run the generated job(s), for the report and the final message. */
export function runGuide(inputs: BatchPlanInputs): string {
  const spec = CASES[inputs.case];
  const fileParams = [
    ...(spec.reader !== "db" ? ["readFilePath=<읽을 파일 경로>"] : []),
    ...(spec.reader === "fixed" && spec.kind === "chunk" ? ["readEncoding=<파일 인코딩>"] : []),
    ...(spec.writer === "csv" ? ["writeFilePath=<출력 파일 경로>"] : []),
  ].join(" ");
  const job = inputs.job_name.trim();
  const lines = [`- 단독 실행: \`--spring.batch.job.name=${job}${fileParams ? ` ${fileParams}` : ""}\``];
  if (inputs.parallel) {
    const [s, e] = spec.reader === "db" ? ["startKey", "endKey"] : ["startLine", "endLine"];
    lines.push(`- 병렬 실행: \`--spring.batch.job.name=Parallel${job} gridSize=4 ${s}=<시작> ${e}=<끝>${fileParams ? ` ${fileParams}` : ""}\``);
  }
  return lines.join("\n");
}

function writeReport(session: BatchSession, summary: string): string {
  const dir = path.join(session.cwd, REPORT_DIR, `report-${localFileStamp()}`);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, "report.md");
  const inputs = session.inputs!;
  const body = [
    `# ${COMMAND_NAME} 리포트`,
    "",
    `- 요청: ${session.request}`,
    `- Job: ${inputs.job_name} (${inputs.case}${inputs.parallel ? ", 병렬" : ""})`,
    `- 검증 결과: ${session.verification === "passed" ? "통과" : session.verification === "incomplete" ? "미완료 (재작업 한도 초과)" : "미검증"}`,
    `- 재작업 횟수: ${session.rework}`,
    "",
    "## 생성 파일",
    ...[...session.touched].sort().map((f) => `- ${f}`),
    "",
    "## 계획",
    session.plan ?? "",
    "",
    ...(session.outOfPlan.size > 0 ? ["## 계획 외 변경 (확인 필요)", ...[...session.outOfPlan].sort().map((f) => `- ${f}`), ""] : []),
    "## 검증",
    session.verifyNote ?? "",
    "",
    "## 실행 방법",
    runGuide(inputs),
    "",
    "## 요약",
    summary,
    "",
  ].join("\n");
  fs.writeFileSync(file, body, "utf-8");
  return file;
}

function completeVerify(session: BatchSession, input: BatchStageInput): string {
  if (!input.result) return `Rejected: verify needs \`result\` ("pass" or "fail").`;
  if (!input.note) return "Rejected: verify needs a `note` with the findings per rule.";
  session.verifyNote = input.note;

  const problems = input.result === "pass" ? findFileProblems(session) : [];
  if (input.result === "pass" && problems.length === 0) {
    session.verification = "passed";
    const stray = session.outOfPlan.size > 0 ? ` Changed outside the plan, listed in the report: ${[...session.outOfPlan].join("; ")}` : "";
    return advance(session, "report", `Verification passed.${stray}`);
  }

  const detail = problems.length > 0 ? `The plugin found problems:\n${problems.join("\n")}` : input.note;
  session.verifyNote = problems.length > 0 ? `${input.note}\n\n${detail}` : input.note;
  session.rework += 1;
  if (session.rework > MAX_REWORK) {
    session.verification = "incomplete";
    return advance(session, "report", `Rework limit (${MAX_REWORK}) reached. Report this run as INCOMPLETE.\n${detail}`);
  }
  return advance(session, "execute", `Back to execute (rework ${session.rework}/${MAX_REWORK}). Fix:\n${detail}`);
}

export function completeStage(sessionId: string, input: BatchStageInput): string {
  const session = sessions.get(sessionId);
  if (!session) return `No /${COMMAND_NAME} workflow is active in this session.`;
  if (input.stage !== session.stage) {
    return `Rejected: the current stage is ${session.stage}, not ${input.stage}.\n\n${renderStageGuide(session.stage)}`;
  }

  switch (session.stage) {
    case "plan": {
      const given = overlayInputs(input.inputs, session.inputs);
      if (given !== undefined) input = { ...input, inputs: given };
      const inputsChanged = input.inputs !== undefined && !sameInputs(session.cwd, input.inputs, session.inputs);
      const reworded = input.note !== session.plan && !input.user_approved;
      if (input.note !== undefined && (!session.plan || inputsChanged || reworded)) return submitPlan(session, input);
      if (!session.plan || session.planAt === undefined) return "Rejected: no plan is recorded yet. Call again with `note` = the full plan text you showed the user, plus `inputs`. Do not repeat a call without `note`.";
      if (awaitingReply(session)) {
        session.awaitingCalls += 1;
        return "Rejected: the plan is recorded and the user has not replied yet. Do not call any tool. END YOUR TURN now.";
      }
      if (!input.user_approved) return "Rejected: pass user_approved=true once the user approved, or a revised `note`.";
      return advance(session, "execute", "Plan approved.");
    }
    case "execute":
      if (session.touched.size === 0) return "Rejected: no file has been written yet.";
      return advance(session, "verify", `Generated: ${[...session.touched].join(", ")}`);
    case "verify":
      return completeVerify(session, input);
    case "report": {
      if (!input.note) return "Rejected: report needs a `note` with the summary.";
      const file = writeReport(session, input.note);
      const guide = runGuide(session.inputs!);
      sessions.delete(sessionId);
      return `Report written: ${file}\nWorkflow closed. Tell the user the generated files, the business-logic TODOs, the verification result, the report path and how to run the job:\n${guide}`;
    }
  }
}

export const COMMAND_DESCRIPTION = "FICO PB 배치 Job/Step 스켈레톤 생성";

export const STAGE_TOOL_DESCRIPTION =
  "Finish the current stage of the /f-pb-batch-code workflow (plan, execute, verify, report) and get the next stage's guide. Only callable meaningfully while that workflow is active.";

export const KB_TOOL_DESCRIPTION =
  "Search the in-house framework knowledge base (md pages outside git) for a class, annotation or utility during the /f-pb-batch-code execute and verify stages. Returns the best pages in full and lists the rest by path.";

export const COMMAND_TEMPLATE = `Generate a FICO PB batch job skeleton (Job and Step, plus a file layout DTO and a Partitioner when needed) by following the stages below. The plugin enforces them: tools outside the current stage are rejected, and every ${STAGE_TOOL} result tells you the next stage.

${renderStageGuide("plan")}

User request: $ARGUMENTS`;
