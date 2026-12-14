import { beforeEach, describe, expect, test } from "bun:test";
import { MAX_WAIT_CALLS, awaitingReply, noteReply, overlayInputs, planStage, takeAbort, type PlanCall, type PlanGateState, type PlanSession } from "../plan-gate";

const fresh = (): PlanGateState => ({ stage: "plan", awaitingCalls: 0 });

describe("plan-gate", () => {
  test("not awaiting before a plan is recorded", () => {
    expect(awaitingReply(fresh())).toBe(false);
  });
  test("awaiting once planned with no user reply", () => {
    expect(awaitingReply({ ...fresh(), planAt: 10 })).toBe(true);
  });
  test("a newer reply releases the gate and resets the counter", () => {
    const s = { ...fresh(), planAt: 10, awaitingCalls: 2 };
    noteReply(s, 11);
    expect(awaitingReply(s)).toBe(false);
    expect(s.awaitingCalls).toBe(0);
  });
  test("an older createdAt never moves userRepliedAt back", () => {
    const s = { ...fresh(), planAt: 10, userRepliedAt: 11 };
    noteReply(s, 5);
    expect(s.userRepliedAt).toBe(11);
  });
  test("takeAbort fires once at the limit", () => {
    const s = { ...fresh(), awaitingCalls: MAX_WAIT_CALLS };
    expect(takeAbort(s)).toBe(true);
    expect(takeAbort(s)).toBe(false);
  });
});

describe("overlayInputs", () => {
  const recorded = { module: "m-online", dbms: "postgresql", files: ["a.java", "b.xml"] };
  test("a partial repeat keeps the recorded fields it does not name", () => {
    expect(overlayInputs({ dbms: "postgresql", files: ["b.xml", "a.java"] }, recorded)).toEqual({ ...recorded, files: ["b.xml", "a.java"] });
  });
  test("a named field replaces the recorded one; undefined, null, empty string and empty list name nothing", () => {
    expect(overlayInputs({ module: "x-online", dbms: undefined, files: [] }, recorded)).toEqual({ ...recorded, module: "x-online" });
    expect(overlayInputs({ module: "", dbms: null as unknown as string }, recorded)).toEqual(recorded);
  });
  test("without a recorded plan the given inputs pass through", () => {
    const given = { dbms: "oracle" };
    expect(overlayInputs(given, undefined)).toBe(given);
    expect(overlayInputs(undefined, recorded)).toBeUndefined();
  });
});

describe("planStage", () => {
  type In = { module: string; files: string[] };
  const recorded: In = { module: "x-batch", files: ["A.java"] };
  let log: string[];
  const hooks = (s: PlanSession<In>) => ({
    sameInputs: (given: Partial<In>) => JSON.stringify(given) === JSON.stringify(s.inputs),
    submit: (call: PlanCall<In>, changed: boolean) => {
      log.push(`submit changed=${changed} inputs=${JSON.stringify(call.inputs)}`);
      s.plan = call.note;
      s.inputs = call.inputs as In;
      s.planAt = 100;
      return "Plan recorded.";
    },
    approve: () => {
      log.push("approve");
      return "Plan approved.";
    },
  });
  const fresh = (): PlanSession<In> => ({ stage: "plan", awaitingCalls: 0 });
  const recordedSession = (): PlanSession<In> => ({ stage: "plan", awaitingCalls: 0, plan: "the plan", inputs: recorded, planAt: 100 });

  beforeEach(() => {
    log = [];
  });

  test("the first note records the plan", () => {
    const s = fresh();
    expect(planStage(s, { note: "the plan", inputs: recorded }, hooks(s))).toBe("Plan recorded.");
    expect(log).toEqual([`submit changed=true inputs=${JSON.stringify(recorded)}`]);
  });

  test("a call without a recorded plan is rejected", () => {
    const s = fresh();
    expect(planStage(s, { user_approved: true }, hooks(s))).toContain("no plan is recorded yet");
  });

  test("approval waits for a user reply and counts the refused calls", () => {
    const s = recordedSession();
    expect(planStage(s, { user_approved: true }, hooks(s))).toContain("END YOUR TURN");
    expect(s.awaitingCalls).toBe(1);
    noteReply(s, 200);
    expect(planStage(s, { user_approved: true }, hooks(s))).toBe("Plan approved.");
  });

  test("an approval with a reworded note and only some inputs approves the recorded plan", () => {
    const s = recordedSession();
    noteReply(s, 200);
    expect(planStage(s, { note: "short restatement", inputs: { files: ["A.java"] }, user_approved: true }, hooks(s))).toBe("Plan approved.");
    expect(log).toEqual(["approve"]);
  });

  test("changed inputs re-plan even with user_approved", () => {
    const s = recordedSession();
    noteReply(s, 200);
    planStage(s, { note: "the plan", inputs: { files: ["B.java"] }, user_approved: true }, hooks(s));
    expect(log).toEqual([`submit changed=true inputs=${JSON.stringify({ ...recorded, files: ["B.java"] })}`]);
  });

  test("a reworded note without approval re-plans", () => {
    const s = recordedSession();
    noteReply(s, 200);
    planStage(s, { note: "revised plan" }, hooks(s));
    expect(log).toEqual(["submit changed=false inputs=undefined"]);
  });

  test("after the reply, a call without approval or a new note is rejected", () => {
    const s = recordedSession();
    noteReply(s, 200);
    expect(planStage(s, {}, hooks(s))).toContain("pass user_approved=true");
  });

  test("a rejected plan's inputs are kept: the next call only has to add what was missing", () => {
    const s = fresh();
    const seen: Array<Partial<In> | undefined> = [];
    const rejecting = {
      sameInputs: () => false,
      submit: (call: PlanCall<In>) => {
        seen.push(call.inputs);
        if (!call.inputs?.module || !call.inputs.files?.length) return "Rejected: incomplete";
        s.plan = call.note;
        s.inputs = call.inputs as In;
        s.planAt = 100;
        return "Plan recorded.";
      },
      approve: () => "Plan approved.",
    };
    expect(planStage(s, { note: "p", inputs: { module: "x-batch" } }, rejecting)).toBe("Rejected: incomplete");
    expect(planStage(s, { note: "p", inputs: { files: ["A.java"] } }, rejecting)).toBe("Plan recorded.");
    expect(seen[1]).toEqual({ module: "x-batch", files: ["A.java"] });
    expect(s.draftInputs).toBeUndefined();
  });

  test("after a rejected plan, a call with only the missing field (no note) reuses the rejected note", () => {
    // Live log: the model resent just { branch } without a note and got "no plan is recorded yet".
    const s = fresh();
    const rejecting = {
      sameInputs: () => false,
      submit: (call: PlanCall<In>) => {
        if (!call.inputs?.module || !call.inputs.files?.length) return "Rejected: incomplete";
        s.plan = call.note;
        s.inputs = call.inputs as In;
        s.planAt = 100;
        return "Plan recorded.";
      },
      approve: () => "Plan approved.",
    };
    planStage(s, { note: "p", inputs: { module: "x-batch" } }, rejecting);
    expect(planStage(s, { inputs: { files: ["A.java"] } }, rejecting)).toBe("Plan recorded.");
    expect(s.plan).toBe("p");
  });
});
