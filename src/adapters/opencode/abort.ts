/** ESC detection shared by every idle watchdog: a cancelled turn must never be auto-resumed. */

import type { PluginInput } from "@opencode-ai/plugin";

export const isAbortError = (error: unknown): boolean => (error as { name?: string } | undefined)?.name === "MessageAbortedError";

/** The session's last assistant turn was cancelled (ESC). Unreadable → treated as cancelled: never resume blind. */
export async function lastTurnAborted(client: PluginInput["client"], sessionID: string): Promise<boolean> {
  try {
    const res = await client.session.messages({ path: { id: sessionID } });
    const last = (res.data ?? []).filter((m) => m.info.role === "assistant").at(-1);
    return isAbortError((last?.info as { error?: unknown } | undefined)?.error);
  } catch {
    return true;
  }
}
