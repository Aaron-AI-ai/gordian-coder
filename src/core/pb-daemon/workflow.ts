/**
 * /f-pb-daemon-code harness: the stage graph and its per-session state.
 *
 * Same shape as /f-pb-fixed-online-code, for a queue daemon service. The domain
 * knowledge lives in the `f-pb-daemon-code` skill and fico-mcp; this file
 * owns the flow. The command only creates new files and never edits application.yml.
 *
 *   plan → execute → verify ─pass→ report (closes the session)
 *             ↑_______fail___|
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { localFileStamp } from "../time";
import { DAEMON_SKILL_NAME, MCP_SERVER } from "../pb-online/names";
import { MAX_WAIT_CALLS, SessionStore, awaitingReply, noteReply, takeAbort, overlayInputs } from "../plan-gate";
import {
  EMPTY_IO_MESSAGE,
  type Stage,
  WRITES,
  isFailedResource,
  normalizeUri,
  snapshotFiles,
  specIoGap,
  targetsOf,
  toRelative,
} from "../pb-online/workflow";
import { checkDaemon } from "./daemon-check";

export { DAEMON_SKILL_NAME as SKILL_NAME, MCP_SERVER, MAX_WAIT_CALLS };

export const COMMAND_NAME = "f-pb-daemon-code";
export const STAGE_TOOL = "f_pb_fixed_daemon_code_stage";
export const KB_TOOL = "f_pb_fixed_daemon_code_kb_search";
export const REPORT_DIR = ".fico/report/f-pb-daemon-code";
export const MAX_REWORK = 3;
// ponytail: in-memory like the online workflow, so a server restart drops the gate.
const MAX_SESSIONS = 50;
const TAG = `[${COMMAND_NAME}]`;

export type DaemonStageId = "plan" | "execute" | "verify" | "report";

export const REGISTRATION_GUIDE = (id: string): string =>
  [
    `- daemon.queue.listeners[*].routing.services 에 "${id}": "${id}Service" 를 추가하세요.`,
    "- daemon.queue.enabled=true 인 프로파일에서만 이 서비스 빈이 생성됩니다.",
  ].join("\n");

export const STAGES: Record<DaemonStageId, Stage> = {
  plan: {
    goal: "Understand the request and the project, then get the user's approval. Nothing is written here.",
    steps: [
      "If the request does not contain a Program ID (Service ID), ask the user for it and END YOUR TURN before doing anything else. Never guess it.",
      `Load the \`${DAEMON_SKILL_NAME}\` skill with the skill tool. If the skill or the ${MCP_SERVER} server is missing, STOP and tell the user to run \`gdc fico-check\`; never invent the spec.`,
      "Read the skill's `docs/` rules and its `rules/` directory. `docs/daemon-project-context.md` is an EXAMPLE project: take the real package and paths from this project.",
      "Fetch the spec as the skill describes, replacing every placeholder in the URI with a real value. If it fails or the program cannot be found, tell the user the error, ask them to confirm the Program ID and group or run `gdc fico-check`, and END YOUR TURN. If the spec has no input or output fields, tell the user to register them in FICO Admin first and END YOUR TURN.",
      "Find the module ending in `-daemon`, derive its base package and the `service/` and `model/vo/` directories. The files are `{Id}In.java`, `{Id}Out.java` and `{Id}Service.java`. If any of them already exists, tell the user which and END YOUR TURN: this command only creates new files.",
      `Call ${STAGE_TOOL} with stage "plan", the plan as \`note\`, and \`inputs\` with every required field (program_id, group_name, package_path, and files: the three files to create). If the plugin rejects it for a missing field you cannot determine, ask the user and END YOUR TURN. Write the plan for the user in your reply before this call; once it is accepted, END YOUR TURN. Any further tool call while the plan waits is refused, and repeated calls stop the turn.`,
      `After the user approves, call ${STAGE_TOOL} with stage "plan" and user_approved=true. If they ask for changes, submit a new \`note\` and ask again.`,
    ],
    tools: ["skill", "read", "glob", "grep", "list_mcp_resources", "read_mcp_resource"],
    mcp: [
      `${MCP_SERVER}: fico://program-detail/{group_name}/{program_id}`,
      `${MCP_SERVER}: fico://all-programs (find the group when it is not given)`,
    ],
    blocked: [...WRITES, "bash"],
    finish: "`note` = the plan with `inputs` = all required fields, then `user_approved` = true after the user's reply",
  },
  execute: {
    goal: "Generate the three approved files from the skill's templates and rules.",
    steps: [
      `Before writing, call ${KB_TOOL} once for each framework class or annotation the code will use (e.g. PBDaemonService, DaemonContext, DaemonServiceResult, FixedData), and follow the md pages it returns. Do not retry a query that found nothing. If the project has no KB, continue with the skill's rules.`,
      "Write only the plan's `files`; any other path is refused. Never create or edit application.yml: the registration guide goes in the Service comment and the report.",
      "Replace every template placeholder with a real value. Leave the business logic as the template's TODO comment.",
      "After writing, compile with bash when the project allows it (for example `./gradlew :<module>-daemon:compileJava`) and fix any error before finishing execute. Do not create, delete or move files with bash: the plugin compares the project before and after every bash call and lists any change outside the plan in the report.",
    ],
    tools: [KB_TOOL, "read", "write", "edit", "grep", "bash"],
    mcp: [],
    blocked: ["task"],
    finish: "no arguments; at least one file must have been written",
  },
  verify: {
    goal: "Check every generated file. This stage is read-only, bash included: a fix goes back through execute.",
    steps: [
      "Apply `docs/pb-daemon-verification-rule.md` to the three files.",
      `Call ${KB_TOOL} for the framework APIs the generated code uses and compare its usage with the md pages. Name the pages you checked in \`note\`. If the project has no KB, say so in \`note\`.`,
      'Report honestly: `result` "fail" sends you back to execute to fix the listed problems.',
      'On "pass" the plugin also checks the queue annotations, generic types, doExecute signature, TODO, VO annotations and imports with a Java parser, and sends you back to execute if any are wrong. Review what it cannot judge: Javadoc wording and whether the VO fields match the spec.',
    ],
    tools: [KB_TOOL, "read", "grep"],
    mcp: [],
    blocked: [...WRITES, "bash"],
    finish: '`result` = "pass" or "fail", `note` = findings per rule',
  },
  report: {
    goal: "Record what was done and close the workflow.",
    steps: ["Summarise the outcome, including the business logic TODO left for the developer and the application.yml registration the developer has to do."],
    tools: [STAGE_TOOL],
    mcp: [],
    blocked: [...WRITES, "bash"],
    finish: "`note` = the summary; the plugin writes the report file and closes the workflow",
  },
};

export const REQUIRED_INPUTS = {
  program_id: "Program ID (Service ID); only the user can give this",
  group_name: "FICO group holding the program; look it up in fico://all-programs, ask the user if it is not found",
  package_path: "Base package of the -daemon module (e.g. {basePackage}.daemon); from project analysis",
  files: "The three files to create ({Id}In.java, {Id}Out.java, {Id}Service.java) as project-relative paths; execute may write nothing else",
} as const;

type TextField = Exclude<keyof typeof REQUIRED_INPUTS, "files">;
export type DaemonPlanInputs = Record<TextField, string> & { files: string[] };
type InputField = keyof typeof REQUIRED_INPUTS;
const TEXT_FIELDS = (Object.keys(REQUIRED_INPUTS) as InputField[]).filter((k): k is TextField => k !== "files");
const cleanFiles = (files: unknown): string[] =>
  Array.isArray(files) ? files.filter((f): f is string => typeof f === "string").map((f) => f.trim()).filter(Boolean) : [];

export interface DaemonSession {
  stage: DaemonStageId;
  request: string;
  cwd: string;
  touched: Set<string>;
  bashBefore?: Map<string, string>;
  outOfPlan: Set<string>;
  fetched: Set<string>;
  emptyIo: Map<string, string[]>;
  inputs?: DaemonPlanInputs;
  plan?: string;
  planAt?: number;
  userRepliedAt?: number;
  rework: number;
  awaitingCalls: number;
  verification: "pending" | "passed" | "incomplete";
  verifyNote?: string;
}

export interface DaemonStageInput {
  stage: DaemonStageId;
  note?: string;
  inputs?: Partial<DaemonPlanInputs>;
  user_approved?: boolean;
  result?: "pass" | "fail";
}

const sessions = new SessionStore<DaemonSession>(MAX_SESSIONS);

export function startSession(sessionId: string, request: string, cwd: string): DaemonSession {
  return sessions.start(sessionId, {
    stage: "plan",
    request,
    cwd,
    touched: new Set(),
    outOfPlan: new Set(),
    fetched: new Set(),
    emptyIo: new Map(),
    rework: 0,
    awaitingCalls: 0,
    verification: "pending",
  });
}

export const getSession = (sessionId: string): DaemonSession | undefined => sessions.get(sessionId);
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

export function renderStageGuide(stageId: DaemonStageId): string {
  const stage = STAGES[stageId];
  const lines = [
    `${TAG} Current stage: ${stageId} (plan → execute → verify → report)`,
    `Goal: ${stage.goal}`,
    `Skill: ${DAEMON_SKILL_NAME}`,
    "Steps:",
    ...stage.steps.map((step, i) => `${i + 1}. ${step}`),
    `Recommended tools: ${stage.tools.join(", ")}`,
  ];
  if (stage.mcp.length > 0) lines.push(`MCP: ${stage.mcp.join("; ")}`);
  lines.push(`Blocked at this stage: ${stage.blocked.join(", ")}`);
  lines.push(`To finish this stage call ${STAGE_TOOL} with stage "${stageId}": ${stage.finish}.`);
  return lines.join("\n");
}

/** Project-relative, forward slashes, whatever form the model wrote the path in. */
const normalizePath = (cwd: string, file: string): string => toRelative(cwd, file.replace(/\\/g, "/"));

