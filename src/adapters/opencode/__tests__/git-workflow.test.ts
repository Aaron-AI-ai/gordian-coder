import { afterEach, describe, expect, test } from "bun:test";
import type { Hooks, PluginInput } from "@opencode-ai/plugin";
import { createGitWorkflowModule } from "../git-workflow";
import { createPbOnlineModule } from "../pb-online";
import { createPbBatchModule } from "../pb-batch";
import { createModules } from "../modules";
import { COMMAND_NAME, STAGE_TOOL, endSession, getSession } from "../../../core/git-workflow/workflow";
import * as online from "../../../core/pb-online/workflow";
import * as batch from "../../../core/pb-batch/workflow";

type Config = Parameters<NonNullable<Hooks["config"]>>[0];

const SID = "ses-git-adapter";
const input = { directory: process.cwd() } as unknown as PluginInput;
const mod = () => createGitWorkflowModule(input);
type Runnable = { commandBefore?: NonNullable<ReturnType<typeof mod>["commandBefore"]> };
const run = (m: Runnable, command: string) => m.commandBefore!({ command, sessionID: SID, arguments: "작업 커밋해줘" }, { parts: [] });

afterEach(() => {
  endSession(SID);
  online.endSession(SID);
  batch.endSession(SID);
});

describe("git-workflow module", () => {
  test("registers the command around the skill", async () => {
    const cfg = {} as Config;
    await mod().config!(cfg);
    const cmd = cfg.command![COMMAND_NAME]!;
    expect(cmd.template).toContain(STAGE_TOOL);
    expect(cmd.template).toContain("f-git-workflow");
    expect(cmd.template).toContain("$ARGUMENTS");
  });

  test("the slash command starts the workflow for its session only", async () => {
    await run(mod(), "f-review");
    expect(getSession(SID)).toBeUndefined();
    await run(mod(), COMMAND_NAME);
    expect(getSession(SID)!.stage).toBe("plan");
    expect(getSession("another")).toBeUndefined();
  });

  test("gate: read-only git passes in plan, writes and other programs throw, other sessions are untouched", async () => {
    const m = mod();
    expect(() => m.toolBefore!("bash", "another", { command: "rm -rf x" })).not.toThrow();
    await run(m, COMMAND_NAME);
    expect(() => m.toolBefore!("bash", SID, { command: "git status" })).not.toThrow();
    expect(() => m.toolBefore!("bash", SID, { command: "git push" })).toThrow(/push/);
    expect(() => m.toolBefore!("edit", SID, { filePath: "x" })).toThrow(/not allowed/);
  });

  test("the stage tool has the four stages", () => {
    const stage = mod().tools[STAGE_TOOL]!.args.stage as unknown as { options: string[] };
    expect(stage.options).toEqual(["plan", "execute", "resolve", "verify"]);
  });

  test("starting it ends a leftover online session, whose gate would refuse git", async () => {
    const pb = createPbOnlineModule(input);
    await run(pb, online.COMMAND_NAME);
    await run(pb, COMMAND_NAME);
    expect(online.getSession(SID)).toBeUndefined();
  });

  test("starting it ends a leftover batch session too", async () => {
    const pb = createPbBatchModule(input);
    await run(pb, batch.COMMAND_NAME);
    expect(batch.getSession(SID)).toBeDefined();
    await run(pb, COMMAND_NAME);
    expect(batch.getSession(SID)).toBeUndefined();
  });

  test("createModules includes the git module", () => {
    expect(createModules(input).some((m) => STAGE_TOOL in m.tools)).toBe(true);
  });
});
