/**
 * /f-pb-fico-utils-guide harness: a one-stage Q&A about the FICO framework Utils.
 *
 * The guides live in the `f-pb-fico-utils-guide` skill (`references/<class>-guide.en.md`);
 * this file owns the flow. The model only reads, and every function it cites must appear in
 * what it actually read of that class's guide in this session, so it cannot answer from a
 * guessed name. The plugin writes the report and closes the session.
 *
 *   answer (closes the session)
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { localFileStamp } from "../time";
import { UTILS_GUIDE_SKILL_NAME } from "../pb-online/names";
import { SessionStore } from "../plan-gate";
import { type Stage, WRITES } from "../pb-online/workflow";

export { UTILS_GUIDE_SKILL_NAME as SKILL_NAME };

export const COMMAND_NAME = "f-pb-fico-utils-guide";
export const STAGE_TOOL = "f_pb_fico_utils_guide_stage";
export const REPORT_DIR = ".fico/report/f-pb-fico-utils-guide";
// ponytail: in-memory like the other workflows, so a server restart drops the session.
const MAX_SESSIONS = 50;
const TAG = `[${COMMAND_NAME}]`;
const GUIDE_FILE = /[\w-]+-guide\.en\.md/g;

export type UtilsGuideStageId = "answer";

export const STAGES: Record<UtilsGuideStageId, Stage> = {
  answer: {
    goal: "Answer which FICO framework Util function to use, from the skill's guide documents. Nothing is written here.",
    steps: [
      `Load the \`${UTILS_GUIDE_SKILL_NAME}\` skill with the skill tool. If it is missing, STOP and tell the user to run \`gdc fico-check\`; never answer from memory.`,
      "If the question is too vague to pick a category (date, string, number, mapping, message, encryption, …), ask the user and END YOUR TURN.",
      "Pick the candidate guides from the skill's Capability → Guide tables, then read each guide's Situational Function Selection Guide and the detail section of every function you will cite (read or grep `references/`). Before saying no Util exists, grep `references/` for two or three related keywords.",
      "Write the answer in your reply: the function, its exact signature, the import (FQCN), null/empty/boundary behaviour and a short call example. If no Util fits, say so and name the standard alternative.",
      `Call ${STAGE_TOOL} with stage "answer", the answer as \`note\` and every cited function as \`functions\` ([{class, method}]). The plugin refuses a function that is not in what you read of its guide (\`<class lower case>-guide.en.md\`).`,
    ],
    tools: ["skill", "read", "grep", "glob"],
    mcp: [],
    blocked: [...WRITES, "bash"],
    finish: "`note` = the answer, `functions` = [{class, method}] of every function the answer recommends (empty when no Util fits)",
  },
};

export interface CitedFunction {
  class: string;
  method: string;
}

export interface UtilsGuideSession {
  stage: UtilsGuideStageId;
  request: string;
  cwd: string;
  /** Guide file name → everything read or grepped from it in this session. */
  seen: Map<string, string>;
}

export interface UtilsGuideStageInput {
  stage: UtilsGuideStageId;
  note?: string;
  functions?: CitedFunction[];
}

const sessions = new SessionStore<UtilsGuideSession>(MAX_SESSIONS);

export function startSession(sessionId: string, request: string, cwd: string): UtilsGuideSession {
  return sessions.start(sessionId, { stage: "answer", request, cwd, seen: new Map() });
}

export const getSession = (sessionId: string): UtilsGuideSession | undefined => sessions.get(sessionId);
export function endSession(sessionId: string): void {
  sessions.delete(sessionId);
}

/** No plan to approve, so a user reply changes nothing here. */
export function noteUserMessage(_sessionId: string, _createdAt: number): void {}

export function renderStageGuide(stageId: UtilsGuideStageId): string {
  const stage = STAGES[stageId];
  return [
    `${TAG} Current stage: ${stageId}`,
    `Goal: ${stage.goal}`,
    `Skill: ${UTILS_GUIDE_SKILL_NAME}`,
    "Steps:",
    ...stage.steps.map((step, i) => `${i + 1}. ${step}`),
    `Recommended tools: ${stage.tools.join(", ")}`,
    `Blocked at this stage: ${stage.blocked.join(", ")}`,
    `To finish this stage call ${STAGE_TOOL} with stage "${stageId}": ${stage.finish}.`,
  ].join("\n");
}

