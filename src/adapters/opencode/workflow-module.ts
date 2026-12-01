/**
 * The hooks every stage-gated slash-command workflow (pb-online, f-unit-test*, f-unittest-analysis)
 * wires the same way. Every hook is a no-op unless the session started that workflow.
 */

import type { PluginInput, Hooks } from "@opencode-ai/plugin";
import type { CommandBeforeHook, OpenCodeModule, ToolGate, ToolResultHook } from "./modules";

/** Auto-resumes after the model ends its turn mid-stage, per user message or stage. */
export const MAX_IDLE_RESUMES = 3;

export interface StageWorkflow<S extends { stage: string }> {
  COMMAND_NAME: string;
  COMMAND_DESCRIPTION: string;
  COMMAND_TEMPLATE: string;
  startSession(sessionId: string, request: string, cwd: string): unknown;
  getSession(sessionId: string): S | undefined;
  endSession(sessionId: string): void;
  gateTool(sessionId: string, tool: string, args: Record<string, unknown>): string | null;
  noteUserMessage(sessionId: string, createdAt: number): void;
  renderStageGuide(stage: NoInfer<S>["stage"], session: NoInfer<S>): string;
  takeAbortRequest?(sessionId: string): boolean;
  /** A stage where the work is done and the model only tells the user the result: never auto-resumed. */
  FINAL_STAGE?: string;
}

/** Why the idle watchdog may or may not re-drive a session (adapter-local, never persisted). */
interface IdleState {
  resumes: number;
  stage?: string;
  /** A tool was called since the last auto-resume. */
  progressed: boolean;
  /** The last tool result told the model to END YOUR TURN (ask the user, environment failure, …). */
  waiting: boolean;
  /** ESC / plugin abort: stays off until the user writes again. */
  aborted: boolean;
  /** Another slash command ran in this session: off until this workflow's command restarts. */
  off: boolean;
  lastUserMessageId?: string;
  resumeMessageId?: string;
  /** The next new user message is our own resume prompt. */
  injecting: boolean;
}

const isAbortError = (error: unknown): boolean => (error as { name?: string } | undefined)?.name === "MessageAbortedError";

type WorkflowHooks = Required<Pick<OpenCodeModule, "config" | "commandBefore" | "toolBefore" | "toolAfter" | "systemTransform" | "event">>;

