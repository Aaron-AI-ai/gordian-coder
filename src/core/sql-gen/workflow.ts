/**
 * /f-sql-query-gen harness: the stage graph and its per-session state.
 *
 * Same shape as /f-pb-fixed-daemon-code, for SQL generation. The SQL rules live in the
 * `f-sql-query-gen` skill and the schema in fico-mcp; this file owns the flow. The model
 * never writes a file: the plugin writes the report and closes the session.
 *
 *   plan → generate → verify ─pass→ report (closes the session)
 *              ↑_______fail___|
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { localFileStamp } from "../time";
import { MCP_SERVER, SQL_SKILL_NAME } from "../pb-online/names";
import { MAX_WAIT_CALLS, SessionStore, awaitingReply, noteReply, takeAbort, overlayInputs } from "../plan-gate";
import { type Stage, WRITES, isFailedResource, normalizeUri } from "../pb-online/workflow";
import { checkSql } from "./sql-check";

export { SQL_SKILL_NAME as SKILL_NAME, MCP_SERVER, MAX_WAIT_CALLS };

export const COMMAND_NAME = "f-sql-query-gen";
export const STAGE_TOOL = "f_sql_query_gen_stage";
export const REPORT_DIR = ".fico/report/f-sql-query-gen";
export const MAX_REWORK = 3;
// ponytail: in-memory like the other workflows, so a server restart drops the gate.
const MAX_SESSIONS = 50;
const TAG = `[${COMMAND_NAME}]`;

export type SqlStageId = "plan" | "generate" | "verify" | "report";

const DBMS = ["oracle", "postgresql"] as const;
const QUERY_TYPES = ["select", "insert", "update", "delete"] as const;

export const STAGES: Record<SqlStageId, Stage> = {
  plan: {
    goal: "Understand the request and fetch the table schemas, then get the user's approval. Nothing is written here.",
    steps: [
      `Load the \`${SQL_SKILL_NAME}\` skill with the skill tool and read its \`docs/sql-query-rule.md\`. If the skill or the ${MCP_SERVER} server is missing, STOP and tell the user to run \`gdc fico-check\`; never invent a schema.`,
      "If the request names neither the database type nor what the query should do, ask the user and END YOUR TURN before doing anything else.",
      "Read `fico://databases` to find the `db_id` and its `dbms` (oracle or postgresql).",
      "Read `fico://databases/{db_id}/tables/{table1,table2}/info` for every table the queries use, replacing every placeholder with a real value. If it fails, tell the user the error and END YOUR TURN. Never guess columns.",
      `Call ${STAGE_TOOL} with stage "plan", the plan as \`note\`, and \`inputs\` (db_id, dbms, tables, query_types). The plugin refuses a table whose schema was not fetched successfully. Write the plan for the user in your reply before this call; once it is accepted, END YOUR TURN. Any further tool call while the plan waits is refused, and repeated calls stop the turn.`,
      `After the user approves, call ${STAGE_TOOL} with stage "plan" and user_approved=true. If they ask for changes, submit a new \`note\` and ask again.`,
    ],
    tools: ["skill", "read", "glob", "grep", "list_mcp_resources", "read_mcp_resource"],
    mcp: [`${MCP_SERVER}: fico://databases`, `${MCP_SERVER}: fico://databases/{db_id}/tables/{table1,table2}/info`],
    blocked: [...WRITES, "bash"],
    finish: "`note` = the plan with `inputs` = db_id, dbms, tables, query_types, then `user_approved` = true after the user's reply",
  },
  generate: {
    goal: "Write the approved queries from the skill's rules and templates, show them, and submit them.",
    steps: [
      "Read the `templates/*.sql` file for each planned query type.",
      "Write the SQL from the rules, the fetched schema, the templates and the request. Replace every template placeholder with a real identifier, separate statements with `;`, and show the SQL in your reply. Only SQL: no Java, no XML, no file.",
      `Call ${STAGE_TOOL} with stage "generate" and all of the SQL as \`sql\`. An empty \`sql\` is refused.`,
    ],
    tools: ["read", "grep", "read_mcp_resource"],
    mcp: [],
    blocked: [...WRITES, "bash"],
    finish: "`sql` = every statement, separated by `;`",
  },
  verify: {
    goal: "Check the SQL against the rules and the schema. This stage is read-only: a fix goes back through generate.",
    steps: [
      "Apply `docs/sql-query-verification-rule.md` and the planned dbms's verification rule file to the SQL, and compare its columns and types with the fetched schema.",
      'Report honestly: `result` "fail" sends you back to generate to fix the listed problems.',
      'On "pass" the plugin also checks DDL, `${}`, SELECT *, the 1=1 rules, missing WHERE, tables outside the plan and leftover template placeholders, and sends you back to generate if any is wrong.',
    ],
    tools: ["read", "grep", "read_mcp_resource"],
    mcp: [],
    blocked: [...WRITES, "bash"],
    finish: '`result` = "pass" or "fail", `note` = findings per rule',
  },
  report: {
    goal: "Record what was done and close the workflow.",
    steps: ["Summarise the outcome: what each query does and anything the user should check."],
    tools: [STAGE_TOOL],
    mcp: [],
    blocked: [...WRITES, "bash"],
    finish: "`note` = the summary; the plugin writes the report file and closes the workflow",
  },
};

export const REQUIRED_INPUTS = {
  db_id: "Database id from fico://databases",
  dbms: `Database type: ${DBMS.join(" or ")}`,
  tables: "Every table the queries use; each one's schema must have been fetched from fico-mcp",
  query_types: `Query types to write: any of ${QUERY_TYPES.join(", ")}`,
} as const;

export interface SqlPlanInputs {
  db_id: string;
  dbms: (typeof DBMS)[number];
  tables: string[];
  query_types: (typeof QUERY_TYPES)[number][];
}

export interface SqlSession {
  stage: SqlStageId;
  request: string;
  cwd: string;
  /** `${db_id}/${table}` (lower case) of every successfully fetched table schema. */
  fetched: Set<string>;
  inputs?: SqlPlanInputs;
  plan?: string;
  planAt?: number;
  userRepliedAt?: number;
  sql?: string;
  rework: number;
  awaitingCalls: number;
  verification: "pending" | "passed" | "incomplete";
  verifyNote?: string;
}

