import { afterEach, describe, expect, test } from "bun:test";
import type { Hooks, PluginInput } from "@opencode-ai/plugin";
import { createSqlGenModule } from "../sql-gen";
import { createModules } from "../modules";
import { COMMAND_NAME, STAGE_TOOL, endSession, getSession } from "../../../core/sql-gen/workflow";

type Config = Parameters<NonNullable<Hooks["config"]>>[0];

const SID = "ses-sql-adapter";
const input = { directory: process.cwd() } as unknown as PluginInput;
const mod = () => createSqlGenModule(input);
const run = (m: { commandBefore?: NonNullable<ReturnType<typeof mod>["commandBefore"]> }, command: string) =>
  m.commandBefore!({ command, sessionID: SID, arguments: "emp 조회" }, { parts: [] });

afterEach(() => endSession(SID));

describe("sql-gen module", () => {
  test("registers the command around the skill", async () => {
    const cfg = {} as Config;
    await mod().config!(cfg);
    const cmd = cfg.command![COMMAND_NAME]!;
    expect(cmd.description).toContain("SQL");
    expect(cmd.template).toContain(STAGE_TOOL);
    expect(cmd.template).toContain("f-sql-query-gen");
    expect(cmd.template).toContain("$ARGUMENTS");
  });

  test("keeps a user-defined command of the same name", async () => {
    const cfg = { command: { [COMMAND_NAME]: { template: "mine" } } } as Config;
    await mod().config!(cfg);
    expect(cfg.command![COMMAND_NAME]!.template).toBe("mine");
  });

  test("other commands start nothing here", async () => {
    for (const command of ["f-review", "f-log", "f-pb-fixed-online-code", "f-pb-fixed-daemon-code"]) await run(mod(), command);
    expect(getSession(SID)).toBeUndefined();
  });

  test("the slash command starts the workflow for its session only", async () => {
    await run(mod(), COMMAND_NAME);
    expect(getSession(SID)!.stage).toBe("plan");
    expect(getSession("another")).toBeUndefined();
  });

  test("gate throws inside the workflow for writes and bash, and is silent outside it", async () => {
    const m = mod();
    expect(() => m.toolBefore!("write", "another", { filePath: "x" })).not.toThrow();
    await run(m, COMMAND_NAME);
    expect(() => m.toolBefore!("write", SID, { filePath: "x" })).toThrow(/plan/);
    expect(() => m.toolBefore!("bash", SID, { command: "ls" })).toThrow(/plan/);
    expect(() => m.toolBefore!("read", SID, { filePath: "x" })).not.toThrow();
  });

  test("another slash command ends the session", async () => {
    const m = mod();
    await run(m, COMMAND_NAME);
    await run(m, "f-review");
    expect(getSession(SID)).toBeUndefined();
  });

  test("the stage tool offers four stages and takes sql", async () => {
    const m = mod();
    const stage = m.tools[STAGE_TOOL]!.args.stage as unknown as { options: string[] };
    expect(stage.options).toEqual(["plan", "generate", "verify", "report"]);
    expect(Object.keys(m.tools[STAGE_TOOL]!.args)).toContain("sql");
  });

  test("a successful table info read in the session is recorded for the plan gate", async () => {
    const m = mod();
    await run(m, COMMAND_NAME);
    m.toolAfter!("read_mcp_resource", SID, { server: "fico-mcp", uri: "fico://databases/local/tables/emp/info" }, '{"success": true}');
    expect(getSession(SID)!.fetched.has("local/emp")).toBe(true);
  });

  test("createModules includes the sql module", () => {
    expect(createModules(input).some((m) => STAGE_TOOL in m.tools)).toBe(true);
  });
});
