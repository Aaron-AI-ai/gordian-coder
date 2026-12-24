/**
 * The stage engine the SQL-writing commands share: the graph, the per-session state, the
 * schema-fetch gate, rework and the report. A command is a `SqlWorkflowSpec`; what only it
 * needs (a wiki search, EXPLAIN) goes in through the optional hooks.
 *
 *   plan → generate → verify ─pass→ report (closes the session)
 *              ↑_______fail___|
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { localFileStamp } from "../time";
import { MCP_SERVER } from "../pb-online/names";
import { SessionStore, awaitingReply, noteReply, takeAbort, planStage, overlayInputs } from "../plan-gate";
import { type Stage, isFailedResource, normalizeUri } from "../pb-online/workflow";

export const MAX_REWORK = 3;
// ponytail: in-memory like the other workflows, so a server restart drops the gate.
const MAX_SESSIONS = 50;

export type SqlStageId = "plan" | "generate" | "verify" | "report";

export const DBMS = ["oracle", "postgresql"] as const;
export type QueryType = "select" | "insert" | "update" | "delete" | "merge";

/** `unavailable`: the database could not be asked, which says nothing about the SQL. */
export type Explained = { state: "valid" } | { state: "invalid" | "unavailable"; error: string };

/** A table as fico-mcp describes it. */
export interface TableSchema {
  table_name: string;
  comment?: string | null;
  primary_key: string[];
  columns: Array<{ name: string; type: string; nullable: boolean; comment?: string | null }>;
}

export interface SqlPlanInputs {
  db_id: string;
  dbms: (typeof DBMS)[number];
  tables: string[];
  query_types: QueryType[];
  /** Keys of the SQL wiki documents the plan follows, for a workflow that searches the wiki. */
  references?: string[];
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
  /** SQL wiki documents a search of this session returned; undefined until it searched. */
  found?: Set<string>;
  /** The database's answer per statement (`statementKey`). */
  explained: Map<string, Explained>;
  /** Verify calls refused because a statement was never sent to EXPLAIN. */
  explainRefusals: number;
}

export interface SqlStageInput {
  stage: SqlStageId;
  note?: string;
  inputs?: Partial<SqlPlanInputs>;
  user_approved?: boolean;
  result?: "pass" | "fail";
  sql?: string;
}

export interface SqlWorkflowSpec {
  COMMAND_NAME: string;
  STAGE_TOOL: string;
  SKILL_NAME: string;
  REPORT_DIR: string;
  QUERY_TYPES: readonly QueryType[];
  STAGES: Record<SqlStageId, Stage>;
  /** The stage tool takes the plan's inputs beside `note`, not in an `inputs` object. */
  FLAT_INPUTS?: boolean;
  /** Recorded for a pass reported without a note; a command without it refuses such a pass. */
  PASS_NOTE?: string;
  /** Written as the report's summary when the model sends none; a command without it refuses such a report. */
  REPORT_NOTE?: string;
  /** Recorded for a fail reported without a note, which then goes back to generate with what the plugin finds; a command without it refuses such a fail. */
  FAIL_NOTE?: string;
  /** Problems of the submitted SQL when the model reports a pass; any sends it back to generate. */
  check(session: SqlSession): string[];
  /** A reason to refuse this tool call, judged by its arguments. */
  gateArgs?(tool: string, args: Record<string, unknown>): string | undefined;
  noteTool?(session: SqlSession, tool: string, output: string, args: Record<string, unknown>, metadata: Record<string, unknown>): void;
  /** Inputs the session already knows beyond the fetched schemas, for a plan call that left them out. */
  knownInputs?(session: SqlSession, note: string, given: Partial<SqlPlanInputs> | undefined): Partial<SqlPlanInputs>;
  /** Why this otherwise complete plan is refused. */
  planProblem?(session: SqlSession, inputs: SqlPlanInputs, note: string): string | undefined;
  /** Added to the generate guide when the plan is approved. */
  approvedText?(session: SqlSession): string | undefined;
  /** Why a pass is not taken yet; does not count as rework. */
  verifyProblem?(session: SqlSession): string | undefined;
  /** Said with a pass. */
  passedText?(session: SqlSession): string | undefined;
  reportLines?(session: SqlSession): string[];
}

const INFO_URI = /^fico:\/\/databases\/([^/]+)\/tables\/([^/]+)\/info$/;

