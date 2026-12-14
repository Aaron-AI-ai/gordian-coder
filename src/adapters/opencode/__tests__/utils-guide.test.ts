import { afterEach, describe, expect, test } from "bun:test";
import type { Hooks, PluginInput } from "@opencode-ai/plugin";
import { createUtilsGuideModule } from "../utils-guide";
import { createModules } from "../modules";
import { COMMAND_NAME, STAGE_TOOL, endSession, getSession } from "../../../core/utils-guide/workflow";

type Config = Parameters<NonNullable<Hooks["config"]>>[0];

const SID = "ses-utils-guide-adapter";
const input = { directory: process.cwd() } as unknown as PluginInput;
const mod = () => createUtilsGuideModule(input);
const run = (m: ReturnType<typeof mod>, command: string) =>
  m.commandBefore!({ command, sessionID: SID, arguments: "날짜 차이 함수" }, { parts: [] });

afterEach(() => endSession(SID));

describe("utils-guide module", () => {
  test("registers the command around the skill", async () => {
    const cfg = {} as Config;
    await mod().config!(cfg);
    const cmd = cfg.command![COMMAND_NAME]!;
    expect(cmd.description).toContain("Util");
    expect(cmd.template).toContain(STAGE_TOOL);
    expect(cmd.template).toContain("f-pb-utils-guide");
    expect(cmd.template).toContain("fico://utils/class/{ClassName}");
    expect(cmd.template).toContain("$ARGUMENTS");
  });

  test("keeps a user-defined command of the same name", async () => {
    const cfg = { command: { [COMMAND_NAME]: { template: "mine" } } } as Config;
    await mod().config!(cfg);
    expect(cfg.command![COMMAND_NAME]!.template).toBe("mine");
  });

  test("other commands start nothing here, the slash command starts this session only", async () => {
    const m = mod();
    for (const command of ["f-review", "f-pb-fixed-online-code", "f-sql-query-gen"]) await run(m, command);
    expect(getSession(SID)).toBeUndefined();
    await run(m, COMMAND_NAME);
    expect(getSession(SID)!.stage).toBe("answer");
    expect(getSession("another")).toBeUndefined();
  });

  test("gate throws inside the workflow for writes and bash, and is silent outside it", async () => {
    const m = mod();
    expect(() => m.toolBefore!("write", "another", { filePath: "x" })).not.toThrow();
    await run(m, COMMAND_NAME);
    expect(() => m.toolBefore!("write", SID, { filePath: "x" })).toThrow(/answer/);
    expect(() => m.toolBefore!("bash", SID, { command: "ls" })).toThrow(/answer/);
    expect(() => m.toolBefore!("read", SID, { filePath: "x" })).not.toThrow();
  });

  test("a fico-mcp Util lookup is recorded", async () => {
    const m = mod();
    await run(m, COMMAND_NAME);
    const out = 'Resource: x\nMIME: application/json\n{"data":[{"className":"DateUtils","methodName":"getDaysBetween"}],"success":true}';
    m.toolAfter!("read_mcp_resource", SID, { server: "fico-mcp", uri: "fico://utils/class/DateUtils" }, out, {});
    expect(getSession(SID)!.known.has("dateutils#getDaysBetween")).toBe(true);
    expect(Object.keys(m.tools[STAGE_TOOL]!.args).sort()).toEqual(["functions", "note", "stage"]);
  });

  test("another slash command ends the session", async () => {
    const m = mod();
    await run(m, COMMAND_NAME);
    await run(m, "f-review");
    expect(getSession(SID)).toBeUndefined();
  });

  test("createModules includes the module", () => {
    expect(createModules(input).some((m) => STAGE_TOOL in m.tools)).toBe(true);
  });
});