// Exact match, not online's suffix match: a short plan path must not unlock an existing file deeper in the tree.
const inPlan = (session: DaemonSession, file: string): boolean =>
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
  metadata: Record<string, unknown>,
  output: string,
  args: Record<string, unknown> = {},
): void {
  const session = sessions.get(sessionId);
  if (!session) return;
  if (tool === "bash") {
    noteBashChanges(session);
    return;
  }
  if (WRITES.includes(tool)) {
    for (const file of targetsOf(tool, args)) session.touched.add(normalizePath(session.cwd, file));
    return;
  }
  if (tool !== "read_mcp_resource") return;
  if (metadata.server !== MCP_SERVER || typeof metadata.uri !== "string" || isFailedResource(output)) return;
  const uri = normalizeUri(metadata.uri);
  const gap = specIoGap(output);
  if (gap && gap.length > 0) {
    session.emptyIo.set(uri, gap);
    return;
  }
  session.emptyIo.delete(uri);
  session.fetched.add(uri);
}

function noteBashChanges(session: DaemonSession): void {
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

function missingInputs(inputs: Partial<DaemonPlanInputs> | undefined): InputField[] {
  const missing: InputField[] = TEXT_FIELDS.filter((field) => {
    const value = typeof inputs?.[field] === "string" ? inputs[field].trim() : "";
    return !value || /[{}]/.test(value);
  });
  const files = cleanFiles(inputs?.files);
  if (files.length === 0 || files.some((f) => /[{}]/.test(f))) missing.push("files");
  return missing;
}

function sameInputs(a: Partial<DaemonPlanInputs>, b: Partial<DaemonPlanInputs> | undefined): boolean {
  const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
  const files = (v: unknown): string => cleanFiles(v).sort().join("\n");
  return TEXT_FIELDS.every((k) => str(a[k]) === str(b?.[k])) && files(a.files) === files(b?.files);
}

function submitPlan(session: DaemonSession, input: DaemonStageInput): string {
  const missing = missingInputs(input.inputs);
  if (missing.length > 0) {
    const fields = missing.map((field) => `- ${field}: ${REQUIRED_INPUTS[field]}`).join("\n");
    return `Rejected: required input is missing.\n${fields}\nFind what the project or ${MCP_SERVER} can tell you. Ask the user for the rest and END YOUR TURN; do not guess or leave placeholders. Then submit the plan again.`;
  }
  const inputs = input.inputs as DaemonPlanInputs;
  const id = inputs.program_id.trim();
  const specUri = `fico://program-detail/${inputs.group_name.trim()}/${id}`;
  const emptyIo = session.emptyIo.get(specUri);
  if (emptyIo) return EMPTY_IO_MESSAGE(id, emptyIo);
  if (!session.fetched.has(specUri)) {
    return `Rejected: the spec was not fetched successfully. Read ${specUri} from ${MCP_SERVER} with read_mcp_resource first. If it returns an error or cannot be found, tell the user the error, ask them to confirm the Program ID and group or run \`gdc fico-check\`, and END YOUR TURN. Never plan without the spec.`;
  }

  const files = cleanFiles(inputs.files).map((f) => normalizePath(session.cwd, f));
  const outside = files.filter((f) => f === ".." || f.startsWith("../") || path.isAbsolute(f));
  if (outside.length > 0) return `Rejected: every file must be inside the project: ${outside.join(", ")}.`;
  const layout = [`model/vo/${id}In.java`, `model/vo/${id}Out.java`, `service/${id}Service.java`];
  if (!layout.every((want) => files.some((f) => f === want || f.endsWith(`/${want}`)))) {
    return `Rejected: files must include the daemon module's ${layout.join(", ")} (full project-relative paths). Both VOs are always generated; never use Void.`;
  }
  const existing = files.filter((f) => fs.existsSync(path.resolve(session.cwd, f)));
  if (existing.length > 0) {
    return `Rejected: these files already exist: ${existing.join(", ")}. Tell the user which files exist and STOP; this command only creates new files. END YOUR TURN.`;
  }

  session.inputs = { ...inputs, files };
  session.plan = input.note;
  session.planAt = Date.now();
  session.userRepliedAt = undefined;
  session.awaitingCalls = 0;
  return "Plan recorded. Show it to the user and END YOUR TURN; do not continue until they reply.";
}

const PLACEHOLDER =
  /\{(?:PackagePath|ServiceId|ServiceKoreanName|ServiceDescription|CurrentDate|AuthorName|ChangeDescription|InBytes|OutBytes|FieldName|Description|Length|PadType|PadChar|Size|JavaType)\}/g;

function findFileProblems(session: DaemonSession): string[] {
  const problems: string[] = [];
  const id = session.inputs?.program_id.trim() ?? "";
  // Every planned file, not only the touched ones: a Service without its VOs does not compile.
  for (const file of session.inputs?.files ?? []) {
    const abs = path.resolve(session.cwd, file);
    if (!fs.existsSync(abs)) {
      problems.push(`${file}: file does not exist`);
      continue;
    }
    const source = fs.readFileSync(abs, "utf-8");
    const left = [...new Set(source.match(PLACEHOLDER) ?? [])];
    if (left.length > 0) {
      problems.push(`${file}: unreplaced placeholders ${left.join(" ")}`);
      continue;
    }
    problems.push(...checkDaemon(file, source, id).problems);
  }
  return problems;
}

function advance(session: DaemonSession, to: DaemonStageId, lead: string): string {
  session.stage = to;
  return `${lead}\n\n${renderStageGuide(session.stage)}`;
}

function writeReport(session: DaemonSession, summary: string): string {
  const dir = path.join(session.cwd, REPORT_DIR, `report-${localFileStamp()}`);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, "report.md");
  const id = session.inputs?.program_id.trim() ?? "";
  const body = [
    `# ${COMMAND_NAME} 리포트`,
    "",
    `- 요청: ${session.request}`,
    `- 프로그램: ${session.inputs?.group_name}/${id}`,
    `- 검증 결과: ${session.verification === "passed" ? "통과" : "미완료 (재작업 한도 초과)"}`,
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
    "## 설정 등록 가이드 (application.yml 은 자동 수정하지 않았습니다)",
    REGISTRATION_GUIDE(id),
    "",
    "## 요약",
    summary,
    "",
  ].join("\n");
  fs.writeFileSync(file, body, "utf-8");
  return file;
}

