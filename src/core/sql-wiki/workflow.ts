/**
 * /f-sql-wiki harness: MyBatis mapper XML → SQL knowledge documents.
 *
 * The plugin reads the XML and Java and writes every file; the model only describes the
 * statements it is handed. Rerunning continues where the documents left off.
 *
 *   plan (approval) → describe (batches) → report (closes the session)
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { SQL_WIKI_SKILL_NAME } from "../pb-online/names";
import { MAX_WAIT_CALLS, SessionStore, awaitingReply, noteReply, takeAbort, planStage } from "../plan-gate";
import { type Stage, WRITES } from "../pb-online/workflow";
import { localFileStamp } from "../time";
import { type Description, type Entry, RESULT_SHAPES, applyDescription, existingCategories, markRemoved, planEntries, writeEntries } from "./docs";
import { type Scan, scanTarget } from "./scan";

export { SQL_WIKI_SKILL_NAME as SKILL_NAME, MAX_WAIT_CALLS };

export const COMMAND_NAME = "f-sql-wiki";
export const STAGE_TOOL = "f_sql_wiki_stage";
export const REPORT_DIR = ".fico/report/f-sql-wiki";
export const DEFAULT_OUT_DIR = ".fico/kb/sqls";
export const MAX_PER_RUN = 100;
const BATCH_SIZE = 10;
const BATCH_CHARS = 20_000;
// ponytail: in-memory like the other workflows, so a server restart drops the session.
const MAX_SESSIONS = 50;
const TAG = `[${COMMAND_NAME}]`;

export type SqlWikiStageId = "plan" | "describe" | "report";

export const STAGES: Record<SqlWikiStageId, Stage> = {
  plan: {
    goal: "Fix what to read and where to write, show the counts, and get the user's approval. Nothing is written here.",
    steps: [
      `Load the \`${SQL_WIKI_SKILL_NAME}\` skill with the skill tool. If it is missing, STOP and tell the user to run \`gdc fico-check\`.`,
      "Take the target (project, module, folder or one XML) and the output folder from the user request. Leave out whichever the request does not name; never invent a path.",
      `Call ${STAGE_TOOL} with stage "plan", a one-line \`note\` of the request and \`inputs\`. The result lists the counts and the output folder: show them to the user and END YOUR TURN.`,
      `After the user approves, call ${STAGE_TOOL} with stage "plan" and user_approved=true.`,
    ],
    tools: ["skill", "glob"],
    mcp: [],
    blocked: [...WRITES, "bash"],
    finish: "`note` + `inputs` = { target?, out_dir? }, then `user_approved` = true after the user's reply",
  },
  describe: {
    goal: "Describe each statement of the current batch. The plugin already wrote the SQL, tables and usages.",
    steps: [
      "For every key of the batch write the description fields of the skill, from the SQL, its comments and its usages. Open a usage file with read when the purpose is not clear.",
      "Reuse an existing category and pattern when one fits.",
      `Call ${STAGE_TOOL} with stage "describe" and one \`docs\` item per key. The result is the next batch. Call it without \`docs\` to see the current batch again.`,
    ],
    tools: ["read", "grep"],
    mcp: [],
    blocked: [...WRITES, "bash"],
    finish: "`docs` = every key of the batch",
  },
  report: {
    goal: "Record what was done and close the workflow.",
    steps: ["Summarise the outcome for the user: how many documents, and anything to check."],
    tools: [STAGE_TOOL],
    mcp: [],
    blocked: [...WRITES, "bash"],
    finish: "`note` = the summary; the plugin writes the report file and closes the workflow",
  },
};

export interface SqlWikiPlanInputs {
  target: string;
  out_dir: string;
}

export type SqlWikiDocInput = Description & { key: string };

export interface SqlWikiSession {
  stage: SqlWikiStageId;
  cwd: string;
  inputs?: SqlWikiPlanInputs;
  plan?: string;
  planAt?: number;
  userRepliedAt?: number;
  awaitingCalls: number;
  scan?: Scan;
  outDir: string;
  entries: Entry[];
  removed: string[];
  /** Keys still to describe in this run; the first ones are the current batch. */
  pending: string[];
  batch: string[];
  described: number;
  /** Statements left for the next run. */
  over: number;
}

