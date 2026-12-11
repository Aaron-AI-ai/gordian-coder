/**
 * /f-db-access-mapper-gen harness: the stage graph and its per-session state.
 *
 * Same shape as /f-pb-daemon-code. The rules and templates live in the
 * `f-db-access-mapper-gen` skill; this file owns the flow, the write scope and
 * the mechanical check. Unlike the daemon it may add to an existing Mapper
 * interface and XML, so their content at approval is kept to prove nothing was lost.
 *
 *   plan → execute → verify ─pass→ report (closes the session)
 *             ↑_______fail___|
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { localFileStamp } from "../time";
import { MAPPER_SKILL_NAME, MCP_SERVER } from "../pb-online/names";
import { MAX_WAIT_CALLS, SessionStore, awaitingReply, noteReply, takeAbort, overlayInputs } from "../plan-gate";
import { type Stage, WRITES, snapshotFiles, targetsOf, toRelative } from "../pb-online/workflow";
import { type MapperTarget, type QueryType, QUERY_TYPES, checkMapperFile, dtoBase, isSelect } from "./mapper-check";

export { MAPPER_SKILL_NAME as SKILL_NAME, MCP_SERVER, MAX_WAIT_CALLS };

export const COMMAND_NAME = "f-db-access-mapper-gen";
export const STAGE_TOOL = "f_db_access_mapper_gen_stage";
export const KB_TOOL = "f_db_access_mapper_gen_kb_search";
export const REPORT_DIR = ".fico/report/f-db-access-mapper-gen";
export const MAX_REWORK = 3;
// ponytail: in-memory like the other stage workflows, so a server restart drops the gate.
const MAX_SESSIONS = 50;
const TAG = `[${COMMAND_NAME}]`;

export type MapperStageId = "plan" | "execute" | "verify" | "report";
export const DBMS = ["oracle", "postgresql"] as const;

export const STAGES: Record<MapperStageId, Stage> = {
  plan: {
    goal: "Understand the request and the project, then get the user's approval. Nothing is written here.",
    steps: [
      "If the request does not name the module to work in (e.g. xxx-online, xxx-daemon, xxx-batch), ask the user which module and END YOUR TURN before doing anything else. Never guess it. Do the same when the SQL query is missing or wrong.",
      `Load the \`${MAPPER_SKILL_NAME}\` skill with the skill tool. If it is missing, STOP and tell the user to run \`gdc fico-check\`.`,
      "Read the skill's `docs/db-access-rule.md` and `rules/pb-comment-template.md` (Mapper section).",
      "Detect the query type (select_one, select_list, select_paging, insert, update, delete) and choose the method name by the skill's naming table.",
      `Read ${MCP_SERVER} \`fico://databases\` to find the database (db_id) and its dbms (oracle or postgresql). Then read \`fico://databases/{db_id}/tables/{table}/info\` for every table in the SQL and take the DTO field types from the columns. Never invent a column that is not in the SQL.`,
      `If ${MCP_SERVER} is not connected, fails, or does not have a table, do not guess what is ambiguous: ask the user in one message (the dbms when the SQL syntax and the module's mapper directories do not settle it, and the Java type of each column or bind you cannot tell) and END YOUR TURN. Continue with the user's answers.`,
      "In the module, find the base package, the Mapper interface under `mapper/`, the DTO directory `model/dto/`, and the Mapper XML under `src/main/resources/mapper/` for that database (never the other database's directory). An existing Mapper interface and XML get the new method and statement added; a missing one is created. DTO files must be new: if one exists, or the method name is already used, choose another name.",
      `Call ${STAGE_TOOL} with stage "plan", the plan as \`note\` (each file, new or modified), and \`inputs\` with every required field (module, query_type, method_name, mapper, package_path, dbms, and files: every file to create or modify). If the plugin rejects it for a missing field you cannot determine, ask the user and END YOUR TURN. Write the plan for the user in your reply before this call; once it is accepted, END YOUR TURN. Any further tool call while the plan waits is refused, and repeated calls stop the turn.`,
      `After the user approves, call ${STAGE_TOOL} with stage "plan" and user_approved=true. If they ask for changes, submit a new \`note\` and ask again.`,
    ],
    tools: ["skill", "read", "glob", "grep", "list_mcp_resources", "read_mcp_resource"],
    mcp: [`${MCP_SERVER}: fico://databases`, `${MCP_SERVER}: fico://databases/{db_id}/tables/{table}/info (DTO field types)`],
    blocked: [...WRITES, "bash"],
    finish: "`note` = the plan with `inputs` = all required fields, then `user_approved` = true after the user's reply",
  },
  execute: {
    goal: "Generate the approved files from the skill's templates and rules.",
    steps: [
      `Before writing, call ${KB_TOOL} once for each framework class the code will use (e.g. PagingInfo, Mapper), and follow the md pages it returns. Do not retry a query that found nothing. If the project has no KB, continue with the skill's rules.`,
      "Write only the plan's `files`; any other path is refused. In an existing Mapper interface or XML add only the new method, its imports and its statement.",
      "NEVER delete existing code: keep every method, import and SQL statement of a file you modify.",
      "Follow the online code style: the Mapper comment of `rules/pb-comment-template.md` on a new interface, `@author FICO AI` and `@since yyyy.MM.dd` on new classes, 4-space indentation, imports instead of fully qualified names. Replace every template placeholder with a real value.",
      "After writing, compile with bash when the project allows it (for example `./gradlew :<module>:compileJava`) and fix any error before finishing execute. Do not create, delete or move files with bash: the plugin compares the project before and after every bash call and lists any change outside the plan in the report.",
    ],
    tools: [KB_TOOL, "read", "edit", "write", "grep", "bash"],
    mcp: [],
    blocked: ["task"],
    finish: "no arguments; at least one file must have been written",
  },
  verify: {
    goal: "Check every generated file. This stage is read-only, bash included: a fix goes back through execute.",
    steps: [
      "Apply `docs/db-access-verification-rule.md` and the query type's `docs/verification-*.md` to every planned file.",
      `Call ${KB_TOOL} for the framework APIs the code uses and compare. Name the pages you checked in \`note\`. If the project has no KB, say so in \`note\`.`,
      'Report honestly: `result` "fail" sends you back to execute to fix the listed problems.',
      'On "pass" the plugin also checks placeholders, @Mapper, the method signature and return type, @Param/Map, imports, DTO package and annotations, the XML namespace, id, tag, types, CDATA, SQL comment, ${} and paging LIMIT/OFFSET, and that existing methods and statements are kept; it sends you back to execute if any are wrong. Review what it cannot judge: comment wording and whether the DTO fields match the SQL columns and binds.',
    ],
    tools: [KB_TOOL, "read", "grep"],
    mcp: [],
    blocked: [...WRITES, "bash"],
    finish: '`result` = "pass" or "fail", `note` = findings per rule',
  },
  report: {
    goal: "Record what was done and close the workflow.",
    steps: ["Summarise the outcome: the method added, the files created or modified, and anything left for the developer (e.g. calling the Mapper from a Service)."],
    tools: [STAGE_TOOL],
    mcp: [],
    blocked: [...WRITES, "bash"],
    finish: "`note` = the summary; the plugin writes the report file and closes the workflow",
  },
};

export const REQUIRED_INPUTS = {
  module: "Module directory to work in (e.g. xxx-online); only the user can give this, ask when the request does not name it",
  query_type: `One of ${QUERY_TYPES.join(", ")}; from the SQL and the request`,
  method_name: "Mapper method name by the skill's naming table",
  mapper: "Mapper interface name (e.g. OrderMapper); existing one in the module, or a new one",
  package_path: "Module base package (e.g. {basePackage}.online); the Mapper is in .mapper, the DTOs in .model.dto",
  dbms: "oracle or postgresql; from fico://databases, or ask the user when fico-mcp is not available",
  files: "Every file to create or modify (Mapper interface, Mapper XML, DTOs) as project-relative paths; execute may write nothing else",
} as const;

type TextField = Exclude<keyof typeof REQUIRED_INPUTS, "files">;
export type MapperPlanInputs = Record<TextField, string> & { files: string[] };
type InputField = keyof typeof REQUIRED_INPUTS;
const TEXT_FIELDS = (Object.keys(REQUIRED_INPUTS) as InputField[]).filter((k): k is TextField => k !== "files");
const cleanFiles = (files: unknown): string[] =>
  Array.isArray(files) ? files.filter((f): f is string => typeof f === "string").map((f) => f.trim()).filter(Boolean) : [];

export interface MapperSession {
  stage: MapperStageId;
  request: string;
  cwd: string;
  touched: Set<string>;
  bashBefore?: Map<string, string>;
  outOfPlan: Set<string>;
  /** Planned files that existed at approval, with their content then. */
  baseline: Map<string, string>;
  inputs?: MapperPlanInputs;
  plan?: string;
  planAt?: number;
  userRepliedAt?: number;
  rework: number;
  awaitingCalls: number;
  verification: "pending" | "passed" | "incomplete";
  verifyNote?: string;
}

