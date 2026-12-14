/**
 * The hooks every stage-gated slash-command workflow (pb-online, f-unit-test*, f-unittest-analysis)
 * wires the same way. Every hook is a no-op unless the session started that workflow.
 */

import type { PluginInput, Hooks } from "@opencode-ai/plugin";
import type { CommandBeforeHook, OpenCodeModule, ToolGate, ToolResultHook } from "./modules";
import { isAbortError, readLastTurn } from "./abort";

/** Auto-resumes after the model ends its turn mid-stage, per user message or stage. */
export const MAX_IDLE_RESUMES = 3;

/** The same tool call rejected this many times in a row aborts the turn (the model is not reading the rejection). */
export const MAX_REPEATED_REJECTIONS = 3;

/** The same tool rejected this many times in a row, whatever the args, also aborts (a model varying its call but not fixing it). */
export const MAX_REJECTION_STREAK = 5;

/** A turn the plugin stopped for looping is resumed this many times per user message, with the rejection it kept ignoring. */
export const MAX_LOOP_RECOVERIES = 1;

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
  /** Last rejected call (tool + args + result) and how many times in a row it came back. */
  rejectedKey?: string;
  rejectedRuns?: number;
  /** Rejections of the same tool in a row, whatever the args. */
  rejectedTool?: string;
  toolRuns?: number;
  /** The plugin stopped a looping turn on this rejection; the next idle resumes once with it. */
  recoverFrom?: string;
  recoveries: number;
}

type WorkflowHooks = Required<Pick<OpenCodeModule, "config" | "commandBefore" | "toolBefore" | "toolAfter" | "systemTransform" | "event">>;

