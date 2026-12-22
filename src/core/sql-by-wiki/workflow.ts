/**
 * /f-sql-query-by-wiki: SQL modelled on the project's own SQL. The wiki of /f-sql-wiki gives the
 * shape and the style, fico-mcp the columns, and the database itself says with EXPLAIN whether the
 * result is valid. Without a wiki, or without a similar SQL in it, the schema alone is used.
 */

import { MCP_SERVER, SQL_BY_WIKI_SKILL_NAME } from "../pb-online/names";
import { type Stage, WRITES, isFailedResource, jsonBody } from "../pb-online/workflow";
import { type Explained, type QueryType, type SqlPlanInputs, type SqlSession, type SqlStageId, type TableSchema, createSqlWorkflow } from "../sql-gen/engine";
import { SEARCH_TOOL, searchWiki, sqlByKey, type SearchInput } from "../sql-wiki/search";
import { checkStatements, statementKey, statementsOf, styleProblems } from "./check";
import { logicProblems, partialKeyNotices } from "./logic";

export { SQL_BY_WIKI_SKILL_NAME as SKILL_NAME, SEARCH_TOOL };

export const COMMAND_NAME = "f-sql-query-by-wiki";
export const STAGE_TOOL = "f_sql_query_by_wiki_stage";
export const REPORT_DIR = ".fico/report/f-sql-query-by-wiki";
export const QUERY_TYPES = ["select", "insert", "update", "delete", "merge"] as const satisfies readonly QueryType[];
export const EXPLAIN_TOOL = "explain_sql";
/** The section of a plan that names what the request left open, so the user settles it with the approval. */
export const OPEN_POINTS = "## 확인할 기준";
/** `references` of a plan that follows none of the found SQL. */
const NONE = "none";

export const STAGES: Record<SqlStageId, Stage> = {
  plan: {
    goal: "Find similar SQL in the wiki, fetch the table schemas, and get the user's approval. Nothing is written here.",
    steps: [
      `Load the \`${SQL_BY_WIKI_SKILL_NAME}\` skill with the skill tool. If the skill or the ${MCP_SERVER} server is missing, STOP and tell the user to run \`gdc fico-check\`; never invent a schema.`,
      "If the request does not say what the query should do, ask the user and END YOUR TURN before doing anything else.",
      "Read `fico://databases` to find the `db_id` and its `dbms` (oracle or postgresql). Use the default database when the user named none, and say so in the plan.",
      `Call ${SEARCH_TOOL} with the request in the user's own business words, the tables the user named, the dbms and the query type. Search again only with different words or for another query type. No match: go on with the schema alone.`,
      "Decide the tables: the ones the user named, else the ones the found SQL uses. Read `fico://databases/{db_id}/tables/{table1,table2}/info` for all of them. If it fails, tell the user the error and END YOUR TURN. Never guess tables or columns.",
      `Write the plan for the user in your reply: what the query does, tables, join keys and where they come from, columns with their Korean names, conditions, and which found SQL it follows and why. Read the skill's \`docs/open-points.md\` and end the plan with \`${OPEN_POINTS}\`: what the request leaves open and changes the result, your choice, and what differs otherwise (or "없음"). Then call ${STAGE_TOOL} with stage "plan", the plan as \`note\`, db_id, dbms, tables, query_types and references. Once it is accepted, END YOUR TURN.`,
      `After the user approves, call ${STAGE_TOOL} with stage "plan" and user_approved=true. If they ask for changes, submit a new \`note\` and ask again.`,
    ],
    tools: ["skill", SEARCH_TOOL, "read", "list_mcp_resources", "read_mcp_resource"],
    mcp: [`${MCP_SERVER}: fico://databases`, `${MCP_SERVER}: fico://databases/{db_id}/tables/{table1,table2}/info`],
    blocked: [...WRITES, "bash"],
    finish: `\`note\` = the plan, with db_id, dbms, tables, query_types and references (keys of the found SQL you follow, or ["${NONE}"] when none is similar), then \`user_approved\` = true after the user's reply`,
  },
  generate: {
    goal: "Write the approved queries in the style of the referenced SQL, show them, and submit them.",
    steps: [
      "Take the shape and the style from the referenced SQL: layout, aliases, parameter comments, CHAR handling, paging. Take tables, columns, types and Korean names from the fetched schema only.",
      "The skill's rules win over the reference: `WHERE 1=1` in the outer SELECT even when the reference has none, never `1=1` in UPDATE or DELETE, `#{}` only, no `SELECT *`.",
      `Show the SQL in your reply and call ${STAGE_TOOL} with stage "generate" and all of the SQL as \`sql\`, statements separated by \`;\`. Only plain SQL: no Java, no XML, no file.`,
    ],
    tools: [SEARCH_TOOL, "read", "read_mcp_resource"],
    mcp: [],
    blocked: [...WRITES, "bash"],
    finish: "`sql` = every statement, separated by `;`",
  },
  verify: {
    goal: "Check the SQL with the database and against the request. This stage is read-only: a fix goes back through generate.",
    steps: [
      `Call the ${MCP_SERVER} tool \`${EXPLAIN_TOOL}\` with the db_id and the submitted SQL, one statement per call and unchanged. It does not run the statement.`,
      "Check what the database cannot: the conditions and the result match the request, join keys are complete (no duplicated rows), parameter types match their columns, and the style matches the referenced SQL.",
      'Report honestly: `result` "fail" sends you back to generate to fix the listed problems. On "pass" the plugin checks the rules, the style and the EXPLAIN results itself.',
    ],
    tools: [EXPLAIN_TOOL, "read", "read_mcp_resource"],
    mcp: [`${MCP_SERVER}: ${EXPLAIN_TOOL}(db_id, sql)`],
    blocked: [...WRITES, "bash"],
    finish: '`result` = "pass" or "fail", `note` = the findings',
  },
  report: {
    goal: "Record what was done and close the workflow.",
    steps: ["Summarise the outcome: what each query does, which SQL it follows and anything the user should check."],
    tools: [STAGE_TOOL],
    mcp: [],
    blocked: [...WRITES, "bash"],
    finish: "`note` = the summary; the plugin writes the report file and closes the workflow",
  },
};

