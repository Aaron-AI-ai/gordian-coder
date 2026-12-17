import { describe, expect, test } from "bun:test";
import { z } from "zod";
import { safeParseSubmit, submitErrorText } from "../submit-args";

const Schema = z.object({
  note: z.string(),
  findings: z.array(z.object({ line: z.number() })),
  cause: z.object({ summary: z.string() }),
});
const valid = { note: "n", findings: [{ line: 1 }], cause: { summary: "s" } };

describe("safeParseSubmit", () => {
  test("accepts an array or object sent as a JSON string", () => {
    const res = safeParseSubmit(Schema, { ...valid, findings: '[{"line":1}]', cause: '{"summary":"s"}' });
    expect(res.success && res.data).toEqual(valid);
  });

  test("never parses a field the schema wants as a string", () => {
    const res = safeParseSubmit(Schema, { ...valid, note: '["a"]' });
    expect(res.success && res.data.note).toBe('["a"]');
  });

  test("broken JSON is rejected with the fix, not just the type", () => {
    // unescaped quotes inside code: the shape seen in real sessions
    const payload = { ...valid, findings: '[{"line":1,"toBe":"log.debug("x")"}]' };
    const res = safeParseSubmit(Schema, payload);
    expect(res.success).toBe(false);
    if (res.success) return;
    const text = submitErrorText(res.error, payload);
    expect(text).toContain("findings");
    expect(text).toContain("not valid JSON");
    expect(text).toContain("not a quoted string");
  });

  test("lists every issue as path: message", () => {
    const res = safeParseSubmit(Schema, { findings: [{ line: "a" }], cause: { summary: "s" } });
    if (res.success) throw new Error("expected failure");
    const text = submitErrorText(res.error, {});
    expect(text).toContain("note: Required");
    expect(text).toContain("findings.0.line: Expected number, received string");
    expect(text).not.toContain("not valid JSON");
  });

  test("does not mutate the caller's payload", () => {
    const payload = { ...valid, findings: '[{"line":1}]' };
    safeParseSubmit(Schema, payload);
    expect(payload.findings).toBe('[{"line":1}]');
  });
});
