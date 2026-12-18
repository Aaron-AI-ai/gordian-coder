/**
 * /f-sql-wiki harness: MyBatis mapper XML → SQL knowledge documents.
 *
 * The plugin reads the XML and Java and writes every file; the model only writes one line per
 * statement. Rerunning continues where the documents left off.
 *
 *   plan (approval) → describe (main session or subagents) → report (closes the session)
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { SQL_WIKI_SKILL_NAME } from "../pb-online/names";
import { MAX_WAIT_CALLS, SessionStore, awaitingReply, noteReply, takeAbort, planStage } from "../plan-gate";
import { type Stage, WRITES } from "../pb-online/workflow";
import { localFileStamp } from "../time";
import { writeCards } from "./cards";
import { type Entry, markRemoved, planEntries, writeEntries, writeIndexes } from "./docs";
import { type Scan, projectIds, scanTarget } from "./scan";
import { type DocInput, type Run, UNIT_TOOL, endRun, pendingOf, refusedTask, saveDocs, startRun, statusAgain, workText } from "./units";

export { SQL_WIKI_SKILL_NAME as SKILL_NAME, MAX_WAIT_CALLS, UNIT_TOOL };

export const COMMAND_NAME = "f-sql-wiki";
export const STAGE_TOOL = "f_sql_wiki_stage";
export const REPORT_DIR = ".fico/report/f-sql-wiki";
export const DEFAULT_OUT_DIR = ".fico/kb/sqls";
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
    goal: "One line per statement. The plugin already wrote the SQL, tables and usages.",
    steps: [
      "Do what the last result says: describe the listed statements yourself, or start the subagents it names.",
      "For each key write `description`: one Korean sentence on what the query does, from the SQL, its comments and its callers.",
      `Call ${STAGE_TOOL} with stage "describe" and \`docs\` = [{key, description}]. Without \`docs\` it reports what is left.`,
    ],
    tools: ["read", "grep", "task"],
    mcp: [],
    blocked: [...WRITES.filter((tool) => tool !== "task"), "bash"],
    finish: "`docs` = the statements you described, or nothing after the subagents returned",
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
  /** The user confirmed that the folder of the same name in the wiki is this project. */
  same_project?: boolean;
}

export type SqlWikiDocInput = DocInput;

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
  run?: Run;
  seen: { left?: string };
  cards?: { cards: number; undecided: string[] };
}

export interface SqlWikiStageInput {
  stage: SqlWikiStageId;
  note?: string;
  inputs?: Partial<SqlWikiPlanInputs>;
  user_approved?: boolean;
  docs?: SqlWikiDocInput[];
  /** describe: do the units in this session, one by one (no task tool). */
  self?: boolean;
}

const sessions = new SessionStore<SqlWikiSession>(MAX_SESSIONS);

