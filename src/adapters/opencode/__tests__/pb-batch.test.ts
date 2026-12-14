import { afterEach, describe, expect, test } from "bun:test";
import type { Hooks, PluginInput, ToolContext } from "@opencode-ai/plugin";
import { createPbBatchModule } from "../pb-batch";
import { createPbDaemonModule } from "../pb-daemon";
import { createPbOnlineModule } from "../pb-online";
import { createModules } from "../modules";
import { COMMAND_NAME, KB_TOOL, STAGE_TOOL, endSession, getSession } from "../../../core/pb-batch/workflow";
import * as online from "../../../core/pb-online/workflow";
import * as daemon from "../../../core/pb-daemon/workflow";

type Config = Parameters<NonNullable<Hooks["config"]>>[0];

const SID = "ses-batch-adapter";
const input = { directory: process.cwd() } as unknown as PluginInput;
const mod = () => createPbBatchModule(input);
type M = { commandBefore?: NonNullable<ReturnType<typeof mod>["commandBefore"]> };
const run = (m: M, command: string) => m.commandBefore!({ command, sessionID: SID, arguments: "SampleJob" }, { parts: [] });

afterEach(() => {
  endSession(SID);
  online.endSession(SID);
  daemon.endSession(SID);
});

describe("pb-batch module", () => {
  test("registers the command around the skill", async () => {
    const cfg = {} as Config;
    await mod().config!(cfg);
    const cmd = cfg.command![COMMAND_NAME]!;
    expect(cmd.description).toBe("FICO PB 배치 Job/Step 스켈레톤 생성");
    expect(cmd.template).toContain("f-pb-batch-code");
    expect(cmd.template).toContain(STAGE_TOOL);
    expect(cmd.template).toContain("$ARGUMENTS");
  });

  test("keeps a user-defined command of the same name", async () => {
    const cfg = { command: { [COMMAND_NAME]: { template: "mine" } } } as Config;
    await mod().config!(cfg);
    expect(cfg.command![COMMAND_NAME]!.template).toBe("mine");
  });

  test("f-review, f-log, online and daemon start nothing here", async () => {
    for (const command of ["f-review", "f-log", online.COMMAND_NAME, daemon.COMMAND_NAME]) await run(mod(), command);
    expect(getSession(SID)).toBeUndefined();
  });

  test("the slash command starts the workflow and the gate throws in plan", async () => {
    const m = mod();
    await run(m, COMMAND_NAME);
    expect(getSession(SID)!.stage).toBe("plan");
    expect(() => m.toolBefore!("write", SID, { filePath: "x" })).toThrow(/plan/);
    expect(() => m.toolBefore!("write", "another", { filePath: "x" })).not.toThrow();
  });

  test("the stage tool offers four stages and the layout schema takes field lengths", () => {
    const tool = mod().tools[STAGE_TOOL]!;
    expect((tool.args.stage as unknown as { options: string[] }).options).toEqual(["plan", "execute", "verify", "report"]);
    const parsed = (tool.args.inputs as unknown as { parse: (v: unknown) => unknown }).parse({
      case: "chunk-fixed-to-db",
      layout: { dto_name: "D", format: "fixed", fields: [{ name: "a", java_type: "String", description: "d", length: 5 }] },
    }) as { layout: { fields: Array<{ length: number }> } };
    expect(parsed.layout.fields[0]!.length).toBe(5);
  });

  test("the KB tool is inert outside the workflow", async () => {
    expect(await mod().tools[KB_TOOL]!.execute({ query: "x" }, { sessionID: SID } as ToolContext)).toContain(`No /${COMMAND_NAME}`);
  });

  test("starting batch ends online and daemon sessions, and the reverse", async () => {
    const b = mod();
    const o = createPbOnlineModule(input);
    const d = createPbDaemonModule(input);
    const all = [b, o, d];
    const runAll = async (command: string) => {
      for (const m of all) await run(m, command);
    };
    await runAll(online.COMMAND_NAME);
    await runAll(COMMAND_NAME);
    expect(online.getSession(SID)).toBeUndefined();
    expect(getSession(SID)!.stage).toBe("plan");
    await runAll(daemon.COMMAND_NAME);
    expect(getSession(SID)).toBeUndefined();
    expect(daemon.getSession(SID)!.stage).toBe("plan");
  });

  test("createModules includes the batch module", () => {
    expect(createModules(input).some((m) => STAGE_TOOL in m.tools && KB_TOOL in m.tools)).toBe(true);
  });
});
