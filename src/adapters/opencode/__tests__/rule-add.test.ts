import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Hooks, PluginInput } from "@opencode-ai/plugin";
import { RULE_ADD_COMMAND_NAME, RULE_ADD_TOOL, createRuleAddModule } from "../rule-add";
import { createModules } from "../modules";
import { resetRuleAdd } from "../../../core/rule-add";

type Config = Parameters<NonNullable<Hooks["config"]>>[0];

const dirs: string[] = [];
afterEach(() => {
  resetRuleAdd();
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});
const project = () => {
  const d = mkdtempSync(join(tmpdir(), "f-ruleadd-ad-"));
  dirs.push(d);
  return d;
};
const input = (directory: string) => ({ directory }) as unknown as PluginInput;
const args = (over: Record<string, unknown> = {}) => ({
  name: "no-system-out",
  text: "Use the @Slf4j logger, not System.out.",
  globs: ["*.java"],
  condition: ["System\\.out\\.print"],
  bad_examples: ['System.out.println("x");'],
  good_examples: ['log.info("x");'],
  ...over,
});

describe("rule-add module", () => {
  test("registers /f-rule-add and keeps a user-defined command of the same name", async () => {
    const cfg = {} as Config;
    await createRuleAddModule(input(process.cwd())).config!(cfg);
    const t = cfg.command![RULE_ADD_COMMAND_NAME]!.template;
    expect(t).toContain(RULE_ADD_TOOL);
    expect(t).toContain("$ARGUMENTS");
    expect(t).toMatch(/bad_examples/);
    const mine = { command: { [RULE_ADD_COMMAND_NAME]: { template: "mine" } } } as Config;
    await createRuleAddModule(input(process.cwd())).config!(mine);
    expect(mine.command![RULE_ADD_COMMAND_NAME]!.template).toBe("mine");
  });

  test("is in the registry", () => {
    const tools = Object.assign({}, ...createModules(input(process.cwd())).map((m) => m.tools));
    expect(Object.keys(tools)).toContain(RULE_ADD_TOOL);
  });

  test("asks for edit permission on the new file, then writes it", async () => {
    const d = project();
    const asks: Array<{ permission: string; patterns: string[]; metadata: Record<string, unknown> }> = [];
    const ctx = { sessionID: "s", ask: async (a: { permission: string; patterns: string[]; metadata: Record<string, unknown> }) => void asks.push(a) };
    const out = await createRuleAddModule(input(d)).tools[RULE_ADD_TOOL]!.execute(args(), ctx as never);
    expect(String(out)).toContain("Saved .fico/rules/no-system-out.md");
    expect(asks).toEqual([expect.objectContaining({ permission: "edit", patterns: [".fico/rules/no-system-out.md"] })]);
    const written = readFileSync(join(d, ".fico/rules/no-system-out.md"), "utf8");
    expect(written).toContain("condition: 'System\\.out\\.print'");
    // the user approves the exact file: path and full content, not just a name
    expect(asks[0].metadata.filepath).toBe(".fico/rules/no-system-out.md");
    expect(asks[0].metadata.content).toBe(written);
  });

  test("a refused draft asks for nothing and writes nothing", async () => {
    const d = project();
    let asked = 0;
    const ctx = { sessionID: "s", ask: async () => void asked++ };
    const out = await createRuleAddModule(input(d)).tools[RULE_ADD_TOOL]!.execute(args({ condition: ["Nothing"] }), ctx as never);
    expect(String(out)).toMatch(/Not saved/);
    expect(asked).toBe(0);
    expect(existsSync(join(d, ".fico"))).toBe(false);
  });

  test("a denied permission means nothing is written", async () => {
    const d = project();
    const ctx = { sessionID: "s", ask: async () => { throw new Error("The user rejected permission"); } };
    const out = await createRuleAddModule(input(d)).tools[RULE_ADD_TOOL]!.execute(args(), ctx as never);
    expect(String(out)).toMatch(/Not saved.*denied/);
    expect(existsSync(join(d, ".fico/rules/no-system-out.md"))).toBe(false);
  });
});
