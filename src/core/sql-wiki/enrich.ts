/**
 * /f-sql-wiki-enrich: fills in the detail of SQL documents already in a wiki. It reads only the
 * wiki, so it works on a shared one without the projects' code.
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
import { docState, existingCategories, sqlDocs, writeIndexes } from "./docs";
import { type DocInput, type Run, pendingOf, refusedTask, endRun, saveDocs, startRun, statusAgain, workText } from "./units";
import { DEFAULT_OUT_DIR, configuredDir } from "./workflow";

export { MAX_WAIT_CALLS };

export const COMMAND_NAME = "f-sql-wiki-enrich";
export const STAGE_TOOL = "f_sql_wiki_enrich_stage";
export const REPORT_DIR = ".fico/report/f-sql-wiki-enrich";
const MAX_SESSIONS = 50;
const TAG = `[${COMMAND_NAME}]`;

export type EnrichStageId = "plan" | "describe" | "report";

export const STAGES: Record<EnrichStageId, Stage> = {
  plan: {
    goal: "Fix which SQL documents of the wiki get detail, show the count, and get the user's approval. Nothing is written here.",
    steps: [
      `Load the \`${SQL_WIKI_SKILL_NAME}\` skill with the skill tool. If it is missing, STOP and tell the user to run \`gdc fico-check\`.`,
      "Take the folder or document (and the wiki, only when named) from the user request; never invent a path.",
      `Call ${STAGE_TOOL} with stage "plan", a one-line \`note\` and \`inputs\`. Show the count to the user and END YOUR TURN.`,
      `After the user approves, call ${STAGE_TOOL} with stage "plan" and user_approved=true.`,
    ],
    tools: ["skill", "glob"],
    mcp: [],
    blocked: [...WRITES, "bash"],
    finish: "`note` + `inputs` = { path?, wiki? }, then `user_approved` = true after the user's reply",
  },
  describe: {
    goal: "Write the detail of each statement from its document.",
    steps: [
      "Do what the last result says: write the listed statements yourself, or start the subagents it names.",
      "For each key write the detail fields of the skill, from the SQL, its comments and its callers.",
      `Call ${STAGE_TOOL} with stage "describe" and \`docs\`. Without \`docs\` it reports what is left.`,
    ],
    tools: ["read", "grep", "task"],
    mcp: [],
    blocked: [...WRITES.filter((tool) => tool !== "task"), "bash"],
    finish: "`docs` = the statements you wrote, or nothing after the subagents returned",
  },
  report: {
    goal: "Record what was done and close the workflow.",
    steps: ["Summarise the outcome for the user."],
    tools: [STAGE_TOOL],
    mcp: [],
    blocked: [...WRITES, "bash"],
    finish: "`note` = the summary; the plugin writes the report file and closes the workflow",
  },
};

export interface EnrichSession {
  stage: EnrichStageId;
  cwd: string;
  inputs?: { path: string; wiki: string };
  plan?: string;
  planAt?: number;
  userRepliedAt?: number;
  awaitingCalls: number;
  run?: Run;
  seen: { left?: string };
}

export interface EnrichStageInput {
  stage: EnrichStageId;
  note?: string;
  inputs?: { path?: string; wiki?: string };
  user_approved?: boolean;
  docs?: DocInput[];
  self?: boolean;
}

const sessions = new SessionStore<EnrichSession>(MAX_SESSIONS);

export function startSession(sessionId: string, _request: string, cwd: string): EnrichSession {
  return sessions.start(sessionId, { stage: "plan", cwd, awaitingCalls: 0, seen: {} });
}
export const getSession = (sessionId: string): EnrichSession | undefined => sessions.get(sessionId);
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

export function renderStageGuide(stageId: EnrichStageId): string {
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

function submitPlan(session: EnrichSession, input: EnrichStageInput): string {
  const given = input.inputs?.path?.trim() || "";
  const named = input.inputs?.wiki?.trim() || "";
  const wiki = path.resolve(session.cwd, named || configuredDir(session.cwd) || DEFAULT_OUT_DIR);
  if (!fs.existsSync(path.join(wiki, "index.md"))) return `Rejected: no wiki at ${wiki} (no index.md). Run /f-sql-wiki first or ask for the wiki folder, and END YOUR TURN.`;
  // The path may be written from the project or from inside the wiki.
  const under = !given ? wiki : [path.resolve(session.cwd, given), path.resolve(wiki, given)].find((p) => fs.existsSync(p) && !path.relative(wiki, p).startsWith(".."));
  if (!under) return `Rejected: ${given} is not a folder or document inside ${wiki}. Ask the user for one and END YOUR TURN.`;

  const found = sqlDocs(wiki, under).filter((key) => !docState(wiki, key)!.deprecated);
  const keys = found.filter((key) => !docState(wiki, key)!.enriched);
  if (keys.length === 0) return `Rejected: nothing to enrich under ${under} (${found.length} SQL documents, all enriched). Tell the user and END YOUR TURN.`;

  session.inputs = { path: given, wiki: named };
  session.run = { wiki, mode: "enrich", keys, progress: path.join(session.cwd, REPORT_DIR, "progress.md") };
  session.plan = input.note;
  session.planAt = Date.now();
  session.userRepliedAt = undefined;
  session.awaitingCalls = 0;
  return [
    "Plan recorded. Show the user these counts and END YOUR TURN; do not continue until they reply.",
    `- wiki: ${wiki}`,
    `- 대상: ${under}`,
    `- SQL 문서 ${found.length}개 중 상세 설명할 것 ${keys.length}개`,
  ].join("\n");
}

function step(session: EnrichSession, lead: string, self = false): string {
  const left = pendingOf(session.run!);
  session.stage = left.length > 0 ? "describe" : "report";
  if (left.length === 0) {
    writeIndexes(session.run!.wiki);
    writeCards(session.run!.wiki);
    return `${lead}\n\n${renderStageGuide(session.stage)}`;
  }
  const categories = existingCategories(session.run!.wiki).map((c) => `${c.domain}/${c.category} (${c.category_name})`);
  return `${lead}\n\n${renderStageGuide(session.stage)}\n\nExisting categories: ${categories.join(", ") || "none yet"}\n${workText(session.run!, STAGE_TOOL, self)}`;
}

function approve(session: EnrichSession): string {
  startRun(session.run!);
  return step(session, "Plan approved.");
}

export function completeStage(sessionId: string, input: EnrichStageInput): string {
  const session = sessions.get(sessionId);
  if (!session) return `No /${COMMAND_NAME} workflow is active in this session.`;
  if (input.stage !== session.stage) return `Rejected: the current stage is ${session.stage}, not ${input.stage}.\n\n${renderStageGuide(session.stage)}`;

  switch (session.stage) {
    case "plan":
      return planStage(session, input, {
        sameInputs: (given) => (given.path?.trim() || "") === session.inputs?.path && (given.wiki?.trim() || "") === session.inputs?.wiki,
        submit: (call) => submitPlan(session, call),
        approve: () => approve(session),
      });
    case "describe": {
      if (!input.docs?.length) return statusAgain(session.seen, session.run!, input.self === true, STAGE_TOOL) ?? step(session, "Status.", input.self);
      const { saved, problems } = saveDocs(session.run!, input.docs);
      if (!saved) return `Rejected: fix these and send them again.\n${problems.join("\n")}`;
      return step(session, [`Saved ${saved}.`, ...(problems.length ? ["Not saved:", ...problems] : [])].join("\n"), input.self);
    }
    case "report": {
      if (!input.note) return "Rejected: report needs a `note` with the summary.";
      const dir = path.join(session.cwd, REPORT_DIR, `report-${localFileStamp()}`);
      fs.mkdirSync(dir, { recursive: true });
      const file = path.join(dir, "report.md");
      fs.writeFileSync(file, [`# ${COMMAND_NAME} 리포트`, "", `- wiki: ${session.run!.wiki}`, `- 대상 ${session.run!.keys.length}, 남음 ${pendingOf(session.run!).length}`, "", "## 요약", input.note, ""].join("\n"), "utf-8");
      endRun(session.run!.wiki, "enrich");
      sessions.delete(sessionId);
      return `Report written: ${file}\nWorkflow closed. Tell the user the counts and the report path.`;
    }
  }
}

export const COMMAND_DESCRIPTION = "SQL 위키 문서에 상세 설명 채우기 [wiki 안의 폴더나 문서]";

export const STAGE_TOOL_DESCRIPTION =
  "Finish the current stage of the /f-sql-wiki-enrich workflow (plan, describe, report) and get the next stage's guide. Only callable meaningfully while that workflow is active.";

export const COMMAND_TEMPLATE = `Add detailed descriptions to SQL documents of an existing wiki by following the stages below. The plugin enforces them and writes every file itself: never write a file.

${renderStageGuide("plan")}

User request (folder or document inside the wiki, optional): $ARGUMENTS`;