function completeVerify(session: DaemonSession, input: DaemonStageInput): string {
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

export function completeStage(sessionId: string, input: DaemonStageInput): string {
  const session = sessions.get(sessionId);
  if (!session) return `No /${COMMAND_NAME} workflow is active in this session.`;
  if (input.stage !== session.stage) {
    return `Rejected: the current stage is ${session.stage}, not ${input.stage}.\n\n${renderStageGuide(session.stage)}`;
  }

  switch (session.stage) {
    case "plan": {
      const given = overlayInputs(input.inputs, session.inputs);
      if (given !== undefined) input = { ...input, inputs: given };
      const inputsChanged = input.inputs !== undefined && !sameInputs(input.inputs, session.inputs);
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
      const id = session.inputs?.program_id.trim() ?? "";
      sessions.delete(sessionId);
      return `Report written: ${file}\nWorkflow closed. Tell the user the generated files, the verification result, the report path and the application.yml registration guide below.\n${REGISTRATION_GUIDE(id)}`;
    }
  }
}

export const COMMAND_DESCRIPTION = "FICO PB 고정길이 데몬 서비스(Service/In·Out VO) 스켈레톤 생성";

export const STAGE_TOOL_DESCRIPTION =
  "Finish the current stage of the /f-pb-daemon-code workflow (plan, execute, verify, report) and get the next stage's guide. Only callable meaningfully while that workflow is active.";

export const KB_TOOL_DESCRIPTION =
  "Search the in-house framework knowledge base (md pages outside git) for a class, annotation or utility during the /f-pb-daemon-code execute and verify stages. Returns the best pages in full and lists the rest by path.";

export const COMMAND_TEMPLATE = `Generate a FICO PB fixed-text queue daemon service skeleton (Service, Input/Output VO) by following the stages below. The plugin enforces them: tools outside the current stage are rejected, and every ${STAGE_TOOL} result tells you the next stage.

${renderStageGuide("plan")}

User request: $ARGUMENTS`;