export interface SqlStageInput {
  stage: SqlStageId;
  note?: string;
  inputs?: Partial<SqlPlanInputs>;
  user_approved?: boolean;
  result?: "pass" | "fail";
  sql?: string;
}

const sessions = new SessionStore<SqlSession>(MAX_SESSIONS);

export function startSession(sessionId: string, request: string, cwd: string): SqlSession {
  return sessions.start(sessionId, { stage: "plan", request, cwd, fetched: new Set(), rework: 0, awaitingCalls: 0, verification: "pending" });
}

export const getSession = (sessionId: string): SqlSession | undefined => sessions.get(sessionId);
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

export function renderStageGuide(stageId: SqlStageId): string {
  const stage = STAGES[stageId];
  const lines = [
    `${TAG} Current stage: ${stageId} (plan → generate → verify → report)`,
    `Goal: ${stage.goal}`,
    `Skill: ${SQL_SKILL_NAME}`,
    "Steps:",
    ...stage.steps.map((step, i) => `${i + 1}. ${step}`),
    `Recommended tools: ${stage.tools.join(", ")}`,
  ];
  if (stage.mcp.length > 0) lines.push(`MCP: ${stage.mcp.join("; ")}`);
  lines.push(`Blocked at this stage: ${stage.blocked.join(", ")}`);
  lines.push(`To finish this stage call ${STAGE_TOOL} with stage "${stageId}": ${stage.finish}.`);
  return lines.join("\n");
}

