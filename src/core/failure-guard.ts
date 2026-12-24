/**
 * Nudge a model that keeps failing the same edit the same way.
 *
 * Why it exists: an `edit` whose `oldString` is not in the file is rejected, and
 * a model that guessed the text once tends to guess it again. Local history
 * shows this is rare (one session of 8 straight misses among 4,194), so the
 * guard is deliberately tiny: it counts only that one failure, never blocks for good,
 * and adds a short note on the 3rd and 5th miss (refusing one call, no more).
 *
 * A failed edit ends in an error, so there is no result to append to. The miss
 * is recorded from the event stream. The note rides on the next non-edit result,
 * or, when the model just calls edit again, refuses that one call (once) so the
 * note is read. Retrying the same edit afterwards goes through.
 */

const MISS = /Could not find oldString/;
const FIRST = 3;
const SECOND = 5;
const MAX_SESSIONS = 256;

// The notes must not repeat the MISS wording: a refused call comes back through
// the same event stream and would otherwise be counted as another miss.
const FIRST_NOTE =
  "⚠️ edit failed 3 times because the old text was not in the file. Do not retry from memory: " +
  "`read` the file again and copy the text exactly as it appears there into oldString.";
const SECOND_NOTE =
  "⚠️ edit has now failed 5 times the same way. Stop repeating it. " +
  "Re-read the file; if the text still cannot be matched, tell the user what is blocking you.";

export function createFailureGuard() {
  const misses = new Map<string, number>();
  const notes = new Map<string, string>();

  return {
    fail(sessionID: string, tool: string, error: string): void {
      if (tool !== "edit" || !MISS.test(error)) return;
      const n = (misses.get(sessionID) ?? 0) + 1;
      misses.delete(sessionID); // re-insert to refresh recency
      misses.set(sessionID, n);
      if (misses.size > MAX_SESSIONS) {
        const oldest = misses.keys().next().value!;
        misses.delete(oldest);
        notes.delete(oldest);
      }
      if (n === FIRST) notes.set(sessionID, FIRST_NOTE);
      else if (n === SECOND) notes.set(sessionID, SECOND_NOTE);
    },
    ok(sessionID: string, tool: string): void {
      if (tool === "edit") misses.delete(sessionID);
    },
    /** The note waiting for this session, once. */
    take(sessionID: string): string {
      const n = notes.get(sessionID) ?? "";
      notes.delete(sessionID);
      return n;
    },
    /** For the next edit call: the waiting note, once, so a run of failing
     * edits cannot go on without the model ever reading it. */
    gate(sessionID: string, tool: string): string {
      return tool === "edit" ? this.take(sessionID) : "";
    },
    size: () => misses.size,
  };
}
