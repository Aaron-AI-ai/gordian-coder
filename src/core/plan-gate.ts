/** Plan wait gate shared by the plan-then-execute workflows. */

/** Refused calls while the plan waits for the user before the turn is aborted. */
export const MAX_WAIT_CALLS = 3;

export interface PlanGateState {
  stage: string;
  planAt?: number;
  userRepliedAt?: number;
  /** Tool calls refused while the plan waits for the user. */
  awaitingCalls: number;
}

/** A recorded plan the user has not answered yet. */
export function awaitingReply(s: PlanGateState): boolean {
  if (s.stage !== "plan" || s.planAt === undefined) return false;
  return s.userRepliedAt === undefined || s.userRepliedAt <= s.planAt;
}

/** A real user turn: the only thing that can unlock plan approval. */
export function noteReply(s: PlanGateState, createdAt: number): void {
  // A late update to an older message must not move the reply back before the plan.
  s.userRepliedAt = Math.max(s.userRepliedAt ?? 0, createdAt);
  s.awaitingCalls = 0;
}

/**
 * True once when the model keeps calling tools while the plan waits. A model
 * that ignores "END YOUR TURN" otherwise loops until its step limit, so the
 * adapter aborts the turn instead.
 */
export function takeAbort(s: PlanGateState): boolean {
  if (s.awaitingCalls < MAX_WAIT_CALLS) return false;
  s.awaitingCalls = 0;
  return true;
}

/**
 * The `inputs` of a later plan call laid over the recorded ones. Models often
 * repeat only some fields when approving or revising; a field they leave out
 * (undefined, null, "" or []) keeps its recorded value instead of reading as
 * a change that re-plans and then fails for missing fields.
 */
export function overlayInputs<T extends object>(given: Partial<T> | undefined, recorded: T | undefined): Partial<T> | undefined {
  if (given === undefined || recorded === undefined) return given;
  const named = Object.entries(given).filter(([, v]) => v !== undefined && v !== null && v !== "" && !(Array.isArray(v) && v.length === 0));
  return { ...recorded, ...Object.fromEntries(named) } as Partial<T>;
}

/** Per-session workflow state, bounded: past `max` the oldest session is dropped; restarting a session replaces it. */
export class SessionStore<S> extends Map<string, S> {
  constructor(private readonly max: number) {
    super();
  }
  start(sessionId: string, session: S): S {
    this.delete(sessionId);
    if (this.size >= this.max) this.delete(this.keys().next().value!);
    this.set(sessionId, session);
    return session;
  }
}