export function gateTool(sessionId: string, tool: string, _args: Record<string, unknown>): string | null {
  const session = sessions.get(sessionId);
  if (!session) return null;
  if (tool !== STAGE_TOOL && awaitingReply(session)) {
    session.awaitingCalls += 1;
    return `${COMMAND_NAME}: the plan is waiting for the user's reply. Do not call ${tool} or any other tool. END YOUR TURN now.`;
  }
  if (STAGES[session.stage].blocked.includes(tool)) {
    return `${COMMAND_NAME}: ${tool} is not allowed in the ${session.stage} stage.\n\n${renderStageGuide(session.stage)}`;
  }
  return null;
}

const INFO_URI = /^fico:\/\/databases\/([^/]+)\/tables\/([^/]+)\/info$/;

export function noteToolResult(
  sessionId: string,
  tool: string,
  metadata: Record<string, unknown>,
  output: string,
  _args: Record<string, unknown> = {},
): void {
  const session = sessions.get(sessionId);
  if (!session || tool !== "read_mcp_resource") return;
  if (metadata.server !== MCP_SERVER || typeof metadata.uri !== "string" || isFailedResource(output)) return;
  const match = INFO_URI.exec(normalizeUri(metadata.uri));
  if (!match) return;
  for (const table of match[2]!.split(",")) if (table.trim()) session.fetched.add(`${match[1]}/${table.trim().toLowerCase()}`);
}

const strings = (v: unknown): string[] =>
  Array.isArray(v) ? [...new Set(v.filter((s): s is string => typeof s === "string").map((s) => s.trim()).filter(Boolean))] : [];

function missingInputs(inputs: Partial<SqlPlanInputs> | undefined): Array<keyof typeof REQUIRED_INPUTS> {
  const missing: Array<keyof typeof REQUIRED_INPUTS> = [];
  if (typeof inputs?.db_id !== "string" || !inputs.db_id.trim() || /[{}]/.test(inputs.db_id)) missing.push("db_id");
  if (!DBMS.includes(inputs?.dbms as never)) missing.push("dbms");
  const tables = strings(inputs?.tables);
  if (tables.length === 0 || tables.some((t) => /[{}]/.test(t))) missing.push("tables");
  const types = strings(inputs?.query_types);
  if (types.length === 0 || types.some((t) => !QUERY_TYPES.includes(t as never))) missing.push("query_types");
  return missing;
}

function sameInputs(a: Partial<SqlPlanInputs>, b: SqlPlanInputs | undefined): boolean {
  const list = (v: unknown): string => strings(v).sort().join("\n");
  return a.db_id?.trim() === b?.db_id && a.dbms === b?.dbms && list(a.tables) === list(b?.tables) && list(a.query_types) === list(b?.query_types);
}

function submitPlan(session: SqlSession, input: SqlStageInput): string {
  const missing = missingInputs(input.inputs);
  if (missing.length > 0) {
    const fields = missing.map((field) => `- ${field}: ${REQUIRED_INPUTS[field]}`).join("\n");
    return `Rejected: required input is missing or invalid.\n${fields}\nFind what the request or ${MCP_SERVER} can tell you. Ask the user for the rest and END YOUR TURN; do not guess. Then submit the plan again.`;
  }
  const raw = input.inputs as SqlPlanInputs;
  const inputs: SqlPlanInputs = { db_id: raw.db_id.trim(), dbms: raw.dbms, tables: strings(raw.tables), query_types: strings(raw.query_types) as SqlPlanInputs["query_types"] };
  const unfetched = inputs.tables.filter((t) => !session.fetched.has(`${inputs.db_id}/${t.toLowerCase()}`));
  if (unfetched.length > 0) {
    const names = unfetched.map((t) => `${inputs.db_id}/${t}`).join(", ");
    const uri = `fico://databases/${inputs.db_id}/tables/${unfetched.join(",")}/info`;
    return `Rejected: the schema was not fetched successfully for: ${names}. Read ${uri} from ${MCP_SERVER} with read_mcp_resource first. If it returns an error, tell the user the error and END YOUR TURN. Never plan, or invent columns, without the schema.`;
  }
  session.inputs = inputs;
  session.plan = input.note;
  session.planAt = Date.now();
  session.userRepliedAt = undefined;
  session.awaitingCalls = 0;
  return "Plan recorded. Show it to the user and END YOUR TURN; do not continue until they reply.";
}