export interface MapperStageInput {
  stage: MapperStageId;
  note?: string;
  inputs?: Partial<MapperPlanInputs>;
  user_approved?: boolean;
  result?: "pass" | "fail";
}

const sessions = new SessionStore<MapperSession>(MAX_SESSIONS);

export function startSession(sessionId: string, request: string, cwd: string): MapperSession {
  return sessions.start(sessionId, {
    stage: "plan",
    request,
    cwd,
    touched: new Set(),
    outOfPlan: new Set(),
    baseline: new Map(),
    rework: 0,
    awaitingCalls: 0,
    verification: "pending",
  });
}

export const getSession = (sessionId: string): MapperSession | undefined => sessions.get(sessionId);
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

export function renderStageGuide(stageId: MapperStageId): string {
  const stage = STAGES[stageId];
  const lines = [
    `${TAG} Current stage: ${stageId} (plan → execute → verify → report)`,
    `Goal: ${stage.goal}`,
    `Skill: ${MAPPER_SKILL_NAME}`,
    "Steps:",
    ...stage.steps.map((step, i) => `${i + 1}. ${step}`),
    `Recommended tools: ${stage.tools.join(", ")}`,
  ];
  if (stage.mcp.length > 0) lines.push(`MCP: ${stage.mcp.join("; ")}`);
  lines.push(`Blocked at this stage: ${stage.blocked.join(", ")}`);
  lines.push(`To finish this stage call ${STAGE_TOOL} with stage "${stageId}": ${stage.finish}.`);
  return lines.join("\n");
}