export function workflowHooks<S extends { stage: string }>(
  input: PluginInput,
  wf: StageWorkflow<S>,
  opts: { keepOnOtherCommand?: boolean } = {},
): WorkflowHooks & { stopIfLooping: (sessionID: string) => void } {
  // `??=` keeps a project/global md command of the same name authoritative.
  const config: NonNullable<Hooks["config"]> = async (cfg) => {
    (cfg.command ??= {})[wf.COMMAND_NAME] ??= { description: wf.COMMAND_DESCRIPTION, template: wf.COMMAND_TEMPLATE };
  };

  const idle = new Map<string, IdleState>();
  const idleState = (sessionID: string): IdleState => {
    let st = idle.get(sessionID);
    if (!st) {
      // ponytail: one small entry per session that ever touched this workflow; bounded by real session count.
      st = { resumes: 0, progressed: false, waiting: false, aborted: false, off: false, injecting: false };
      idle.set(sessionID, st);
    }
    return st;
  };

  const commandBefore: CommandBeforeHook = async ({ command, sessionID, arguments: raw }) => {
    if (command === wf.COMMAND_NAME) {
      wf.startSession(sessionID, raw, input.directory);
      idle.delete(sessionID);
      return;
    }
    if (!wf.getSession(sessionID)) return;
    // Another slash command in the same session leaves this workflow; otherwise its gate would keep refusing.
    if (!opts.keepOnOtherCommand) wf.endSession(sessionID);
    // Kept or not, its idle turns belong to the other command now.
    idleState(sessionID).off = true;
  };

  // A model that ignores "END YOUR TURN" loops until its step limit; abort the turn instead.
  const stopIfLooping = (sessionID: string): void => {
    if (!wf.takeAbortRequest?.(sessionID)) return;
    idleState(sessionID).aborted = true;
    void input.client?.session.abort({ path: { id: sessionID } }).catch((err: unknown) => {
      console.error(`[gordian-coder] ${wf.COMMAND_NAME} abort(${sessionID}) failed: ${err instanceof Error ? err.message : String(err)}`);
    });
  };

  const toolBefore: ToolGate = (toolName, sessionID, args) => {
    if (wf.getSession(sessionID)) Object.assign(idleState(sessionID), { progressed: true, waiting: false });
    const rejection = wf.gateTool(sessionID, toolName, args);
    if (!rejection) return;
    stopIfLooping(sessionID);
    throw new Error(rejection);
  };

  const systemTransform: NonNullable<Hooks["experimental.chat.system.transform"]> = async (hookInput, output) => {
    const session = wf.getSession(hookInput.sessionID);
    if (session) output.system.push(wf.renderStageGuide(session.stage, session));
  };

  const toolAfter: ToolResultHook = (_tool, sessionID, _metadata, output) => {
    if (wf.getSession(sessionID) && /END YOUR TURN/.test(output ?? "")) idleState(sessionID).waiting = true;
  };

  const onUserMessage = (sessionID: string, messageId: string, createdAt: number): void => {
    const st = idle.get(sessionID);
    if (st && messageId !== st.lastUserMessageId) {
      st.lastUserMessageId = messageId;
      if (st.injecting) Object.assign(st, { injecting: false, resumeMessageId: messageId });
      else Object.assign(st, { resumes: 0, progressed: false, waiting: false, aborted: false });
    }
    // Our own resume prompt is neither a user reply (plan approval) nor a reset.
    if (st && messageId === st.resumeMessageId) return;
    wf.noteUserMessage(sessionID, createdAt);
  };

  /** The session's last turn was cancelled (ESC). Unreadable → treated as cancelled: never resume blind. */
  const lastTurnAborted = async (sessionID: string): Promise<boolean> => {
    try {
      const res = await input.client.session.messages({ path: { id: sessionID } });
      const last = (res.data ?? []).filter((m) => m.info.role === "assistant").at(-1);
      return isAbortError((last?.info as { error?: unknown } | undefined)?.error);
    } catch {
      return true;
    }
  };

  /**
   * The model ended its turn. Re-drive it with the current stage guide unless a person has to act:
   * the plan waits for approval (or is being discussed), a tool result said END YOUR TURN, the user
   * or the plugin aborted, the workflow is finished, the last resume brought no tool call, or the cap is hit.
   */
  const onIdle = async (sessionID: string): Promise<void> => {
    const session = wf.getSession(sessionID);
    if (!session) return;
    const st = idleState(sessionID);
    if (st.off || st.aborted || st.waiting) return;
    if (session.stage === "plan" && (session as { planAt?: number }).planAt !== undefined) return;
    if (wf.FINAL_STAGE !== undefined && session.stage === wf.FINAL_STAGE) return;
    if (st.stage !== session.stage) Object.assign(st, { stage: session.stage, resumes: 0 });
    else if (st.resumes > 0 && !st.progressed) return;
    if (st.resumes >= MAX_IDLE_RESUMES) return;
    if (await lastTurnAborted(sessionID)) {
      st.aborted = true;
      return;
    }
    st.resumes++;
    st.progressed = false;
    st.injecting = true;
    const text =
      `[gordian-coder] Auto-resume ${st.resumes}/${MAX_IDLE_RESUMES}: your turn ended but the /${wf.COMMAND_NAME} workflow is still at stage "${session.stage}". ` +
      `Continue from where you stopped with the next tool call. Only if you asked the user a question and need the answer, call no tool and END YOUR TURN.\n\n` +
      wf.renderStageGuide(session.stage, session);
    try {
      await input.client.session.promptAsync({ path: { id: sessionID }, body: { parts: [{ type: "text", text }] } });
    } catch (err) {
      st.injecting = false;
      console.error(`[gordian-coder] ${wf.COMMAND_NAME} auto-resume(${sessionID}) failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const event: NonNullable<Hooks["event"]> = async ({ event }) => {
    switch (event.type) {
      case "message.updated": {
        const info = event.properties.info;
        if (info.role === "user") onUserMessage(info.sessionID, info.id, info.time.created);
        else if (isAbortError(info.error) && wf.getSession(info.sessionID)) idleState(info.sessionID).aborted = true;
        return;
      }
      case "session.error":
        if (event.properties.sessionID && isAbortError(event.properties.error) && wf.getSession(event.properties.sessionID))
          idleState(event.properties.sessionID).aborted = true;
        return;
      case "session.idle":
        return onIdle(event.properties.sessionID);
    }
  };

  return { config, commandBefore, toolBefore, toolAfter, systemTransform, event, stopIfLooping };
}
