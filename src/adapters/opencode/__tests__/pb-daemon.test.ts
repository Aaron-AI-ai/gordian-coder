import { afterEach, describe, expect, test } from "bun:test";
import type { Hooks, PluginInput, ToolContext } from "@opencode-ai/plugin";
import { createPbDaemonModule } from "../pb-daemon";
import { createPbOnlineModule } from "../pb-online";
import { createModules } from "../modules";
import { COMMAND_NAME, KB_TOOL, STAGE_TOOL, endSession, getSession } from "../../../core/pb-daemon/workflow";
import * as online from "../../../core/pb-online/workflow";

type Config = Parameters<NonNullable<Hooks["config"]>>[0];

const SID = "ses-daemon-adapter";
const input = { directory: process.cwd() } as unknown as PluginInput;
const mod = () => createPbDaemonModule(input);
const run = (m: { commandBefore?: NonNullable<ReturnType<typeof mod>["commandBefore"]> }, command: string) =>
  m.commandBefore!({ command, sessionID: SID, arguments: "SONAS003" }, { parts: [] });

afterEach(() => {
  endSession(SID);
  online.endSession(SID);
});

describe("pb-daemon module", () => {
  test("registers the command around the skill", async () => {
    const cfg = {} as Config;
    await mod().config!(cfg);
    const cmd = cfg.command![COMMAND_NAME]!;
    expect(cmd.description).toBe("FICO PB 고정길이 데몬 서비스(Service/In·Out VO) 스켈레톤 생성");
    expect(cmd.template).toContain("f-pb-fixed-daemon-code");
    expect(cmd.template).toContain(STAGE_TOOL);
    expect(cmd.template).toContain("$ARGUMENTS");
    expect(cmd.template).not.toContain("public class {ServiceId}Service");
  });

  test("keeps a user-defined command of the same name", async () => {
    const cfg = { command: { [COMMAND_NAME]: { template: "mine" } } } as Config;
    await mod().config!(cfg);
    expect(cfg.command![COMMAND_NAME]!.template).toBe("mine");
  });

  test("f-review, f-log and f-pb-fixed-online-code start nothing here", async () => {
    for (const command of ["f-review", "f-log", online.COMMAND_NAME]) await run(mod(), command);
    expect(getSession(SID)).toBeUndefined();
  });

  test("the slash command starts the workflow for its session only", async () => {
    await run(mod(), COMMAND_NAME);
    expect(getSession(SID)!.stage).toBe("plan");
    expect(getSession("another")).toBeUndefined();
  });

  test("gate throws inside the workflow and is silent outside it", async () => {
    const m = mod();
    expect(() => m.toolBefore!("write", "another", { filePath: "x" })).not.toThrow();
    await run(m, COMMAND_NAME);
    expect(() => m.toolBefore!("write", SID, { filePath: "x" })).toThrow(/plan/);
  });

  test("the stage tool only offers four stages", async () => {
    const m = mod();
    await run(m, COMMAND_NAME);
    const stage = m.tools[STAGE_TOOL]!.args.stage as unknown as { options: string[] };
    expect(stage.options).toEqual(["plan", "execute", "verify", "report"]);
  });

  test("the KB tool is inert outside the workflow", async () => {
    expect(await mod().tools[KB_TOOL]!.execute({ query: "x" }, { sessionID: SID } as ToolContext)).toContain(`No /${COMMAND_NAME}`);
  });

  test("starting one PB command ends the other's session, so neither gate blocks the other", async () => {
    const d = mod();
    const o = createPbOnlineModule(input);
    // Online abandoned in plan (e.g. the spec had no I/O fields), then the daemon command.
    await run(o, online.COMMAND_NAME);
    await run(d, online.COMMAND_NAME);
    await run(o, COMMAND_NAME);
    await run(d, COMMAND_NAME);
    expect(online.getSession(SID)).toBeUndefined();
    expect(getSession(SID)!.stage).toBe("plan");
    expect(() => o.toolBefore!("write", SID, { filePath: "x" })).not.toThrow();
    const oGuide = { system: [] as string[] };
    await o.systemTransform!({ sessionID: SID } as never, oGuide);
    expect(oGuide.system).toEqual([]);

    // And the reverse.
    await run(o, online.COMMAND_NAME);
    await run(d, online.COMMAND_NAME);
    expect(getSession(SID)).toBeUndefined();
    expect(online.getSession(SID)!.stage).toBe("plan");
    expect(() => d.toolBefore!("write", SID, { filePath: "x" })).not.toThrow();
  });

  test("other commands still leave the session running", async () => {
    const d = mod();
    await run(d, COMMAND_NAME);
    await run(d, "f-review");
    expect(getSession(SID)!.stage).toBe("plan");
  });

  test("createModules includes the daemon module", () => {
    expect(createModules(input).some((m) => STAGE_TOOL in m.tools)).toBe(true);
  });
});