const normalizePath = (cwd: string, file: string): string => toRelative(cwd, file.replace(/\\/g, "/"));

// Exact match like the daemon: a short plan path must not unlock another file of the same name.
const inPlan = (session: MapperSession, file: string): boolean => (session.inputs?.files ?? []).includes(normalizePath(session.cwd, file));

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
    return `${COMMAND_NAME}: apply_patch may not delete or move files; existing code must be preserved.`;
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
  if (tool === "bash") noteBashChanges(session);
  else if (WRITES.includes(tool)) for (const file of targetsOf(tool, args)) session.touched.add(normalizePath(session.cwd, file));
}

function noteBashChanges(session: MapperSession): void {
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

function missingInputs(inputs: Partial<MapperPlanInputs> | undefined): InputField[] {
  const missing: InputField[] = TEXT_FIELDS.filter((field) => {
    const value = typeof inputs?.[field] === "string" ? inputs[field].trim() : "";
    return !value || /[{}]/.test(value);
  });
  const files = cleanFiles(inputs?.files);
  if (files.length === 0 || files.some((f) => /[{}]/.test(f))) missing.push("files");
  return missing;
}

function sameInputs(a: Partial<MapperPlanInputs>, b: Partial<MapperPlanInputs> | undefined): boolean {
  const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
  const files = (v: unknown): string => cleanFiles(v).sort().join("\n");
  return TEXT_FIELDS.every((k) => str(a[k]) === str(b?.[k])) && files(a.files) === files(b?.files);
}

const METHOD_PREFIX: Record<QueryType, RegExp> = {
  select_one: /^(?:select|find)[A-Z]/,
  select_list: /^(?:select|find)[A-Z]/,
  select_paging: /^(?:select|find)[A-Z]/,
  insert: /^insert[A-Z]/,
  update: /^update[A-Z]/,
  delete: /^delete[A-Z]/,
};

function methodNameProblem(method: string, type: QueryType): string | null {
  if (!/^[a-z][A-Za-z0-9]*$/.test(method)) return `method_name ${method} must be a lowerCamelCase Java identifier`;
  if (!METHOD_PREFIX[type].test(method)) return `method_name ${method} must start with ${isSelect(type) ? "select or find" : type.split("_")[0]} for ${type}`;
  if (type === "select_paging" && !method.endsWith("Paging")) return `method_name ${method} must end with Paging for select_paging`;
  return null;
}

/** Directory segments that name the other database. */
const OTHER_DB_DIRS: Record<(typeof DBMS)[number], string[]> = { oracle: ["postgres", "postgresql"], postgresql: ["oracle"] };

function submitPlan(session: MapperSession, input: MapperStageInput): string {
  const missing = missingInputs(input.inputs);
  if (missing.length > 0) {
    const fields = missing.map((field) => `- ${field}: ${REQUIRED_INPUTS[field]}`).join("\n");
    return `Rejected: required input is missing.\n${fields}\nFind what the project can tell you. Ask the user for the rest (always for the module when the request does not name it) and END YOUR TURN; do not guess or leave placeholders. Then submit the plan again.`;
  }
  const inputs = input.inputs as MapperPlanInputs;
  const module = normalizePath(session.cwd, inputs.module.trim());
  const type = inputs.query_type.trim() as QueryType;
  const method = inputs.method_name.trim();
  const mapper = inputs.mapper.trim();
  const pkg = inputs.package_path.trim();
  const dbms = inputs.dbms.trim().toLowerCase() as (typeof DBMS)[number];

  if (!QUERY_TYPES.includes(type)) return `Rejected: query_type must be one of ${QUERY_TYPES.join(", ")}.`;
  if (!DBMS.includes(dbms)) return "Rejected: dbms must be oracle or postgresql. Read fico://databases or ask the user.";
  if (module.startsWith("..") || path.isAbsolute(module) || !fs.existsSync(path.join(session.cwd, module))) {
    return `Rejected: module ${module} does not exist in this project. Ask the user which module to work in and END YOUR TURN.`;
  }
  const nameProblem = methodNameProblem(method, type);
  if (nameProblem) return `Rejected: ${nameProblem}.`;

  const files = cleanFiles(inputs.files).map((f) => normalizePath(session.cwd, f));
  const outside = files.filter((f) => !f.startsWith(`${module}/`));
  if (outside.length > 0) return `Rejected: files outside the module ${module}: ${outside.join(", ")}. Write only inside the module.`;

  const javaRoot = `${module}/src/main/java/${pkg.replace(/\./g, "/")}`;
  const base = dtoBase(method);
  const required = [`${javaRoot}/mapper/${mapper}.java`, `${javaRoot}/model/dto/${base}Parameter.java`];
  if (isSelect(type)) required.push(`${javaRoot}/model/dto/${base}Result.java`);
  const absent = required.filter((r) => !files.includes(r));
  const xmls = files.filter((f) => f.startsWith(`${module}/src/main/resources/`) && f.endsWith(`/${mapper}.xml`));
  if (xmls.length === 0) absent.push(`${module}/src/main/resources/mapper/<db>/.../${mapper}.xml`);
  if (absent.length > 0) return `Rejected: files must include ${absent.join(", ")} (full project-relative paths from package_path ${pkg}).`;

  for (const xml of xmls) {
    const other = xml.split("/").find((seg) => OTHER_DB_DIRS[dbms].includes(seg));
    if (other) return `Rejected: ${xml} is in the ${other} directory but dbms is ${dbms}. Use the XML of the ${dbms} directory only.`;
  }

  const exists = (f: string): boolean => fs.existsSync(path.resolve(session.cwd, f));
  const dtos = required.slice(1).filter(exists);
  if (dtos.length > 0) return `Rejected: these DTO files already exist: ${dtos.join(", ")}. DTOs are always new: choose another method name and submit again.`;
  const taken = [required[0]!, ...xmls].filter((f) => {
    if (!exists(f)) return false;
    const source = fs.readFileSync(path.resolve(session.cwd, f), "utf-8");
    return f.endsWith(".xml") ? new RegExp(`\\bid\\s*=\\s*"${method}"`).test(source) : new RegExp(`\\b${method}\\s*\\(`).test(source);
  });
  if (taken.length > 0) return `Rejected: method ${method} already exists in ${taken.join(", ")}. Choose another method name and submit again.`;

  session.inputs = { ...inputs, module, query_type: type, method_name: method, mapper, package_path: pkg, dbms, files };
  session.plan = input.note;
  session.planAt = Date.now();
  session.userRepliedAt = undefined;
  session.awaitingCalls = 0;
  return "Plan recorded. Show it to the user and END YOUR TURN; do not continue until they reply.";
}

const targetOf = (inputs: MapperPlanInputs): MapperTarget => ({
  queryType: inputs.query_type as QueryType,
  methodName: inputs.method_name,
  mapper: inputs.mapper,
  packagePath: inputs.package_path,
});

function findFileProblems(session: MapperSession): string[] {
  const inputs = session.inputs!;
  const problems: string[] = [];
  // Every planned file, not only the touched ones: a mapping without its DTO does not run.
  for (const file of inputs.files) {
    const abs = path.resolve(session.cwd, file);
    if (!fs.existsSync(abs)) {
      problems.push(`${file}: file does not exist`);
      continue;
    }
    problems.push(...checkMapperFile(file, fs.readFileSync(abs, "utf-8"), targetOf(inputs), session.baseline.get(file)).problems);
  }
  return problems;
}

function advance(session: MapperSession, to: MapperStageId, lead: string): string {
  session.stage = to;
  return `${lead}\n\n${renderStageGuide(session.stage)}`;
}

function writeReport(session: MapperSession, summary: string): string {
  const dir = path.join(session.cwd, REPORT_DIR, `report-${localFileStamp()}`);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, "report.md");
  const i = session.inputs;
  const files = (i?.files ?? []).map((f) => `- ${f} (${session.baseline.has(f) ? "수정" : "신규"}${session.touched.has(f) ? "" : ", 작성 안 됨"})`);
  const body = [
    `# ${COMMAND_NAME} 리포트`,
    "",
    `- 요청: ${session.request}`,
    `- 모듈: ${i?.module}`,
    `- 메서드: ${i?.mapper}.${i?.method_name} (${i?.query_type}, ${i?.dbms})`,
    `- 검증 결과: ${session.verification === "passed" ? "통과" : "미완료 (재작업 한도 초과)"}`,
    `- 재작업 횟수: ${session.rework}`,
    "",
    "## 생성/수정 파일",
    ...files,
    "",
    "## 계획",
    session.plan ?? "",
    "",
    ...(session.outOfPlan.size > 0 ? ["## 계획 외 변경 (확인 필요)", ...[...session.outOfPlan].sort().map((f) => `- ${f}`), ""] : []),
    "## 검증",
    session.verifyNote ?? "",
    "",
    "## 요약",
    summary,
    "",
  ].join("\n");
  fs.writeFileSync(file, body, "utf-8");
  return file;
}