function advance(session: SqlSession, to: SqlStageId, lead: string): string {
  session.stage = to;
  return `${lead}\n\n${renderStageGuide(session.stage)}`;
}

function writeReport(session: SqlSession, summary: string): string {
  const dir = path.join(session.cwd, REPORT_DIR, `report-${localFileStamp()}`);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, "report.md");
  const body = [
    `# ${COMMAND_NAME} 리포트`,
    "",
    `- 요청: ${session.request}`,
    `- DB: ${session.inputs?.db_id} (${session.inputs?.dbms})`,
    `- 테이블: ${(session.inputs?.tables ?? []).join(", ")}`,
    `- 검증 결과: ${session.verification === "passed" ? "통과" : "미완료 (재작업 한도 초과)"}`,
    `- 재작업 횟수: ${session.rework}`,
    "",
    "## 계획",
    session.plan ?? "",
    "",
    "## 최종 SQL",
    "```sql",
    session.sql ?? "",
    "```",
    "",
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

function completeVerify(session: SqlSession, input: SqlStageInput): string {
  if (!input.result) return `Rejected: verify needs \`result\` ("pass" or "fail").`;
  if (!input.note) return "Rejected: verify needs a `note` with the findings per rule.";
  session.verifyNote = input.note;

  const problems = input.result === "pass" ? checkSql(session.sql ?? "", session.inputs?.tables ?? []) : [];
  if (input.result === "pass" && problems.length === 0) {
    session.verification = "passed";
    return advance(session, "report", "Verification passed.");
  }

  const detail = problems.length > 0 ? `The plugin found problems:\n${problems.join("\n")}` : input.note;
  if (problems.length > 0) session.verifyNote = `${input.note}\n\n${detail}`;
  session.rework += 1;
  if (session.rework > MAX_REWORK) {
    session.verification = "incomplete";
    return advance(session, "report", `Rework limit (${MAX_REWORK}) reached. Report this run as INCOMPLETE.\n${detail}`);
  }
  return advance(session, "generate", `Back to generate (rework ${session.rework}/${MAX_REWORK}). Fix and submit the full SQL again:\n${detail}`);
}

export function completeStage(sessionId: string, input: SqlStageInput): string {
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
      if (!session.plan || session.planAt === undefined) return "Rejected: submit the plan as `note` first.";
      if (awaitingReply(session)) {
        session.awaitingCalls += 1;
        return "Rejected: the plan is recorded and the user has not replied yet. Do not call any tool. END YOUR TURN now.";
      }
      if (!input.user_approved) return "Rejected: pass user_approved=true once the user approved, or a revised `note`.";
      return advance(session, "generate", "Plan approved.");
    }
    case "generate":
      if (!input.sql?.trim()) return "Rejected: generate needs the SQL in `sql`.";
      session.sql = input.sql.trim();
      return advance(session, "verify", "SQL recorded.");
    case "verify":
      return completeVerify(session, input);
    case "report": {
      if (!input.note) return "Rejected: report needs a `note` with the summary.";
      const file = writeReport(session, input.note);
      const sql = session.sql ?? "";
      sessions.delete(sessionId);
      return `Report written: ${file}\nWorkflow closed. Tell the user the final SQL, the verification result and the report path.\n\n\`\`\`sql\n${sql}\n\`\`\``;
    }
  }
}

export const COMMAND_DESCRIPTION = "FICO 테이블 스키마 기반 SQL 쿼리 생성 (계획 → 생성 → 검증 → 리포트)";

export const STAGE_TOOL_DESCRIPTION =
  "Finish the current stage of the /f-sql-query-gen workflow (plan, generate, verify, report) and get the next stage's guide. Only callable meaningfully while that workflow is active.";

export const COMMAND_TEMPLATE = `Generate SQL queries for the FICO table schema by following the stages below. The plugin enforces them: tools outside the current stage are rejected, and every ${STAGE_TOOL} result tells you the next stage. Only SQL is produced: never write a file.

${renderStageGuide("plan")}

User request: $ARGUMENTS`;
