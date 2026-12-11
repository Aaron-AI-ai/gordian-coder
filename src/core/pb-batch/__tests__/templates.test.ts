import { describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import { parseUnit } from "../../pb-online/skeleton-check";
import { TEMPLATES, TEMPLATE_NAMES, fillTemplate } from "./fixtures";

const raw = (name: string) => fs.readFileSync(path.join(TEMPLATES, name), "utf-8");

describe("f-pb-batch-code templates", () => {
  test.each([...TEMPLATE_NAMES])("%s parses after fill", (name) => {
    expect(parseUnit(fillTemplate(name))).not.toBeNull();
  });

  test.each([...TEMPLATE_NAMES])("%s leaks no project package", (name) => {
    expect(raw(name)).not.toContain("kr.co.koscom");
  });

  test.each([...TEMPLATE_NAMES])("%s uses only PascalCase placeholders", (name) => {
    const braces = raw(name).match(/(?<!#)\{[^{}\s]*\}/g) ?? [];
    const odd = braces.filter((b) => b !== "{}" && !b.startsWith("{@") && !/^\{[A-Z][A-Za-z]*\}$/.test(b));
    expect(odd).toEqual([]);
  });

  test.each(TEMPLATE_NAMES.filter((n) => /Step|Tasklet(Fixed|Select)/.test(n)))("%s keeps the business-logic TODO", (name) => {
    expect(raw(name)).toContain("TODO");
  });

  test("the fixed-length chunk reader defaults the encoding", () => {
    expect(raw("ChunkFixedToDbStepTemplate.java")).toContain('getParameter("readEncoding", "UTF-8")');
  });
});
