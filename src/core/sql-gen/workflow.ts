/**
 * /f-sql-query-gen: SQL from the table schema alone. The flow is the shared SQL engine; the SQL
 * rules live in the `f-sql-query-gen` skill and the schema in fico-mcp. The model never writes a
 * file: the plugin writes the report and closes the session.
 */

import { MCP_SERVER, SQL_SKILL_NAME } from "../pb-online/names";
import { MAX_WAIT_CALLS } from "../plan-gate";
import { type Stage, WRITES } from "../pb-online/workflow";
import { SQL_WIKI_STEP } from "../sql-wiki/consume";
import { type SqlStageId, MAX_REWORK, createSqlWorkflow } from "./engine";
import { checkSql } from "./sql-check";

export { SQL_SKILL_NAME as SKILL_NAME, MCP_SERVER, MAX_REWORK, MAX_WAIT_CALLS };
export type { SqlStageInput } from "./engine";

export const COMMAND_NAME = "f-sql-query-gen";
export const STAGE_TOOL = "f_sql_query_gen_stage";
export const REPORT_DIR = ".fico/report/f-sql-query-gen";

export const STAGES: Record<SqlStageId, Stage> = {
  plan: {
    goal: "Understand the request and fetch the table schemas, then get the user's approval. Nothing is written here.",
    steps: [
      `Load the \`${SQL_SKILL_NAME}\` skill with the skill tool and read its \`docs/sql-query-rule.md\`. If the skill or the ${MCP_SERVER} server is missing, STOP and tell the user to run \`gdc fico-check\`; never invent a schema.`,
      "If the request names neither the database type nor what the query should do, ask the user and END YOUR TURN before doing anything else.",
      "Read `fico://databases` to find the `db_id` and its `dbms` (oracle or postgresql).",
      "Read `fico://databases/{db_id}/tables/{table1,table2}/info` for every table the queries use, replacing every placeholder with a real value. If it fails, tell the user the error and END YOUR TURN. Never guess columns.",
      SQL_WIKI_STEP,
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

const workflow = createSqlWorkflow({
  COMMAND_NAME,
  STAGE_TOOL,
  SKILL_NAME: SQL_SKILL_NAME,
  REPORT_DIR,
  QUERY_TYPES: ["select", "insert", "update", "delete"],
  STAGES,
  check: (session) => checkSql(session.sql ?? "", session.inputs?.tables ?? []),
});
export const { startSession, getSession, endSession, noteUserMessage, takeAbortRequest, renderStageGuide, gateTool, noteToolResult, completeStage } = workflow;

export const COMMAND_DESCRIPTION = "FICO 테이블 스키마 기반 SQL 쿼리 생성 (계획 → 생성 → 검증 → 리포트)";

export const STAGE_TOOL_DESCRIPTION =
  "Finish the current stage of the /f-sql-query-gen workflow (plan, generate, verify, report) and get the next stage's guide. Only callable meaningfully while that workflow is active.";

export const COMMAND_TEMPLATE = `Generate SQL queries for the FICO table schema by following the stages below. The plugin enforces them: tools outside the current stage are rejected, and every ${STAGE_TOOL} result tells you the next stage. Only SQL is produced: never write a file.

${renderStageGuide("plan")}

User request: $ARGUMENTS`;