function completeVerify(session: MapperSession, input: MapperStageInput): string {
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

export function completeStage(sessionId: string, input: MapperStageInput): string {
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
      // What the existing Mapper files hold now is what execute must keep.
      session.baseline = new Map();
      for (const file of session.inputs!.files) {
        const abs = path.resolve(session.cwd, file);
        if (fs.existsSync(abs)) session.baseline.set(file, fs.readFileSync(abs, "utf-8"));
      }
      return advance(session, "execute", "Plan approved.");
    }
    case "execute":
      if (session.touched.size === 0) return "Rejected: no file has been written yet.";
      return advance(session, "verify", `Written: ${[...session.touched].join(", ")}`);
    case "verify":
      return completeVerify(session, input);
    case "report": {
      if (!input.note) return "Rejected: report needs a `note` with the summary.";
      const file = writeReport(session, input.note);
      sessions.delete(sessionId);
      return `Report written: ${file}\nWorkflow closed. Tell the user the files created or modified, the verification result and the report path.`;
    }
  }
}

export const COMMAND_DESCRIPTION = "FICO MyBatis DB Access Layer(Mapper 인터페이스·XML, Parameter/Result DTO) 코드 생성";

export const STAGE_TOOL_DESCRIPTION =
  "Finish the current stage of the /f-db-access-mapper-gen workflow (plan, execute, verify, report) and get the next stage's guide. Only callable meaningfully while that workflow is active.";

export const KB_TOOL_DESCRIPTION =
  "Search the in-house framework knowledge base (md pages outside git) for a class, annotation or utility during the /f-db-access-mapper-gen execute and verify stages. Returns the best pages in full and lists the rest by path.";

export const COMMAND_TEMPLATE = `Generate FICO MyBatis DB Access Layer code (Mapper interface method, Mapper XML statement, Parameter/Result DTOs) from a SQL query by following the stages below. The plugin enforces them: tools outside the current stage are rejected, and every ${STAGE_TOOL} result tells you the next stage.

${renderStageGuide("plan")}

User request: $ARGUMENTS`;