export function startSession(sessionId: string, _request: string, cwd: string): SqlWikiSession {
  return sessions.start(sessionId, { stage: "plan", cwd, awaitingCalls: 0, outDir: "", entries: [], removed: [], seen: {} });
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

export function gateTool(sessionId: string, tool: string, args: Record<string, unknown>): string | null {
  const session = sessions.get(sessionId);
  if (!session) return null;
  if (tool !== STAGE_TOOL && awaitingReply(session)) {
    session.awaitingCalls += 1;
    return `${COMMAND_NAME}: the plan is waiting for the user's reply. Do not call ${tool} or any other tool. END YOUR TURN now.`;
  }
  if (STAGES[session.stage].blocked.includes(tool)) return `${COMMAND_NAME}: ${tool} is not allowed in the ${session.stage} stage.\n\n${renderStageGuide(session.stage)}`;
  return refusedTask(tool, args);
}

export function configuredDir(cwd: string): string | undefined {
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
  const same = input.inputs?.same_project === true;
  const outDir = path.resolve(session.cwd, given || configuredDir(session.cwd) || DEFAULT_OUT_DIR);
  const bad = unwritable(outDir);
  if (bad) return `Rejected: the output folder cannot be used: ${bad}. Ask the user for another one and END YOUR TURN.`;

  let scan: Scan;
  let planned: ReturnType<typeof planEntries>;
  // Outside git a folder of the same name may be another project: nothing is marked until the user says so.
  let unsure = false;
  try {
    scan = scanTarget(target, session.cwd, outDir);
    // The project's own wiki folder can only hold this project; a shared one may not.
    unsure = !same && !scan.projectId && fs.existsSync(path.join(outDir, scan.project)) && (path.relative(scan.root, outDir).startsWith("..") || projectIds(outDir, scan.project).size > 0);
    planned = planEntries(scan, outDir, { keepMissing: unsure });
  } catch (error) {
    return `Rejected: ${error instanceof Error ? error.message : String(error)}`;
  }
  if (planned.entries.length === 0) {
    return `Rejected: no mapper statement found under ${path.resolve(session.cwd, target)}${scan.broken.length ? ` (unreadable: ${scan.broken.join("; ")})` : ""}. Ask the user for the target and END YOUR TURN.`;
  }

  Object.assign(session, { inputs: { target, out_dir: given, same_project: same }, scan, outDir, entries: planned.entries, removed: planned.removed });
  session.plan = input.note;
  session.planAt = Date.now();
  session.userRepliedAt = undefined;
  session.awaitingCalls = 0;

  const mine = planned.entries.filter((e) => e.status !== "documented");
  const todo = mine.filter((e) => !e.described).length;
  return [
    "Plan recorded. Show the user these counts and END YOUR TURN; do not continue until they reply.",
    `- 대상: ${path.resolve(session.cwd, target)}`,
    `- 출력: ${outDir} (프로젝트 폴더 \`${scan.project}\`)`,
    `- XML ${scan.sources.length}개, statement ${planned.entries.length}개`,
    `- 신규 ${count(planned.entries, "new")}개, 변경 ${count(planned.entries, "changed")}개, 그대로 ${count(planned.entries, "same")}개, 손 작성 문서 있음 ${count(planned.entries, "documented")}개, 삭제 표시 ${planned.removed.length}개`,
    `- 전체 ${mine.length}, 설명 완료 ${mine.length - todo}, 남음 ${todo}`,
    ...(planned.entries.some((e) => e.reenrich) ? [`- SQL이 바뀌어 강화 내용이 지워지는 문서 ${planned.entries.filter((e) => e.reenrich).length}개: 필요하면 /f-sql-wiki-enrich로 다시 강화한다.`] : []),
    ...(unsure ? [`- git 저장소가 아니라서, 위키의 \`${scan.project}\` 폴더가 이 프로젝트인지 알 수 없다. 사라진 SQL을 삭제 표시하려면 사용자에게 확인하고 inputs.same_project=true로 다시 제출한다.`] : []),
    ...(scan.broken.length ? [`- 읽지 못한 XML: ${scan.broken.join("; ")}`] : []),
  ].join("\n");
}

/** Stays in describe while something is left, else moves to the report. */
function step(session: SqlWikiSession, lead: string, self = false): string {
  const left = pendingOf(session.run!);
  session.stage = left.length > 0 ? "describe" : "report";
  if (left.length > 0) return `${lead}\n\n${renderStageGuide(session.stage)}\n\n${workText(session.run!, STAGE_TOOL, self)}`;
  writeIndexes(session.outDir);
  session.cards = writeCards(session.outDir);
  return `${lead}\n\n${renderStageGuide(session.stage)}\n\n카드 ${session.cards.cards}개를 만들었다. 표준 미정 ${session.cards.undecided.length}개는 루트 index.md에 모아 두었다.`;
}

function approve(session: SqlWikiSession): string {
  writeEntries(session.scan!, session.entries, session.outDir);
  markRemoved(session.removed, session.outDir);
  writeIndexes(session.outDir);
  session.cards = writeCards(session.outDir);
  session.run = {
    wiki: session.outDir,
    mode: "describe",
    keys: session.entries.filter((e) => e.status !== "documented").map((e) => e.key),
    progress: path.join(session.cwd, REPORT_DIR, "progress.md"),
  };
  startRun(session.run);
  return step(session, `Plan approved. Documents written to ${session.outDir}.`);
}

function completeDescribe(session: SqlWikiSession, input: SqlWikiStageInput): string {
  if (!input.docs?.length) return statusAgain(session.seen, session.run!, input.self === true, STAGE_TOOL) ?? step(session, "Status.", input.self);
  const { saved, problems } = saveDocs(session.run!, input.docs);
  // `Rejected` only when nothing was taken, so partial progress does not count as a loop.
  if (!saved) return `Rejected: fix these and send them again.\n${problems.join("\n")}`;
  return step(session, [`Saved ${saved}.`, ...(problems.length ? ["Not saved:", ...problems] : [])].join("\n"), input.self);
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
    `- 설명: 전체 ${session.run!.keys.length}, 남음 ${pendingOf(session.run!).length}`,
    `- 카드: ${session.cards?.cards ?? 0}개 (표준 미정 ${session.cards?.undecided.length ?? 0}개). 표준은 카드의 \`## 표준\`에 사람이 적는다.`,
    `- 상세 설명이 필요하면: /f-sql-wiki-enrich <wiki 안의 폴더나 문서>`,
    "",
    ...keys("손 작성 문서가 있어 건너뜀", session.entries.filter((e) => e.status === "documented").map((e) => e.key)),
    ...keys("SQL이 바뀌어 강화가 지워짐 (다시 강화 필요)", session.entries.filter((e) => e.reenrich).map((e) => e.key)),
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
          (given.target?.trim() || ".") === session.inputs?.target &&
          (given.out_dir?.trim() || "") === session.inputs?.out_dir &&
          (given.same_project === true) === session.inputs?.same_project,
        submit: (call) => submitPlan(session, call),
        approve: () => approve(session),
      });
    case "describe":
      return completeDescribe(session, input);
    case "report": {
      if (!input.note) return "Rejected: report needs a `note` with the summary.";
      const file = writeReport(session, input.note);
      endRun(session.run!.wiki, "describe");
      sessions.delete(sessionId);
      return `Report written: ${file}\nWorkflow closed. Tell the user the output folder, the counts and the report path.`;
    }
  }
}

export const COMMAND_DESCRIPTION = "MyBatis XML → SQL 지식 문서 수집 (문서 생성 + 한 줄 설명) [대상] [출력 경로]";

export const STAGE_TOOL_DESCRIPTION =
  "Finish the current stage of the /f-sql-wiki workflow (plan, describe, report) and get the next stage's guide. Only callable meaningfully while that workflow is active.";

export const COMMAND_TEMPLATE = `Build the SQL knowledge documents from MyBatis mapper XML by following the stages below. The plugin enforces them and writes every file itself: never write a file. Write only one line per statement; detail is added later by /f-sql-wiki-enrich.

${renderStageGuide("plan")}

User request (target and output folder, both optional): $ARGUMENTS`;