export interface SqlWikiStageInput {
  stage: SqlWikiStageId;
  note?: string;
  inputs?: Partial<SqlWikiPlanInputs>;
  user_approved?: boolean;
  docs?: SqlWikiDocInput[];
}

const sessions = new SessionStore<SqlWikiSession>(MAX_SESSIONS);

export function startSession(sessionId: string, _request: string, cwd: string): SqlWikiSession {
  return sessions.start(sessionId, { stage: "plan", cwd, awaitingCalls: 0, outDir: "", entries: [], removed: [], pending: [], batch: [], described: 0, over: 0 });
}

export const getSession = (sessionId: string): SqlWikiSession | undefined => sessions.get(sessionId);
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

export function renderStageGuide(stageId: SqlWikiStageId): string {
  const stage = STAGES[stageId];
  return [
    `${TAG} Current stage: ${stageId} (plan → describe → report)`,
    `Goal: ${stage.goal}`,
    `Skill: ${SQL_WIKI_SKILL_NAME}`,
    "Steps:",
    ...stage.steps.map((step, i) => `${i + 1}. ${step}`),
    `Recommended tools: ${stage.tools.join(", ")}`,
    `Blocked at this stage: ${stage.blocked.join(", ")}`,
    `To finish this stage call ${STAGE_TOOL} with stage "${stageId}": ${stage.finish}.`,
  ].join("\n");
}

export function gateTool(sessionId: string, tool: string, _args: Record<string, unknown>): string | null {
  const session = sessions.get(sessionId);
  if (!session) return null;
  if (tool !== STAGE_TOOL && awaitingReply(session)) {
    session.awaitingCalls += 1;
    return `${COMMAND_NAME}: the plan is waiting for the user's reply. Do not call ${tool} or any other tool. END YOUR TURN now.`;
  }
  if (STAGES[session.stage].blocked.includes(tool)) return `${COMMAND_NAME}: ${tool} is not allowed in the ${session.stage} stage.\n\n${renderStageGuide(session.stage)}`;
  return null;
}

function configuredDir(cwd: string): string | undefined {
  try {
    const dir = JSON.parse(fs.readFileSync(path.join(cwd, ".fico/config/fico_ai.json"), "utf-8"))?.sqlWiki?.dir;
    return typeof dir === "string" && dir.trim() ? dir.trim() : undefined;
  } catch {
    return undefined;
  }
}

/** Why `dir` cannot take the documents, or undefined. */
function unwritable(dir: string): string | undefined {
  let existing = dir;
  while (!fs.existsSync(existing)) existing = path.dirname(existing);
  if (!fs.statSync(existing).isDirectory()) return `${existing} is a file`;
  try {
    fs.accessSync(existing, fs.constants.W_OK);
  } catch {
    return `${existing} is not writable`;
  }
  return undefined;
}

const count = (entries: Entry[], status: Entry["status"]): number => entries.filter((e) => e.status === status).length;

