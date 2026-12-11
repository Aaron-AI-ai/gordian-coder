/** ESC detection shared by every idle watchdog: a cancelled turn must never be auto-resumed. */

import type { PluginInput } from "@opencode-ai/plugin";

export const isAbortError = (error: unknown): boolean => (error as { name?: string } | undefined)?.name === "MessageAbortedError";

/**
 * Tool-call markup a model printed as plain text instead of calling the tool (DeepSeek DSML, XML-style
 * invoke/tool_call). OpenCode takes it as the final answer, so the call never ran and the turn just ends.
 */
const PRINTED_TOOL_CALL = /<[｜|]DSML[｜|]|<invoke name=|<tool_call>|<function_calls>/;

export interface LastTurn {
  /** Cancelled (ESC). Unreadable → treated as cancelled: never resume blind. */
  aborted: boolean;
  /** Its text holds a tool call that never ran. */
  printedToolCall: boolean;
}

/** The session's last assistant turn, read back once. */
export async function readLastTurn(client: PluginInput["client"], sessionID: string): Promise<LastTurn> {
  try {
    const res = await client.session.messages({ path: { id: sessionID } });
    const last = (res.data ?? []).filter((m) => m.info.role === "assistant").at(-1);
    const text = (last?.parts ?? []).map((p) => (p.type === "text" ? p.text : "")).join("");
    return { aborted: isAbortError((last?.info as { error?: unknown } | undefined)?.error), printedToolCall: PRINTED_TOOL_CALL.test(text) };
  } catch {
    return { aborted: true, printedToolCall: false };
  }
}

/** The session's last assistant turn was cancelled (ESC). Unreadable → treated as cancelled: never resume blind. */
export async function lastTurnAborted(client: PluginInput["client"], sessionID: string): Promise<boolean> {
  return (await readLastTurn(client, sessionID)).aborted;
}
