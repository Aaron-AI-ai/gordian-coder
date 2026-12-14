import { afterEach, describe, expect, test } from "bun:test";
import type { Hooks, PluginInput } from "@opencode-ai/plugin";
import { createMapperGenModule } from "../mapper-gen";
import { createPbOnlineModule } from "../pb-online";
import { createPbDaemonModule } from "../pb-daemon";
import { createModules } from "../modules";
import { COMMAND_NAME, KB_TOOL, STAGE_TOOL, endSession, getSession } from "../../../core/mapper-gen/workflow";
import * as online from "../../../core/pb-online/workflow";
import * as daemon from "../../../core/pb-daemon/workflow";

type Config = Parameters<NonNullable<Hooks["config"]>>[0];

const SID = "ses-mapper-adapter";
const input = { directory: process.cwd() } as unknown as PluginInput;
const mod = () => createMapperGenModule(input);
type Runnable = { commandBefore?: NonNullable<ReturnType<typeof mod>["commandBefore"]> };
const run = (m: Runnable, command: string) => m.commandBefore!({ command, sessionID: SID, arguments: "m-online 매퍼" }, { parts: [] });

afterEach(() => {
  endSession(SID);
  online.endSession(SID);
  daemon.endSession(SID);
});

describe("mapper-gen module", () => {
  test("registers the command around the skill", async () => {
    const cfg = {} as Config;
    await mod().config!(cfg);
    const cmd = cfg.command![COMMAND_NAME]!;
    expect(cmd.description).toContain("Mapper");
    expect(cmd.template).toContain(STAGE_TOOL);
    expect(cmd.template).toContain("f-db-access-mapper-gen");
    expect(cmd.template).toContain("$ARGUMENTS");
  });

  test("the slash command starts the workflow for its session only; others start nothing", async () => {
    for (const command of ["f-review", "f-sql-query-gen", "f-pb-fixed-online-code"]) await run(mod(), command);
    expect(getSession(SID)).toBeUndefined();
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

  test("the stage tool takes the module and query type; the KB tool is registered", () => {
    const m = mod();
    const stage = m.tools[STAGE_TOOL]!.args.stage as unknown as { options: string[] };
    expect(stage.options).toEqual(["plan", "execute", "verify", "report"]);
    expect(KB_TOOL in m.tools).toBe(true);
  });

  test("starting it ends a leftover online or daemon session, whose gate would refuse the mapper writes", async () => {
    const pb = createPbOnlineModule(input);
    const dm = createPbDaemonModule(input);
    await run(pb, online.COMMAND_NAME);
    await run(pb, COMMAND_NAME);
    expect(online.getSession(SID)).toBeUndefined();
    await run(dm, daemon.COMMAND_NAME);
    await run(dm, COMMAND_NAME);
    expect(daemon.getSession(SID)).toBeUndefined();
  });

  test("createModules includes the mapper module", () => {
    expect(createModules(input).some((m) => STAGE_TOOL in m.tools)).toBe(true);
  });
});