const followed = (session: SqlSession): string[] => (session.inputs?.references ?? []).filter((r) => r !== NONE);
const answerOf = (session: SqlSession, statement: string): Explained | undefined => session.explained.get(statementKey(statement));

/** Reads the answer of `explain_sql`; anything but a clear yes or no is `unavailable`. */
function explainedOf(output: string): Explained {
  const body = jsonBody(output);
  if (body?.valid === true) return { state: "valid" };
  if (body?.valid === false) return { state: "invalid", error: String(body.db_error ?? "") };
  return { state: body?.status === 400 ? "invalid" : "unavailable", error: String(body?.error ?? output).slice(0, 300) };
}

/** Table schemas the model fetched, by `db_id/table`; the checks need nullable columns and primary keys. */
const schemas = new WeakMap<SqlSession, Map<string, TableSchema>>();
const schemasOf = (session: SqlSession): TableSchema[] => {
  const known = schemas.get(session);
  return known ? (session.inputs?.tables ?? []).flatMap((t) => known.get(`${session.inputs!.db_id}/${t.toLowerCase()}`) ?? []) : [];
};

function schemasIn(output: string): TableSchema[] {
  const tables = isFailedResource(output) ? undefined : jsonBody(output)?.tables_info;
  return Array.isArray(tables)
    ? tables.filter((t) => typeof t?.table_name === "string" && Array.isArray(t.columns)).map((t) => ({ table_name: t.table_name, comment: t.comment, primary_key: t.primary_key ?? [], columns: t.columns, sample_rows: t.sample_rows }))
    : [];
}

/** What the searches of a session asked for: a plan call without inputs takes them from here. */
const searched = new WeakMap<SqlSession, { dbms?: SqlPlanInputs["dbms"]; types: Set<QueryType> }>();

