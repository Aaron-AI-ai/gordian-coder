/** Plan wait gate shared by the plan-then-execute workflows. */

import * as fs from "node:fs";
import * as path from "node:path";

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

/** The plan fields every stage workflow session keeps. */
export interface PlanSession<I> extends PlanGateState {
  plan?: string;
  inputs?: I;
  /** Inputs of plan calls rejected before any plan was recorded; the next call is laid over them. */
  draftInputs?: Partial<I>;
  /** The note of that rejected call, for a follow-up that sends only the missing fields. */
  draftNote?: string;
}

/** The plan fields of a stage call. */
export interface PlanCall<I> {
  note?: string;
  inputs?: Partial<I>;
  user_approved?: boolean;
}

/** What differs between the stage workflows; the plan stage itself is the same for all of them. */
export interface PlanStageHooks<I, C extends PlanCall<I>> {
  /** True when `given` (already laid over the recorded inputs) is the recorded plan's inputs. */
  sameInputs(given: Partial<I>): boolean;
  /** Records a new or revised plan; `inputsChanged` is false when only the note changed. */
  submit(call: C, inputsChanged: boolean): string;
  /** The user approved the recorded plan: move to the next stage. */
  approve(): string;
}

/**
 * The plan stage shared by every stage workflow (new commands get every fix here):
 * fields left out of `inputs` keep their recorded values (or those of a rejected earlier call); changed inputs always
 * re-plan; a reworded note re-plans only when it is not an approval (models restate
 * the plan when approving); approval needs a real user reply after the plan.
 */
export function planStage<I extends object, C extends PlanCall<I>>(session: PlanSession<I>, call: C, hooks: PlanStageHooks<I, C>): string {
  // A rejected call's fields count too: a model that resends only what the rejection named must not lose the rest.
  const given = overlayInputs(call.inputs, session.inputs ?? (session.draftInputs as I | undefined));
  // ...and so does its note: models often resend just the field the rejection named.
  if (call.note === undefined && !session.plan && session.draftNote !== undefined && call.inputs !== undefined) call = { ...call, note: session.draftNote };
  if (given !== undefined) call = { ...call, inputs: given };
  const inputsChanged = call.inputs !== undefined && !hooks.sameInputs(call.inputs);
  const reworded = call.note !== session.plan && !call.user_approved;
  if (call.note !== undefined && (!session.plan || inputsChanged || reworded)) {
    const recorded = session.inputs;
    const out = hooks.submit(call, inputsChanged);
    const rejected = session.inputs === recorded;
    session.draftInputs = rejected ? call.inputs : undefined;
    session.draftNote = rejected ? call.note : undefined;
    return out;
  }
  if (!session.plan || session.planAt === undefined) return "Rejected: no plan is recorded yet. Call again with `note` = the full plan text you showed the user, plus `inputs`. Do not repeat a call without `note`.";
  if (awaitingReply(session)) {
    session.awaitingCalls += 1;
    return "Rejected: the plan is recorded and the user has not replied yet. Do not call any tool. END YOUR TURN now.";
  }
  if (!call.user_approved) return "Rejected: pass user_approved=true once the user approved, or a revised `note`.";
  return hooks.approve();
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

/**
 * Top-level directories of project-relative paths that do not exist. A path written from the git root
 * (or any other base) starts with a directory the project does not have, so the plan is refused before
 * execute writes files under a folder that should not exist.
 */
export function missingTopDirs(cwd: string, files: string[]): string[] {
  const tops = new Set(files.filter((f) => f.includes("/")).map((f) => f.slice(0, f.indexOf("/"))));
  return [...tops].filter((dir) => !fs.statSync(path.join(cwd, dir), { throwIfNoEntry: false })?.isDirectory());
}

export const MISSING_TOP_DIRS_MESSAGE = (cwd: string, dirs: string[]): string =>
  `Rejected: ${dirs.join(", ")} is not a directory in the project root ${cwd}. Give every file relative to this project root, starting with its module directory (for example <module>/src/main/java/...), and submit the plan again.`;
