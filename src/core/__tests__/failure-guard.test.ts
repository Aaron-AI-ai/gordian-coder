import { describe, expect, test } from "bun:test";
import { createFailureGuard } from "../failure-guard";

const MISS = "Could not find oldString in the file. It must match exactly, including whitespace, indentation, and line endings.";

describe("failure guard (edit oldString misses)", () => {
  test("stays quiet for the first two misses", () => {
    const g = createFailureGuard();
    g.fail("s", "edit", MISS);
    expect(g.take("s")).toBe("");
    g.fail("s", "edit", MISS);
    expect(g.take("s")).toBe("");
  });

  test("third miss gives a read-the-file notice, once", () => {
    const g = createFailureGuard();
    for (let i = 0; i < 3; i++) g.fail("s", "edit", MISS);
    const n = g.take("s");
    expect(n).toContain("3 times");
    expect(n).toContain("read");
    expect(g.take("s")).toBe("");
  });

  test("fourth is quiet, fifth escalates to telling the user", () => {
    const g = createFailureGuard();
    for (let i = 0; i < 3; i++) g.fail("s", "edit", MISS);
    g.take("s");
    g.fail("s", "edit", MISS);
    expect(g.take("s")).toBe("");
    g.fail("s", "edit", MISS);
    expect(g.take("s")).toContain("user");
  });

  test("a successful edit resets the count", () => {
    const g = createFailureGuard();
    g.fail("s", "edit", MISS);
    g.fail("s", "edit", MISS);
    g.ok("s", "edit");
    g.fail("s", "edit", MISS);
    expect(g.take("s")).toBe("");
  });

  test("other tools and other errors are not counted", () => {
    const g = createFailureGuard();
    for (let i = 0; i < 5; i++) g.fail("s", "bash", MISS);
    for (let i = 0; i < 5; i++) g.fail("s", "edit", "SchemaError(Missing key)");
    expect(g.take("s")).toBe("");
  });

  test("sessions are counted separately", () => {
    const g = createFailureGuard();
    g.fail("a", "edit", MISS);
    g.fail("a", "edit", MISS);
    g.fail("b", "edit", MISS);
    expect(g.take("a")).toBe("");
    expect(g.take("b")).toBe("");
    g.fail("a", "edit", MISS);
    expect(g.take("a")).toContain("3 times");
  });

  test("tracks a bounded number of sessions", () => {
    const g = createFailureGuard();
    for (let i = 0; i < 1000; i++) g.fail(`s${i}`, "edit", MISS);
    expect(g.size()).toBeLessThanOrEqual(256);
  });

  test("gate refuses the next edit once, with the note", () => {
    const g = createFailureGuard();
    for (let i = 0; i < 3; i++) g.fail("s", "edit", MISS);
    expect(g.gate("s", "edit")).toContain("3 times");
    expect(g.gate("s", "edit")).toBe("");
  });

  test("gate leaves other tools alone and keeps the note for them", () => {
    const g = createFailureGuard();
    for (let i = 0; i < 3; i++) g.fail("s", "edit", MISS);
    expect(g.gate("s", "read")).toBe("");
    expect(g.take("s")).toContain("3 times");
  });

  test("gate is quiet when nothing is pending", () => {
    expect(createFailureGuard().gate("s", "edit")).toBe("");
  });

  test("a refused edit is not itself counted as a miss", () => {
    const g = createFailureGuard();
    for (let i = 0; i < 3; i++) g.fail("s", "edit", MISS);
    const note = g.gate("s", "edit");
    g.fail("s", "edit", note); // the refusal comes back through the event stream
    g.fail("s", "edit", MISS); // 4th real miss
    expect(g.gate("s", "edit")).toBe(""); // quiet until the 5th
    g.fail("s", "edit", MISS); // 5th
    expect(g.gate("s", "edit")).toContain("user");
  });
});