function submitPlan(session: SqlWikiSession, input: SqlWikiStageInput): string {
  const target = input.inputs?.target?.trim() || ".";
  const given = input.inputs?.out_dir?.trim() || "";
  const outDir = path.resolve(session.cwd, given || configuredDir(session.cwd) || DEFAULT_OUT_DIR);
  const bad = unwritable(outDir);
  if (bad) return `Rejected: the output folder cannot be used: ${bad}. Ask the user for another one and END YOUR TURN.`;

  let scan: Scan;
  let planned: ReturnType<typeof planEntries>;
  try {
    scan = scanTarget(target, session.cwd);
    planned = planEntries(scan, outDir);
  } catch (error) {
    return `Rejected: ${error instanceof Error ? error.message : String(error)}`;
  }
  if (planned.entries.length === 0) {
    return `Rejected: no mapper statement found under ${path.resolve(session.cwd, target)}${scan.broken.length ? ` (unreadable: ${scan.broken.join("; ")})` : ""}. Ask the user for the target and END YOUR TURN.`;
  }

  Object.assign(session, { inputs: { target, out_dir: given }, scan, outDir, entries: planned.entries, removed: planned.removed });
  session.plan = input.note;
  session.planAt = Date.now();
  session.userRepliedAt = undefined;
  session.awaitingCalls = 0;

  const todo = count(planned.entries, "new") + count(planned.entries, "changed");
  return [
    "Plan recorded. Show the user these counts and END YOUR TURN; do not continue until they reply.",
    `- 대상: ${path.resolve(session.cwd, target)}`,
    `- 출력: ${outDir}`,
    `- XML ${scan.sources.length}개, statement ${planned.entries.length}개`,
    `- 신규 ${count(planned.entries, "new")}개, 변경·미설명 ${count(planned.entries, "changed")}개, 그대로 ${count(planned.entries, "same")}개, 손 작성 문서 있음 ${count(planned.entries, "documented")}개, 삭제 표시 ${planned.removed.length}개`,
    `- 설명할 것 ${todo}개${todo > MAX_PER_RUN ? `, 이번에 ${MAX_PER_RUN}개 (나머지는 다시 실행)` : ""}`,
    ...(scan.broken.length ? [`- 읽지 못한 XML: ${scan.broken.join("; ")}`] : []),
  ].join("\n");
}

/** The next keys, by count and by SQL size. */
function nextBatch(session: SqlWikiSession): string[] {
  const batch: string[] = [];
  let chars = 0;
  for (const key of session.pending) {
    const statement = session.entries.find((e) => e.key === key)!.statement;
    chars += statement.sql.length + statement.fragments.reduce((n, f) => n + f.sql.length, 0);
    if (batch.length > 0 && (batch.length >= BATCH_SIZE || chars > BATCH_CHARS)) break;
    batch.push(key);
  }
  return batch;
}

function renderBatch(session: SqlWikiSession): string {
  const categories = existingCategories(session.outDir).map((c) => `${c.domain}/${c.category} (${c.category_name})`);
  const patterns = path.join(session.outDir, "_patterns");
  const names = fs.existsSync(patterns) ? fs.readdirSync(patterns).map((f) => f.replace(/\.md$/, "")) : [];
  const items = session.batch.map((key) => {
    const e = session.entries.find((entry) => entry.key === key)!;
    const usages = e.usages.map((u) => `${path.basename(u.file, ".java")}.${u.method} (${path.relative(session.scan!.root, u.file)}:${u.line})`);
    return [
      `### ${key}`,
      `kind: ${e.statement.kind}; parameter: ${e.statement.parameterType ?? "-"}; result: ${e.statement.resultType ?? "-"}`,
      `usages: ${usages.join(", ") || "none"}`,
      "```",
      e.statement.sql,
      ...e.statement.fragments.map((f) => `-- include ${f.id}\n${f.sql}`),
      "```",
    ].join("\n");
  });
  return [
    `Batch of ${session.batch.length} (${session.described} described, ${session.pending.length} to go).`,
    `Existing categories: ${categories.join(", ") || "none yet"}`,
    `Existing patterns: ${names.join(", ") || "none yet"}`,
    "",
    ...items,
  ].join("\n");
}

/** Moves to the next batch, or to the report when nothing is left. */
function step(session: SqlWikiSession, lead: string): string {
  session.batch = nextBatch(session);
  session.stage = session.batch.length > 0 ? "describe" : "report";
  const guide = renderStageGuide(session.stage);
  return session.batch.length > 0 ? `${lead}\n\n${guide}\n\n${renderBatch(session)}` : `${lead}\n\n${guide}`;
}

function approve(session: SqlWikiSession): string {
  writeEntries(session.scan!, session.entries, session.outDir);
  markRemoved(session.removed, session.outDir);
  const todo = session.entries.filter((e) => e.status === "new" || e.status === "changed").map((e) => e.key);
  session.pending = todo.slice(0, MAX_PER_RUN);
  session.over = todo.length - session.pending.length;
  return step(session, `Plan approved. Documents written to ${session.outDir}.`);
}

const REQUIRED = ["description", "domain", "category", "category_name", "purpose", "search_when"] as const;

