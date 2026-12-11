import { describe, expect, test } from "bun:test";
import { MAX_WAIT_CALLS, awaitingReply, noteReply, overlayInputs, takeAbort, type PlanGateState } from "../plan-gate";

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
