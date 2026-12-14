/**
 * /f-pb-utils-guide harness: a one-stage Q&A about the FICO framework Utils.
 *
 * The Util catalog lives in fico-mcp (`fico://utils/...`, backed by FICO WebAdmin); the
 * `f-pb-utils-guide` skill says how to use it, and this file owns the flow. The model only
 * reads, and every function it cites must be one fico-mcp returned in this session, so it
 * cannot answer from a guessed name. An accepted answer closes the session; nothing is saved.
 *
 *   answer (closes the session)
 */

import { MCP_SERVER, UTILS_GUIDE_SKILL_NAME } from "../pb-online/names";
import { SessionStore } from "../plan-gate";
import { type Stage, WRITES, isFailedResource, jsonBody, normalizeUri } from "../pb-online/workflow";

export { UTILS_GUIDE_SKILL_NAME as SKILL_NAME };

export const COMMAND_NAME = "f-pb-utils-guide";
export const STAGE_TOOL = "f_pb_utils_guide_stage";
// ponytail: in-memory like the other workflows, so a server restart drops the session.
const MAX_SESSIONS = 50;
const TAG = `[${COMMAND_NAME}]`;
const UTILS_URI = /^fico:\/\/utils(\/|$)/;

export type UtilsGuideStageId = "answer";

export const STAGES: Record<UtilsGuideStageId, Stage> = {
  answer: {
    goal: "Answer which FICO framework Util function to use, from the fico-mcp Util catalog. Nothing is written here.",
    steps: [
      `Load the \`${UTILS_GUIDE_SKILL_NAME}\` skill with the skill tool. If it is missing, STOP and tell the user to run \`gdc fico-check\`; never answer from memory.`,
      "If the question is too vague to pick a category (date, string, number, mapping, message, encryption, …), ask the user and END YOUR TURN.",
      `Find candidates (Util list): read \`fico://utils/{keyword}\` from ${MCP_SERVER} with read_mcp_resource for two or three English keywords of the intent (e.g. mask, comma, date), or \`fico://utils\` for the whole list.`,
      `Learn how to use a class: read \`fico://utils/class/{ClassName}\` (e.g. fico://utils/class/DateUtils) for every class you will cite, and take the signature, import and description from it. If a read fails, tell the user the error and END YOUR TURN.`,
      "Write the answer in your reply: the function, its signature as fico-mcp gives it, the import (importInfo), the behaviour the description states and a short call example. Never invent parameter types or behaviour the description does not state; say it is not documented. If no Util fits, say so and name the standard alternative.",
      `Call ${STAGE_TOOL} with stage "answer", the answer as \`note\` and every cited function as \`functions\` ([{class, method}]). The plugin refuses a function fico-mcp did not return in this session.`,
    ],
    tools: ["skill", "list_mcp_resources", "read_mcp_resource"],
    mcp: [`${MCP_SERVER}: fico://utils/{keyword} (Util list)`, `${MCP_SERVER}: fico://utils/class/{ClassName} (how to use a class)`, `${MCP_SERVER}: fico://utils (whole list)`],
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
  /** A Util lookup succeeded in this session, even an empty one. */
  looked: boolean;
  /** `class#method` (lower case simple class name) of every Util fico-mcp returned. */
  known: Set<string>;
}

export interface UtilsGuideStageInput {
  stage: UtilsGuideStageId;
  note?: string;
  functions?: CitedFunction[];
}

const sessions = new SessionStore<UtilsGuideSession>(MAX_SESSIONS);

export function startSession(sessionId: string, _request: string, _cwd: string): UtilsGuideSession {
  return sessions.start(sessionId, { stage: "answer", looked: false, known: new Set() });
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
    `MCP resources: ${stage.mcp.join("; ")}`,
    `Blocked at this stage: ${stage.blocked.join(", ")}`,
    `To finish this stage call ${STAGE_TOOL} with stage "${stageId}": ${stage.finish}.`,
  ].join("\n");
}

export function gateTool(sessionId: string, tool: string, _args: Record<string, unknown>): string | null {
  const session = sessions.get(sessionId);
  if (!session || !STAGES[session.stage].blocked.includes(tool)) return null;
  return `${COMMAND_NAME}: ${tool} is not allowed in the ${session.stage} stage.\n\n${renderStageGuide(session.stage)}`;
}

const simpleName = (className: string): string => className.trim().split(".").pop()!.toLowerCase();
const key = (className: string, method: string): string => `${simpleName(className)}#${method.trim()}`;

/** Records every Util a successful fico-mcp `fico://utils...` read returned. */
export function noteToolResult(
  sessionId: string,
  tool: string,
  metadata: Record<string, unknown>,
  output: string,
  _args: Record<string, unknown> = {},
): void {
  const session = sessions.get(sessionId);
  if (!session || tool !== "read_mcp_resource") return;
  if (metadata.server !== MCP_SERVER || typeof metadata.uri !== "string" || !UTILS_URI.test(normalizeUri(metadata.uri))) return;
  if (isFailedResource(output)) return;
  const data = jsonBody(output)?.data;
  if (!Array.isArray(data)) return;
  session.looked = true;
  for (const row of data as Array<Record<string, unknown>>) {
    if (typeof row?.className === "string" && typeof row.methodName === "string") session.known.add(key(row.className, row.methodName));
  }
}

export function completeStage(sessionId: string, input: UtilsGuideStageInput): string {
  const session = sessions.get(sessionId);
  if (!session) return `No /${COMMAND_NAME} workflow is active in this session.`;
  if (input.stage !== session.stage) return `Rejected: the current stage is ${session.stage}, not ${input.stage}.\n\n${renderStageGuide(session.stage)}`;
  if (!session.looked)
    return `Rejected: no Util was looked up yet. Read fico://utils/{keyword} or fico://utils/class/{ClassName} from ${MCP_SERVER} with read_mcp_resource before answering. If it fails, tell the user the error and END YOUR TURN.`;
  if (!input.note?.trim()) return "Rejected: answer needs the answer as `note`.";
  const unknown = (input.functions ?? [])
    .filter((f) => f?.class?.trim() && f?.method?.trim() && !session.known.has(key(f.class, f.method)))
    .map((f) => `- ${f.class}.${f.method}: read fico://utils/class/${f.class.trim().split(".").pop()}`);
  if (unknown.length > 0)
    return `Rejected: fico-mcp did not return these functions in this session:\n${unknown.join("\n")}\nLook them up, fix the answer (drop a function the catalog does not have), and submit again.`;
  sessions.delete(sessionId);
  return "Answer accepted. Workflow closed. Your answer is already in your reply; add nothing more.";
}

export const COMMAND_DESCRIPTION = "FICO 프레임워크 Util 함수 안내 (fico-mcp Util 목록·클래스별 사용법 조회 → 답변)";

export const STAGE_TOOL_DESCRIPTION =
  "Finish the /f-pb-utils-guide workflow (stage answer): submit the answer and the cited FICO Util functions. Only callable meaningfully while that workflow is active.";

export const COMMAND_TEMPLATE = `Answer the question about the FICO framework Util functions by following the stage below. The plugin enforces it: file writes and bash are rejected, and the answer is accepted only when every cited function was returned by fico-mcp in this session. Never write a file.

${renderStageGuide("answer")}

User question: $ARGUMENTS`;