function completeDescribe(session: SqlWikiSession, input: SqlWikiStageInput): string {
  if (!input.docs?.length) return renderBatch(session);
  const problems: string[] = [];
  const given = new Map(input.docs.map((d) => [d.key, d]));
  for (const key of given.keys()) if (!session.batch.includes(key)) problems.push(`- ${key}: not in this batch`);
  for (const key of session.batch) {
    const d = given.get(key);
    if (!d) {
      problems.push(`- ${key}: missing`);
      continue;
    }
    const empty: string[] = REQUIRED.filter((f) => typeof d[f] !== "string" || !d[f].trim());
    if (!RESULT_SHAPES.includes(d.result_shape)) empty.push(`result_shape (${RESULT_SHAPES.join("|")})`);
    if (empty.length) problems.push(`- ${key}: ${empty.join(", ")}`);
  }
  if (problems.length) return `Rejected: fix these and send the whole batch again.\n${problems.join("\n")}`;

  for (const key of session.batch) {
    const { key: _, ...description } = given.get(key)!;
    applyDescription(session.entries.find((e) => e.key === key)!, description, session.scan!, session.entries, session.outDir);
  }
  session.described += session.batch.length;
  session.pending = session.pending.slice(session.batch.length);
  return step(session, "Descriptions written.");
}

function writeReport(session: SqlWikiSession, summary: string): string {
  const dir = path.join(session.cwd, REPORT_DIR, `report-${localFileStamp()}`);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, "report.md");
  const keys = (title: string, list: string[]): string[] => (list.length ? [`## ${title}`, ...list.map((k) => `- ${k}`), ""] : []);
  const body = [
    `# ${COMMAND_NAME} 리포트`,
    "",
    `- 출력: ${session.outDir}`,
    `- XML: ${session.scan!.sources.length}개, statement: ${session.entries.length}개`,
    `- 설명 작성: ${session.described}개`,
    `- 남은 설명: ${session.over}개${session.over ? " (다시 실행하면 이어서 작성)" : ""}`,
    "",
    ...keys("손 작성 문서가 있어 건너뜀", session.entries.filter((e) => e.status === "documented").map((e) => e.key)),
    ...keys("삭제 표시", session.removed),
    ...keys("읽지 못한 XML", session.scan!.broken),
    ...keys("사용처 없음", session.entries.filter((e) => e.usages.length === 0).map((e) => e.key)),
    "## 요약",
    summary,
    "",
  ].join("\n");
  fs.writeFileSync(file, body, "utf-8");
  return file;
}

export function completeStage(sessionId: string, input: SqlWikiStageInput): string {
  const session = sessions.get(sessionId);
  if (!session) return `No /${COMMAND_NAME} workflow is active in this session.`;
  if (input.stage !== session.stage) return `Rejected: the current stage is ${session.stage}, not ${input.stage}.\n\n${renderStageGuide(session.stage)}`;

  switch (session.stage) {
    case "plan":
      return planStage(session, input, {
        sameInputs: (given) =>
          (given.target?.trim() || ".") === session.inputs?.target && (given.out_dir?.trim() || "") === session.inputs?.out_dir,
        submit: (call) => submitPlan(session, call),
        approve: () => approve(session),
      });
    case "describe":
      return completeDescribe(session, input);
    case "report": {
      if (!input.note) return "Rejected: report needs a `note` with the summary.";
      const file = writeReport(session, input.note);
      sessions.delete(sessionId);
      return `Report written: ${file}\nWorkflow closed. Tell the user the output folder, the counts and the report path.`;
    }
  }
}

export const COMMAND_DESCRIPTION = "MyBatis XML → SQL 지식 문서 생성 (계획 → 설명 → 리포트) [대상] [출력 경로]";

export const STAGE_TOOL_DESCRIPTION =
  "Finish the current stage of the /f-sql-wiki workflow (plan, describe, report) and get the next stage's guide. Only callable meaningfully while that workflow is active.";

export const COMMAND_TEMPLATE = `Build the SQL knowledge documents from MyBatis mapper XML by following the stages below. The plugin enforces them and writes every file itself: never write a file.

${renderStageGuide("plan")}

User request (target and output folder, both optional): $ARGUMENTS`;