const strings = (v: unknown): string[] =>
  Array.isArray(v) ? [...new Set(v.filter((s): s is string => typeof s === "string").map((s) => s.trim()).filter(Boolean))] : [];

export function createSqlWorkflow(spec: SqlWorkflowSpec) {
  const { COMMAND_NAME, STAGE_TOOL } = spec;
  const sessions = new SessionStore<SqlSession>(MAX_SESSIONS);
  const required = {
    db_id: "Database id from fico://databases",
    dbms: `Database type: ${DBMS.join(" or ")}`,
    tables: "Every table the queries use; each one's schema must have been fetched from fico-mcp",
    query_types: `Query types to write: any of ${spec.QUERY_TYPES.join(", ")}`,
  } as const;

  function startSession(sessionId: string, request: string, cwd: string): SqlSession {
    return sessions.start(sessionId, { stage: "plan", request, cwd, fetched: new Set(), rework: 0, awaitingCalls: 0, verification: "pending", explained: new Map(), explainRefusals: 0 });
  }

  const getSession = (sessionId: string): SqlSession | undefined => sessions.get(sessionId);
  function endSession(sessionId: string): void {
    sessions.delete(sessionId);
  }

  function noteUserMessage(sessionId: string, createdAt: number): void {
    const session = sessions.get(sessionId);
    if (session) noteReply(session, createdAt);
  }

  function takeAbortRequest(sessionId: string): boolean {
    const session = sessions.get(sessionId);
    return session ? takeAbort(session) : false;
  }

  function renderStageGuide(stageId: SqlStageId): string {
    const stage = spec.STAGES[stageId];
    const lines = [
      `[${COMMAND_NAME}] Current stage: ${stageId} (plan → generate → verify → report)`,
      `Goal: ${stage.goal}`,
      `Skill: ${spec.SKILL_NAME}`,
      "Steps:",
      ...stage.steps.map((step, i) => `${i + 1}. ${step}`),
      `Recommended tools: ${stage.tools.join(", ")}`,
    ];
    if (stage.mcp.length > 0) lines.push(`MCP: ${stage.mcp.join("; ")}`);
    lines.push(`Blocked at this stage: ${stage.blocked.join(", ")}`);
    lines.push(`To finish this stage call ${STAGE_TOOL} with stage "${stageId}": ${stage.finish}.`);
    return lines.join("\n");
  }

  function gateTool(sessionId: string, tool: string, args: Record<string, unknown>): string | null {
    const session = sessions.get(sessionId);
    if (!session) return null;
    if (tool !== STAGE_TOOL && awaitingReply(session)) {
      session.awaitingCalls += 1;
      return `${COMMAND_NAME}: the plan is waiting for the user's reply. Do not call ${tool} or any other tool. END YOUR TURN now.`;
    }
    if (spec.STAGES[session.stage].blocked.includes(tool)) {
      return `${COMMAND_NAME}: ${tool} is not allowed in the ${session.stage} stage.\n\n${renderStageGuide(session.stage)}`;
    }
    return spec.gateArgs?.(tool, args) ?? null;
  }

  function noteToolResult(
    sessionId: string,
    tool: string,
    metadata: Record<string, unknown>,
    output: string,
    args: Record<string, unknown> = {},
  ): void {
    const session = sessions.get(sessionId);
    if (!session) return;
    spec.noteTool?.(session, tool, output, args, metadata);
    if (tool !== "read_mcp_resource") return;
    if (metadata.server !== MCP_SERVER || typeof metadata.uri !== "string" || isFailedResource(output)) return;
    const match = INFO_URI.exec(normalizeUri(metadata.uri));
    if (!match) return;
    for (const table of match[2]!.split(",")) if (table.trim()) session.fetched.add(`${match[1]}/${table.trim().toLowerCase()}`);
  }

  function missingInputs(inputs: Partial<SqlPlanInputs> | undefined): Array<keyof typeof required> {
    const missing: Array<keyof typeof required> = [];
    if (typeof inputs?.db_id !== "string" || !inputs.db_id.trim() || /[{}]/.test(inputs.db_id)) missing.push("db_id");
    if (!DBMS.includes(inputs?.dbms as never)) missing.push("dbms");
    const tables = strings(inputs?.tables);
    if (tables.length === 0 || tables.some((t) => /[{}]/.test(t))) missing.push("tables");
    const types = strings(inputs?.query_types);
    if (types.length === 0 || types.some((t) => !spec.QUERY_TYPES.includes(t as never))) missing.push("query_types");
    return missing;
  }

  /** The arguments to add, filled with what the session already knows: a model that left them out does not see where they go. */
  function inputsExample(session: SqlSession, given: Partial<SqlPlanInputs> | undefined): string {
    const fetched = [...session.fetched].map((f) => f.split("/"));
    const example = {
      db_id: given?.db_id ?? fetched[0]?.[0] ?? "<db_id>",
      dbms: given?.dbms ?? DBMS.join(" | "),
      tables: given?.tables ?? (fetched.length ? fetched.map((f) => f[1]) : ["<table>"]),
      query_types: given?.query_types ?? [spec.QUERY_TYPES.join(" | ")],
      ...(session.found ? { references: given?.references ?? (session.found.size ? ["<key>"] : ["none"]) } : {}),
    };
    const json = JSON.stringify(example);
    if (spec.FLAT_INPUTS) return `They are arguments of the call beside \`stage\` and \`note\`, not part of the note text: ${json.slice(1, -1)}`;
    return `They go in the \`inputs\` argument, an object beside \`stage\` and \`note\`, not in the note text: "inputs": ${json}`;
  }

  function sameInputs(a: Partial<SqlPlanInputs>, b: SqlPlanInputs | undefined): boolean {
    const list = (v: unknown): string => strings(v).sort().join("\n");
    return a.db_id?.trim() === b?.db_id && a.dbms === b?.dbms && list(a.tables) === list(b?.tables) && list(a.query_types) === list(b?.query_types) && list(a.references) === list(b?.references);
  }

  /**
   * The call's inputs, with what it left out taken from the session. Seen live: a model writes the
   * plan in its reply and calls the stage with no inputs at all, again and again, whatever it is told.
   */
  function withKnown(session: SqlSession, given: Partial<SqlPlanInputs> | undefined, note: string): { inputs: Partial<SqlPlanInputs>; filled: Array<keyof SqlPlanInputs> } {
    const dbs = [...new Set([...session.fetched].map((f) => f.slice(0, f.indexOf("/"))))];
    const db = dbs.length === 1 ? dbs[0]! : undefined;
    const known: Partial<SqlPlanInputs> = {
      ...(db ? { db_id: db, tables: [...session.fetched].map((f) => f.slice(db.length + 1)) } : {}),
      ...spec.knownInputs?.(session, note, given),
    };
    const inputs = overlayInputs(given ?? {}, known as SqlPlanInputs) ?? {};
    const has = (v: unknown): boolean => (Array.isArray(v) ? v.length > 0 : v !== undefined && v !== null && v !== "");
    const filled = (Object.keys(known) as Array<keyof SqlPlanInputs>).filter((k) => !has(given?.[k]) && has(known[k]));
    return { inputs, filled };
  }

  function submitPlan(session: SqlSession, call: SqlStageInput): string {
    const { inputs: given, filled } = withKnown(session, call.inputs, call.note ?? "");
    const input = { ...call, inputs: given };
    const missing = missingInputs(input.inputs);
    if (missing.length > 0) {
      const fields = missing.map((field) => `- ${field}: ${required[field]}`).join("\n");
      return `Rejected: required input is missing or invalid.\n${fields}\n${inputsExample(session, input.inputs)}\nFind what the request or ${MCP_SERVER} can tell you. Ask the user for the rest and END YOUR TURN; do not guess. Then submit the plan again.`;
    }
    const raw = input.inputs as SqlPlanInputs;
    const inputs: SqlPlanInputs = { db_id: raw.db_id.trim(), dbms: raw.dbms, tables: strings(raw.tables), query_types: strings(raw.query_types) as QueryType[], references: strings(raw.references) };
    const unfetched = inputs.tables.filter((t) => !session.fetched.has(`${inputs.db_id}/${t.toLowerCase()}`));
    if (unfetched.length > 0) {
      const names = unfetched.map((t) => `${inputs.db_id}/${t}`).join(", ");
      const uri = `fico://databases/${inputs.db_id}/tables/${unfetched.join(",")}/info`;
      return `Rejected: the schema was not fetched successfully for: ${names}. Read ${uri} from ${MCP_SERVER} with read_mcp_resource first. If it returns an error, tell the user the error and END YOUR TURN. Never plan, or invent columns, without the schema.`;
    }
    const refused = spec.planProblem?.(session, inputs, input.note ?? "");
    if (refused) return refused;
    session.inputs = inputs;
    session.plan = input.note;
    session.planAt = Date.now();
    session.userRepliedAt = undefined;
    session.awaitingCalls = 0;
    const taken = filled.length ? ` Taken from this session because the call left them out: ${filled.map((k) => `${k}=${JSON.stringify(inputs[k])}`).join(", ")}.` : "";
    return `Plan recorded.${taken} Show it to the user and END YOUR TURN; do not continue until they reply.`;
  }

  function advance(session: SqlSession, to: SqlStageId, lead: string): string {
    session.stage = to;
    return `${lead}\n\n${renderStageGuide(session.stage)}`;
  }

  function writeReport(session: SqlSession, summary: string): string {
    const dir = path.join(session.cwd, spec.REPORT_DIR, `report-${localFileStamp()}`);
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
      ...(spec.reportLines?.(session) ?? []),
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

  function completeVerify(session: SqlSession, call: SqlStageInput): string {
    // Seen live: a model sends verify with no arguments at all, again and again. A pass is judged by the plugin's own checks anyway.
    const input: SqlStageInput = call.result ? call : { ...call, result: "pass" };
    const note = input.note || (input.result === "pass" ? spec.PASS_NOTE : spec.FAIL_NOTE);
    if (!note) return "Rejected: verify needs a `note` with the findings per rule.";
    if (input.result === "pass") {
      const refused = spec.verifyProblem?.(session);
      if (refused) return refused;
    }
    session.verifyNote = note;

    // A fail without its reasons still learns what the plugin sees: seen live, a model resent it again and again.
    const problems = input.result === "pass" || !input.note ? spec.check(session) : [];
    if (input.result === "pass" && problems.length === 0) {
      session.verification = "passed";
      return advance(session, "report", ["Verification passed.", spec.passedText?.(session)].filter(Boolean).join("\n"));
    }

    const detail = problems.length > 0 ? `The plugin found problems:\n${problems.join("\n")}` : note;
    if (problems.length > 0) session.verifyNote = `${note}\n\n${detail}`;
    session.rework += 1;
    if (session.rework > MAX_REWORK) {
      session.verification = "incomplete";
      return advance(session, "report", `Rework limit (${MAX_REWORK}) reached. Report this run as INCOMPLETE.\n${detail}`);
    }
    return advance(session, "generate", `Back to generate (rework ${session.rework}/${MAX_REWORK}). Fix and submit the full SQL again:\n${detail}`);
  }

  function completeStage(sessionId: string, input: SqlStageInput): string {
    const session = sessions.get(sessionId);
    if (!session) return `No /${COMMAND_NAME} workflow is active in this session.`;
    if (input.stage !== session.stage) {
      return `Rejected: the current stage is ${session.stage}, not ${input.stage}.\n\n${renderStageGuide(session.stage)}`;
    }

    switch (session.stage) {
      case "plan": {
        return planStage(session, input, {
          sameInputs: (given) => sameInputs(given, session.inputs),
          submit: (call) => submitPlan(session, call),
          approve: () => advance(session, "generate", ["Plan approved.", spec.approvedText?.(session)].filter(Boolean).join("\n\n")),
        });
      }
      case "generate":
        if (!input.sql?.trim()) return `Rejected: the call has no \`sql\` argument. SQL shown only in your reply is not submitted. Call ${STAGE_TOOL} again with stage "generate" and \`sql\` = every statement as plain text, separated by \`;\`.`;
        session.sql = input.sql.trim();
        session.explainRefusals = 0;
        return advance(session, "verify", "SQL recorded.");
      case "verify":
        return completeVerify(session, input);
      case "report": {
        const summary = input.note || spec.REPORT_NOTE;
        if (!summary) return "Rejected: report needs a `note` with the summary.";
        const file = writeReport(session, summary);
        const sql = session.sql ?? "";
        sessions.delete(sessionId);
        return `Report written: ${file}\nWorkflow closed. Tell the user the final SQL, the verification result and the report path.\n\n\`\`\`sql\n${sql}\n\`\`\``;
      }
    }
  }

  return { startSession, getSession, endSession, noteUserMessage, takeAbortRequest, renderStageGuide, gateTool, noteToolResult, completeStage };
}