export function gateTool(sessionId: string, tool: string, _args: Record<string, unknown>): string | null {
  const session = sessions.get(sessionId);
  if (!session || !STAGES[session.stage].blocked.includes(tool)) return null;
  return `${COMMAND_NAME}: ${tool} is not allowed in the ${session.stage} stage.\n\n${renderStageGuide(session.stage)}`;
}

/** Records what a read of a guide file, or a grep that hit guide files, showed the model. */
export function noteToolResult(
  sessionId: string,
  tool: string,
  _metadata: Record<string, unknown>,
  output: string,
  args: Record<string, unknown> = {},
): void {
  const session = sessions.get(sessionId);
  if (!session) return;
  let guides: string[] = [];
  if (tool === "read" && typeof args.filePath === "string") guides = path.basename(args.filePath).match(GUIDE_FILE) ?? [];
  // ponytail: a multi-file grep credits its whole output to every guide it names; split by file header if that proves too lenient.
  else if (tool === "grep") guides = [...new Set(output.match(GUIDE_FILE) ?? [])];
  for (const guide of guides) session.seen.set(guide, `${session.seen.get(guide) ?? ""}\n${output}`);
}

const guideOf = (className: string): string => `${className.toLowerCase()}-guide.en.md`;
const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function unverified(session: UtilsGuideSession, functions: CitedFunction[]): string[] {
  return functions.flatMap(({ class: cls, method }) => {
    const guide = guideOf(cls);
    const text = session.seen.get(guide);
    if (text === undefined) return [`- ${cls}.${method}: ${guide} was not read in this session (or there is no such guide)`];
    if (!new RegExp(`\\b${escape(method)}\\b`).test(text)) return [`- ${cls}.${method}: not found in what you read of ${guide}; read its detail section`];
    return [];
  });
}

function writeReport(session: UtilsGuideSession, answer: string, functions: CitedFunction[]): string {
  const dir = path.join(session.cwd, REPORT_DIR, `report-${localFileStamp()}`);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, "report.md");
  const cited = functions.length > 0 ? functions.map((f) => `- \`${f.class}.${f.method}\` (${guideOf(f.class)})`) : ["- 없음 (해당 FICO Util 없음)"];
  const body = [
    `# ${COMMAND_NAME} 리포트`,
    "",
    `- 질문: ${session.request}`,
    `- 참고한 가이드: ${[...session.seen.keys()].join(", ")}`,
    "",
    "## 추천 함수",
    ...cited,
    "",
    "## 답변",
    answer,
    "",
  ].join("\n");
  fs.writeFileSync(file, body, "utf-8");
  return file;
}

export function completeStage(sessionId: string, input: UtilsGuideStageInput): string {
  const session = sessions.get(sessionId);
  if (!session) return `No /${COMMAND_NAME} workflow is active in this session.`;
  if (input.stage !== session.stage) return `Rejected: the current stage is ${session.stage}, not ${input.stage}.\n\n${renderStageGuide(session.stage)}`;
  if (session.seen.size === 0)
    return `Rejected: no guide was read yet. Read the matching \`references/<class>-guide.en.md\` of the ${UTILS_GUIDE_SKILL_NAME} skill (or grep \`references/\`) before answering.`;
  if (!input.note?.trim()) return "Rejected: answer needs the answer as `note`.";
  const functions = (input.functions ?? []).filter((f) => f?.class?.trim() && f?.method?.trim());
  const problems = unverified(session, functions);
  if (problems.length > 0) return `Rejected: these functions are not confirmed by a guide you read:\n${problems.join("\n")}\nRead the guide section, fix the answer, and submit again.`;
  const file = writeReport(session, input.note, functions);
  sessions.delete(sessionId);
  return `Report written: ${file}\nWorkflow closed. Your answer is already in your reply; tell the user the report path.`;
}

export const COMMAND_DESCRIPTION = "FICO 프레임워크 Util 함수 안내 (가이드 문서 근거 확인 → 답변 → 리포트)";

export const STAGE_TOOL_DESCRIPTION =
  "Finish the /f-pb-fico-utils-guide workflow (stage answer): submit the answer and the cited FICO Util functions. Only callable meaningfully while that workflow is active.";

export const COMMAND_TEMPLATE = `Answer the question about the FICO framework Util functions by following the stage below. The plugin enforces it: file writes and bash are rejected, and the answer is accepted only when every cited function appears in a guide you read. Never write a file.

${renderStageGuide("answer")}

User question: $ARGUMENTS`;