export function workflowHooks<S extends { stage: string }>(
  input: PluginInput,
  wf: StageWorkflow<S>,
  /** keepOnOtherCommand keeps the session across other commands, except those listed in endOn. */
  opts: { keepOnOtherCommand?: boolean; endOn?: string[] } = {},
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
      st = { resumes: 0, progressed: false, waiting: false, aborted: false, off: false, injecting: false, recoveries: 0 };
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
    if (!opts.keepOnOtherCommand || opts.endOn?.includes(command)) wf.endSession(sessionID);
    // Kept or not, its idle turns belong to the other command now.
    idleState(sessionID).off = true;
  };

  // A model that ignores "END YOUR TURN" loops until its step limit; abort the turn instead.
  const abortTurn = (sessionID: string): void => {
    idleState(sessionID).aborted = true;
    void input.client?.session.abort({ path: { id: sessionID } }).catch((err: unknown) => {
      console.error(`[gordian-coder] ${wf.COMMAND_NAME} abort(${sessionID}) failed: ${err instanceof Error ? err.message : String(err)}`);
    });
  };

  const stopIfLooping = (sessionID: string): void => {
    if (wf.takeAbortRequest?.(sessionID)) abortTurn(sessionID);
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

  const toolAfter: ToolResultHook = (toolName, sessionID, _metadata, output, args) => {
    if (!wf.getSession(sessionID)) return;
    if (/END YOUR TURN/.test(output ?? "")) idleState(sessionID).waiting = true;
    // Any workflow state can loop on a rejection (e.g. a plan call without `note`), not only a waiting plan.
    if (!(output ?? "").startsWith("Rejected")) {
      const prev = idle.get(sessionID);
      if (prev) Object.assign(prev, { rejectedKey: undefined, rejectedRuns: 0, rejectedTool: undefined, toolRuns: 0 });
      return;
    }
    const st = idleState(sessionID);
    const key = `${toolName}\0${JSON.stringify(args ?? {})}\0${output}`;
    st.rejectedRuns = key === st.rejectedKey ? (st.rejectedRuns ?? 0) + 1 : 1;
    st.rejectedKey = key;
    st.toolRuns = toolName === st.rejectedTool ? (st.toolRuns ?? 0) + 1 : 1;
    st.rejectedTool = toolName;
    if (st.rejectedRuns < MAX_REPEATED_REJECTIONS && st.toolRuns < MAX_REJECTION_STREAK) return;
    Object.assign(st, { rejectedKey: undefined, rejectedRuns: 0, rejectedTool: undefined, toolRuns: 0 });
    // A plan waiting for the user is a person's turn: stop, never re-drive it.
    if (!/has not replied yet/.test(output ?? "")) st.recoverFrom = `${toolName}: ${output}`;
    abortTurn(sessionID);
  };

  const onUserMessage = (sessionID: string, messageId: string, createdAt: number): void => {
    const st = idle.get(sessionID);
    if (st && messageId !== st.lastUserMessageId) {
      st.lastUserMessageId = messageId;
      // Our own resume prompt: we chose to continue, so a late abort event of the stopped turn no longer counts.
      if (st.injecting) Object.assign(st, { injecting: false, resumeMessageId: messageId, aborted: false });
      else Object.assign(st, { resumes: 0, progressed: false, waiting: false, aborted: false, recoveries: 0, recoverFrom: undefined });
    }
    // Our own resume prompt is neither a user reply (plan approval) nor a reset.
    if (st?.resumeMessageId !== undefined && messageId === st.resumeMessageId) return;
    wf.noteUserMessage(sessionID, createdAt);
  };

  /** Sends our own prompt to re-drive the session; the user message it creates is not a reply. */
  const inject = async (sessionID: string, text: string): Promise<void> => {
    const st = idleState(sessionID);
    Object.assign(st, { progressed: false, waiting: false, injecting: true });
    try {
      await input.client.session.promptAsync({ path: { id: sessionID }, body: { parts: [{ type: "text", text }] } });
    } catch (err) {
      st.injecting = false;
      console.error(`[gordian-coder] ${wf.COMMAND_NAME} auto-resume(${sessionID}) failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  /**
   * The model ended its turn. Re-drive it with the current stage guide unless a person has to act:
   * the plan waits for approval (or is being discussed), a tool result said END YOUR TURN, the user
   * or the plugin aborted, the workflow is finished, the last resume brought no tool call, or the cap is hit.
   * A tool call the model printed as text never ran and is not a question to anyone: it is resumed past
   * the plan and END YOUR TURN waits (approval still needs a real user message), but not past an abort or the cap.
   */
  const onIdle = async (sessionID: string): Promise<void> => {
    const session = wf.getSession(sessionID);
    if (!session) return;
    const st = idleState(sessionID);
    if (st.off) return;
    if (st.recoverFrom !== undefined) {
      const rejection = st.recoverFrom;
      st.recoverFrom = undefined;
      if (st.recoveries < MAX_LOOP_RECOVERIES) {
        st.recoveries++;
        st.aborted = false;
        await inject(
          sessionID,
          `[gordian-coder] Loop stopped: the same call kept being rejected, so the plugin ended that turn. The last rejection was:\n${rejection}\n\n` +
            `Do not send that call again. Change exactly what the rejection names; plan inputs you already sent are kept, so send only the missing or wrong fields, each once. ` +
            `If the rejection needs something only the user can give, ask the user in plain text, call no tool and END YOUR TURN.\n\n` +
            wf.renderStageGuide(session.stage, session),
        );
        return;
      }
    }
    if (st.aborted) return;
    if (wf.FINAL_STAGE !== undefined && session.stage === wf.FINAL_STAGE) return;
    const personMustAct = st.waiting || (session.stage === "plan" && (session as { planAt?: number }).planAt !== undefined);
    if (st.stage !== session.stage) Object.assign(st, { stage: session.stage, resumes: 0 });
    if (st.resumes >= MAX_IDLE_RESUMES) return;
    const last = await readLastTurn(input.client, sessionID);
    if (last.aborted) {
      st.aborted = true;
      return;
    }
    if (!last.printedToolCall && (personMustAct || (st.resumes > 0 && !st.progressed))) return;
    st.resumes++;
    const printed = last.printedToolCall
      ? `Your last tool call was printed as text (raw tool-call markup), so it never ran. Call the tool through the tool interface instead, each parameter once, with valid JSON values. `
      : "";
    const text =
      `[gordian-coder] Auto-resume ${st.resumes}/${MAX_IDLE_RESUMES}: your turn ended but the /${wf.COMMAND_NAME} workflow is still at stage "${session.stage}". ` +
      printed +
      `Continue from where you stopped with the next tool call. Only if you asked the user a question and need the answer, call no tool and END YOUR TURN.\n\n` +
      wf.renderStageGuide(session.stage, session);
    await inject(sessionID, text);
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