/** The `## 확인할 기준` section of a plan, up to the next heading; undefined when it is not a heading of its own. */
export function openPoints(note: string): string | undefined {
  const at = note.search(/^#{1,6}\s*확인할 기준\s*$/m);
  if (at < 0) return undefined;
  const rest = note.slice(at).split("\n").slice(1).join("\n");
  const next = rest.search(/^#{1,6}\s/m);
  return next < 0 ? rest : rest.slice(0, next);
}

const CODE_COLUMN = /(CODE|_CD|_YN|_TP|DVSN|CLSS|_GB)$/i;

/**
 * Code values the plan compares with, that nothing it read gives: not the request, the found SQL,
 * the column comment, the sample rows, nor the plan's own open points. Seen in the evaluation: a model
 * writes `'N'` for a flag stored as `'0'`, and the query returns nothing.
 */
export function unsourcedCodes(note: string, request: string, schemas: TableSchema[], foundSql: string[]): string[] {
  const body = note.replace(openPoints(note) ?? "\u0000", "");
  const sources = [request, openPoints(note) ?? "", ...foundSql].join("\n");
  const columns = new Map(schemas.flatMap((t) => t.columns.map((c) => [c.name.toUpperCase(), { c, rows: t.sample_rows ?? [] }] as const)));
  const out: string[] = [];
  for (const m of body.matchAll(/\b(?:\w+\.)?(\w+)\s*(?:=|<>|!=|(?:NOT\s+)?IN\s*\()\s*((?:'[^']*'\s*,?\s*)+)/gi)) {
    const name = m[1]!.toUpperCase();
    const col = columns.get(name);
    if (!col || !CODE_COLUMN.test(name)) continue;
    const seen = new Set(col.rows.map((r) => String(Object.entries(r).find(([k]) => k.toUpperCase() === name)?.[1] ?? "").trim()));
    for (const v of [...m[2]!.matchAll(/'([^']*)'/g)].map((x) => x[1]!.trim())) {
      if (!v || seen.has(v) || (col.c.comment ?? "").includes(v) || sources.includes(`'${v}'`) || new RegExp(`(^|[^\\w])${v.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}([^\\w]|$)`).test(request)) continue;
      out.push(`${name} = '${v}'`);
    }
  }
  return [...new Set(out)];
}

/** `#{name}` of the SQL that the request, which names its parameters, does not have. */
export function unknownParams(sql: string, request: string): string[] {
  const names = (text: string): string[] => [...text.matchAll(/#\{\s*(\w+)/g)].map((m) => m[1]!);
  const given = new Set(names(request));
  return given.size ? [...new Set(names(sql).filter((n) => !given.has(n)))] : [];
}

const workflow = createSqlWorkflow({
  COMMAND_NAME,
  STAGE_TOOL,
  SKILL_NAME: SQL_BY_WIKI_SKILL_NAME,
  REPORT_DIR,
  QUERY_TYPES,
  STAGES,
  FLAT_INPUTS: true,

  // ponytail: matches the path in the arguments only; a project-wide grep can still print report lines.
  gateArgs: (_tool, args) =>
    /\.fico[\\/]+report\b/.test(JSON.stringify(args))
      ? `${COMMAND_NAME}: do not read .fico/report. An earlier report answers another request, with criteria the user may never have confirmed. Follow only the SQL wiki (${SEARCH_TOOL}) and the schema.`
      : undefined,
  PASS_NOTE: "모델이 점검 내용을 따로 남기지 않음 (규칙, 스타일, DB 확인은 플러그인이 검사)",
  FAIL_NOTE: "모델이 실패 이유를 남기지 않음",

  knownInputs(session, note, given) {
    const asked = searched.get(session);
    const found = [...(session.found ?? [])];
    // A plan names the SQL it follows by a shorter key (`ac-acnt-online/online/SelClntMapper/sel`).
    const named = found.filter((k) => note.includes(k.split("/").at(-2)!));
    const types = asked?.types.size ? [...asked.types] : QUERY_TYPES.filter((t) => new RegExp(`\\b${t}\\b`, "i").test(note));
    return {
      ...(asked?.dbms ? { dbms: asked.dbms } : {}),
      query_types: types.length ? types : ["select"],
      // A call with no inputs at all and no found SQL named is written from the schema: seen live, such a model never adds them.
      ...(named.length ? { references: named } : session.found && (found.length === 0 || !Object.keys(given ?? {}).length) ? { references: [NONE] } : {}),
    };
  },

  check(session) {
    const sql = session.sql ?? "";
    const invented = unknownParams(sql, session.request);
    return [
      ...(invented.length ? [`Parameters the request does not have: ${invented.map((n) => `#{${n}}`).join(", ")}. Use only the parameters the user gave.`] : []),
      ...checkStatements(sql, session.inputs?.tables ?? [], session.inputs?.query_types ?? QUERY_TYPES),
      ...logicProblems(sql, session.inputs?.dbms, schemasOf(session)),
      ...styleProblems(sql, sqlByKey(session.cwd, followed(session)).map((r) => r.sql)),
      ...statementsOf(sql).flatMap((s) => {
        const answer = answerOf(session, s);
        return answer?.state === "invalid" ? [`The database refuses it: ${answer.error}`] : [];
      }),
    ];
  },

  noteTool(session, tool, output, args, metadata) {
    const db = tool === "read_mcp_resource" ? /^fico:\/\/databases\/([^/]+)\/tables\//.exec(String(metadata.uri ?? ""))?.[1] : undefined;
    if (db) {
      const known = schemas.get(session) ?? new Map<string, TableSchema>();
      for (const t of schemasIn(output)) known.set(`${db}/${t.table_name.toLowerCase()}`, t);
      schemas.set(session, known);
    }
    // The MCP client prefixes the server name.
    if (tool.endsWith(EXPLAIN_TOOL) && typeof args.sql === "string" && args.db_id === session.inputs?.db_id) session.explained.set(statementKey(args.sql), explainedOf(output));
  },

  planProblem(session, inputs, note) {
    if (!session.found) return `Rejected: search the SQL wiki first. Call ${SEARCH_TOOL} with the request in business words, tables, dbms and query_type, then submit the plan again.`;
    const given = inputs.references ?? [];
    if (session.found.size > 0 && given.length === 0) return `Rejected: \`references\` is missing. Name the found SQL the plan follows, or ["${NONE}"] when none is similar:\n${[...session.found].map((k) => `- ${k}`).join("\n")}`;
    const unknown = given.filter((k) => k !== NONE && !session.found!.has(k));
    if (unknown.length > 0) return `Rejected: ${unknown.join(", ")} did not come from ${SEARCH_TOOL}. Use the keys it returned, or ["${NONE}"].`;
    const open = openPoints(note);
    if (open === undefined || !/^\s*\|.*\|\s*$/m.test(open) && !/없음/.test(open)) return `Rejected: the plan does not say what the request leaves open. Read the skill's \`docs/open-points.md\`, end your reply and \`note\` with a \`${OPEN_POINTS}\` heading on its own line and the table under it (번호, 기준, 이 계획의 선택, 다르게 하면; "없음" when nothing is open), and submit the whole plan again.`;
    if (!/NULL|빈 ?값|공백/i.test(open)) return `Rejected: \`${OPEN_POINTS}\` has no row on blank and NULL. Add one (docs/open-points.md, "Blank and NULL"): what a blank or NULL parameter does, and whether a missing value comes back as NULL, ' ' or 0. Show it in your reply and submit the whole plan again.`;
    const tables = new Set(inputs.tables.map((t) => t.toLowerCase()));
    const known = [...(schemas.get(session)?.entries() ?? [])].filter(([k]) => k.startsWith(`${inputs.db_id}/`) && tables.has(k.slice(inputs.db_id.length + 1))).map(([, t]) => t);
    const codes = unsourcedCodes(note, session.request, known, sqlByKey(session.cwd, [...session.found]).map((r) => r.sql));
    if (codes.length) return `Rejected: nothing you read gives these code values: ${codes.join(", ")}. Not the request, the found SQL, the column comment nor the sample rows. Look at the sample rows of the schema again. If the value stays unknown, ask the user and END YOUR TURN, or list it in \`${OPEN_POINTS}\` as your guess. Then submit the whole plan again.`;
    return undefined;
  },

  approvedText(session) {
    const refs = sqlByKey(session.cwd, followed(session));
    if (refs.length === 0) return "No similar SQL is followed: write from the schema and the skill's rules.";
    return ["Follow the style of this SQL:", ...refs.map((r) => `==== ${r.key}\n\`\`\`sql\n${r.sql}\n\`\`\``)].join("\n\n");
  },

  verifyProblem(session) {
    const missing = statementsOf(session.sql ?? "").filter((s) => !answerOf(session, s));
    if (missing.length === 0) return undefined;
    session.explainRefusals += 1;
    // An older fico-mcp has no such tool: say it once, then let the run finish and say so in the report.
    if (session.explainRefusals > 1) return undefined;
    return `Rejected: the database has not checked ${missing.length} statement(s). Call the ${MCP_SERVER} tool ${EXPLAIN_TOOL} with db_id "${session.inputs?.db_id}" and each of these unchanged, then submit verify again. If you have no such tool, submit verify again as it is.\n\n${missing.join("\n\n")}`;
  },

  passedText(session) {
    const notices = partialKeyNotices(session.sql ?? "", schemasOf(session));
    return notices.length ? `Tell the user, it may be intended:\n${notices.map((n) => `- ${n}`).join("\n")}` : undefined;
  },

  reportLines(session) {
    const notices = partialKeyNotices(session.sql ?? "", schemasOf(session));
    const answers = statementsOf(session.sql ?? "").map((s) => answerOf(session, s)?.state ?? "none");
    const count = (state: string): number => answers.filter((a) => a === state).length;
    const unchecked = count("none") + count("unavailable");
    return [
      "## 근거",
      ...(followed(session).length ? followed(session).map((k) => `- 참고 SQL: ${k}`) : ["- 참고 SQL: 없음 (테이블 스키마만으로 작성)"]),
      `- DB 확인(EXPLAIN): 통과 ${count("valid")}, 오류 ${count("invalid")}, 확인 못 함 ${unchecked}${unchecked ? " (fico-mcp 버전이나 DB 연결 확인 필요)" : ""}`,
      "",
      ...(notices.length ? ["## 확인할 점", ...notices.map((n) => `- ${n}`), ""] : []),
    ];
  },
});
export const { startSession, getSession, endSession, noteUserMessage, takeAbortRequest, renderStageGuide, gateTool, noteToolResult, completeStage } = workflow;

/** The search tool; inside this workflow it also records what a plan may name as references. */
export function search(sessionId: string, cwd: string, input: SearchInput): string {
  if (!input.query?.trim()) return "Rejected: `query` is missing. Say in Korean business words what the query should do.";
  if (!input.dbms) return "Rejected: `dbms` is missing. Read `fico://databases` and search with the dbms (oracle or postgresql) of the database you write for.";
  const { text, keys } = searchWiki(cwd, input);
  const session = getSession(sessionId);
  if (session) {
    session.found = new Set([...(session.found ?? []), ...keys]);
    const asked = searched.get(session) ?? { types: new Set<QueryType>() };
    if (input.query_type) asked.types.add(input.query_type as QueryType);
    searched.set(session, { ...asked, dbms: input.dbms as SqlPlanInputs["dbms"] });
  }
  return text;
}

export const COMMAND_DESCRIPTION = "SQL 위키의 기존 SQL 스타일과 테이블 스키마로 SQL 생성 (계획 → 생성 → 검증 → 리포트)";

export const STAGE_TOOL_DESCRIPTION =
  "Finish the current stage of the /f-sql-query-by-wiki workflow (plan, generate, verify, report) and get the next stage's guide. Only callable meaningfully while that workflow is active.";

export const COMMAND_TEMPLATE = `Generate SQL modelled on the project's own SQL by following the stages below. The plugin enforces them: tools outside the current stage are rejected, and every ${STAGE_TOOL} result tells you the next stage. Only SQL is produced: never write a file.

${renderStageGuide("plan")}

User request: $ARGUMENTS`;
