/**
 * Idle watchdog of the stage workflows (workflowHooks): when the model ends its
 * turn mid-stage, re-drive it — but never while a person has to act.
 */
import { describe, expect, test } from "bun:test";
import type { Hooks, PluginInput } from "@opencode-ai/plugin";
import { MAX_IDLE_RESUMES, MAX_LOOP_RECOVERIES, MAX_REJECTION_STREAK, MAX_REPEATED_REJECTIONS, workflowHooks, type StageWorkflow } from "../workflow-module";
import OpenCodeAdapter from "../index";

interface FakeSession {
  stage: string;
  planAt?: number;
  userRepliedAt?: number;
}

type Ev = Parameters<NonNullable<Hooks["event"]>>[0];
const ev = (event: unknown) => ({ event }) as unknown as Ev;
const idle = (sessionID: string) => ev({ type: "session.idle", properties: { sessionID } });
const userMsg = (sessionID: string, id: string, created = Date.now()) =>
  ev({ type: "message.updated", properties: { info: { role: "user", id, sessionID, time: { created } } } });
const assistantAborted = (sessionID: string) =>
  ev({ type: "message.updated", properties: { info: { role: "assistant", id: "a1", sessionID, time: { created: 0 }, error: { name: "MessageAbortedError", data: {} } } } });
const sessionError = (sessionID: string, name: string) =>
  ev({ type: "session.error", properties: { sessionID, error: { name, data: {} } } });

function setup(opts: { finalStage?: string; keepOnOtherCommand?: boolean; messages?: () => unknown; promptFails?: boolean } = {}) {
  const sessions = new Map<string, FakeSession>();
  const replies: number[] = [];
  let abortNext = false;
  const wf: StageWorkflow<FakeSession> = {
    COMMAND_NAME: "f-fake",
    COMMAND_DESCRIPTION: "fake",
    COMMAND_TEMPLATE: "fake",
    startSession: (id) => sessions.set(id, { stage: "plan" }),
    getSession: (id) => sessions.get(id),
    endSession: (id) => void sessions.delete(id),
    gateTool: () => null,
    noteUserMessage: (_id, createdAt) => void replies.push(createdAt),
    renderStageGuide: (stage) => `GUIDE(${stage})`,
    takeAbortRequest: () => {
      const r = abortNext;
      abortNext = false;
      return r;
    },
    FINAL_STAGE: opts.finalStage,
  };
  const prompts: Array<{ id: string; text: string }> = [];
  const aborts: string[] = [];
  const input = {
    directory: "/tmp",
    client: {
      session: {
        abort: async (req: { path: { id: string } }) => (aborts.push(req.path.id), { data: true }),
        messages: async () => (opts.messages ? opts.messages() : { data: [] }),
        promptAsync: async (req: { path: { id: string }; body: { parts: Array<{ text: string }> } }) => {
          if (opts.promptFails) throw new Error("boom");
          prompts.push({ id: req.path.id, text: req.body.parts.map((p) => p.text).join("") });
          return { data: true };
        },
      },
    },
  } as unknown as PluginInput;
  const hooks = workflowHooks(input, wf, { keepOnOtherCommand: opts.keepOnOtherCommand });
  const start = (id: string, stage = "execute") => {
    void hooks.commandBefore({ command: "f-fake", sessionID: id, arguments: "" }, { parts: [] });
    sessions.get(id)!.stage = stage;
    return sessions.get(id)!;
  };
  const tool = (id: string, output = "ok") => {
    hooks.toolBefore("read", id, {});
    hooks.toolAfter("read", id, {}, output, {});
  };
  return { hooks, sessions, prompts, aborts, replies, start, tool, abortOnNextGate: () => (abortNext = true) };
}

describe("workflow idle watchdog", () => {
  test("idle mid-stage re-drives the session with the current stage guide", async () => {
    const t = setup();
    t.start("s", "execute");
    await t.hooks.event(idle("s"));
    expect(t.prompts).toHaveLength(1);
    expect(t.prompts[0].id).toBe("s");
    expect(t.prompts[0].text).toContain(`Auto-resume 1/${MAX_IDLE_RESUMES}`);
    expect(t.prompts[0].text).toContain('stage "execute"');
    expect(t.prompts[0].text).toContain("GUIDE(execute)");
  });

  test("a session without this workflow is never touched", async () => {
    const t = setup();
    await t.hooks.event(idle("other"));
    expect(t.prompts).toHaveLength(0);
  });

  test("plan stage before any plan is recorded is resumed", async () => {
    const t = setup();
    t.start("s", "plan");
    await t.hooks.event(idle("s"));
    expect(t.prompts).toHaveLength(1);
  });

  test("a recorded plan waits for the user: no resume, even after the user replied (approval stays human)", async () => {
    const t = setup();
    const s = t.start("s", "plan");
    s.planAt = 100;
    await t.hooks.event(idle("s"));
    s.userRepliedAt = 200;
    await t.hooks.event(idle("s"));
    expect(t.prompts).toHaveLength(0);
  });

  describe("a tool call printed as text (never ran) is resumed even where a person would otherwise have to act", () => {
    // What DeepSeek printed in on-stk-ord after a rejection; OpenCode took it as the final answer.
    const DSML = '\n\n<｜DSML｜ calls>\n<｜DSML｜ invoke name="f_fake_stage">\n<｜DSML｜ parameter name="stage" string="true">plan</｜DSML｜ parameter>\n</｜DSML｜ invoke>\n</｜DSML｜ calls>';
    const lastText = (text: string) => () => ({ data: [{ info: { role: "assistant" }, parts: [{ type: "text", text }] }] });

    test("after a rejection said END YOUR TURN, with the plan recorded and replied to", async () => {
      const t = setup({ messages: lastText(DSML) });
      const s = t.start("s", "plan");
      s.planAt = 100;
      s.userRepliedAt = 200;
      t.tool("s", "Rejected: required input is missing. Ask the user and END YOUR TURN.");
      await t.hooks.event(idle("s"));
      expect(t.prompts).toHaveLength(1);
      expect(t.prompts[0]!.text).toContain("printed as text");
      expect(t.prompts[0]!.text).toContain("GUIDE(plan)");
    });

    test("other markups: <invoke name=, <tool_call>, <function_calls>", async () => {
      for (const text of ['<invoke name="x">', "<tool_call>{}</tool_call>", "<function_calls>"]) {
        const t = setup({ messages: lastText(text) });
        const s = t.start("s", "plan");
        s.planAt = 100;
        await t.hooks.event(idle("s"));
        expect(t.prompts).toHaveLength(1);
      }
    });

    test("a broken call again after the resume is resumed again, up to the cap", async () => {
      const t = setup({ messages: lastText(DSML) });
      t.start("s", "plan").planAt = 100;
      for (let i = 1; i <= MAX_IDLE_RESUMES + 1; i++) {
        await t.hooks.event(idle("s"));
        await t.hooks.event(userMsg("s", `resume-${i}`));
      }
      expect(t.prompts).toHaveLength(MAX_IDLE_RESUMES);
    });

    test("plain text (a question to the user) keeps the recorded plan waiting", async () => {
      const t = setup({ messages: lastText("계획을 승인하시겠습니까?") });
      t.start("s", "plan").planAt = 100;
      await t.hooks.event(idle("s"));
      expect(t.prompts).toHaveLength(0);
    });

    test("ESC still wins", async () => {
      const t = setup({ messages: () => ({ data: [{ info: { role: "assistant", error: { name: "MessageAbortedError" } }, parts: [{ type: "text", text: DSML }] }] }) });
      t.start("s");
      await t.hooks.event(idle("s"));
      expect(t.prompts).toHaveLength(0);
    });
  });

  test("ESC abort (session.error MessageAbortedError) blocks resume until the user writes", async () => {
    const t = setup();
    t.start("s");
    await t.hooks.event(sessionError("s", "MessageAbortedError"));
    await t.hooks.event(idle("s"));
    expect(t.prompts).toHaveLength(0);
    await t.hooks.event(userMsg("s", "u1"));
    await t.hooks.event(idle("s"));
    expect(t.prompts).toHaveLength(1);
  });

  test("ESC abort seen on the assistant message blocks resume", async () => {
    const t = setup();
    t.start("s");
    await t.hooks.event(assistantAborted("s"));
    await t.hooks.event(idle("s"));
    expect(t.prompts).toHaveLength(0);
  });

  test("other provider errors (e.g. output length) are resumed", async () => {
    const t = setup();
    t.start("s");
    await t.hooks.event(sessionError("s", "MessageOutputLengthError"));
    await t.hooks.event(idle("s"));
    expect(t.prompts).toHaveLength(1);
  });

  test("last assistant message aborted (read back) blocks resume", async () => {
    const t = setup({ messages: () => ({ data: [{ info: { role: "assistant", error: { name: "MessageAbortedError" } }, parts: [] }] }) });
    t.start("s");
    await t.hooks.event(idle("s"));
    expect(t.prompts).toHaveLength(0);
  });

  test("messages unreadable → no blind resume", async () => {
    const t = setup({ messages: () => { throw new Error("down"); } });
    t.start("s");
    await t.hooks.event(idle("s"));
    expect(t.prompts).toHaveLength(0);
  });

  test("plugin abort of a looping turn blocks resume", async () => {
    const t = setup();
    t.start("s");
    t.abortOnNextGate();
    t.hooks.stopIfLooping("s");
    expect(t.aborts).toEqual(["s"]);
    await t.hooks.event(idle("s"));
    expect(t.prompts).toHaveLength(0);
  });

  test(`the same rejected call ${MAX_REPEATED_REJECTIONS} times in a row aborts the turn`, async () => {
    const t = setup();
    t.start("s", "plan");
    const call = (args: Record<string, unknown>, output = "Rejected: submit the plan as `note` first.") =>
      t.hooks.toolAfter("f_stage", "s", {}, output, args);
    for (let i = 1; i < MAX_REPEATED_REJECTIONS; i++) call({ stage: "plan", user_approved: false });
    for (let i = 1; i < MAX_REPEATED_REJECTIONS; i++) call({ stage: "plan" }); // different args restart the count
    call({ stage: "plan" }, "Plan recorded."); // an accepted call restarts it too
    for (let i = 1; i < MAX_REPEATED_REJECTIONS; i++) call({ stage: "plan" });
    expect(t.aborts).toEqual([]);
    call({ stage: "plan" });
    expect(t.aborts).toEqual(["s"]);
  });

  describe("a looping turn the plugin stopped is resumed once with the rejection, then left stopped", () => {
    const loop = (t: ReturnType<typeof setup>, output = "Rejected: the plan inputs are incomplete.\n- layout: required") => {
      for (let i = 0; i < MAX_REJECTION_STREAK; i++) t.hooks.toolAfter("f_stage", "s", {}, output, { stage: "plan", n: i });
    };

    test(`${MAX_REJECTION_STREAK} rejections of the same tool in a row abort even when the args differ (on-stk-ord loop)`, async () => {
      const t = setup();
      t.start("s", "plan");
      for (let i = 0; i < MAX_REJECTION_STREAK - 1; i++) t.hooks.toolAfter("f_stage", "s", {}, `Rejected: ${i % 2 ? "a" : "b"}`, { n: i });
      expect(t.aborts).toEqual([]);
      t.hooks.toolAfter("f_stage", "s", {}, "Rejected: a", { n: 99 });
      expect(t.aborts).toEqual(["s"]);
    });

    test("the stopped turn is resumed with the last rejection and the stage guide", async () => {
      const t = setup();
      t.start("s", "plan");
      loop(t);
      await t.hooks.event(assistantAborted("s"));
      await t.hooks.event(idle("s"));
      expect(t.prompts).toHaveLength(1);
      expect(t.prompts[0]!.text).toContain("- layout: required");
      expect(t.prompts[0]!.text).toContain("GUIDE(plan)");
    });

    test(`after ${MAX_LOOP_RECOVERIES} recovery a new loop stays stopped until the user writes`, async () => {
      const t = setup();
      t.start("s", "plan");
      loop(t);
      await t.hooks.event(idle("s"));
      await t.hooks.event(userMsg("s", "resume-1")); // our own recovery prompt
      loop(t);
      await t.hooks.event(idle("s"));
      expect(t.prompts).toHaveLength(MAX_LOOP_RECOVERIES);
      await t.hooks.event(userMsg("s", "u2"));
      loop(t);
      await t.hooks.event(idle("s"));
      expect(t.prompts).toHaveLength(MAX_LOOP_RECOVERIES + 1);
    });

    test("a loop on a plan that waits for the user is not resumed (approval stays human)", async () => {
      const t = setup();
      t.start("s", "plan");
      for (let i = 0; i < MAX_REPEATED_REJECTIONS; i++) t.hooks.toolAfter("f_stage", "s", {}, "Rejected: the plan is recorded and the user has not replied yet. Do not call any tool. END YOUR TURN now.", {});
      expect(t.aborts).toEqual(["s"]);
      await t.hooks.event(idle("s"));
      expect(t.prompts).toHaveLength(0);
    });
  });

  test("a tool result saying END YOUR TURN waits for the user; a later tool call clears it", async () => {
    const t = setup();
    t.start("s");
    t.tool("s", "Build failed on the network. Tell the user what failed and END YOUR TURN.");
    await t.hooks.event(idle("s"));
    expect(t.prompts).toHaveLength(0);
    t.tool("s", "ok");
    await t.hooks.event(idle("s"));
    expect(t.prompts).toHaveLength(1);
  });

  test("a resume that brings no tool call is not repeated (the model is deliberately waiting)", async () => {
    const t = setup();
    t.start("s");
    await t.hooks.event(idle("s"));
    await t.hooks.event(userMsg("s", "resume-1"));
    await t.hooks.event(idle("s"));
    expect(t.prompts).toHaveLength(1);
  });

  test(`progressing resumes stop at ${MAX_IDLE_RESUMES}; a real user message resets the count`, async () => {
    const t = setup();
    t.start("s");
    for (let i = 1; i <= MAX_IDLE_RESUMES + 2; i++) {
      const before = t.prompts.length;
      await t.hooks.event(idle("s"));
      if (t.prompts.length > before) await t.hooks.event(userMsg("s", `resume-${i}`));
      t.tool("s");
    }
    expect(t.prompts).toHaveLength(MAX_IDLE_RESUMES);
    expect(t.prompts.at(-1)!.text).toContain(`Auto-resume ${MAX_IDLE_RESUMES}/${MAX_IDLE_RESUMES}`);
    await t.hooks.event(userMsg("s", "real"));
    await t.hooks.event(idle("s"));
    expect(t.prompts).toHaveLength(MAX_IDLE_RESUMES + 1);
    expect(t.prompts.at(-1)!.text).toContain(`Auto-resume 1/${MAX_IDLE_RESUMES}`);
  });

  test("our resume prompt is not a user reply and does not reset the count", async () => {
    const t = setup();
    t.start("s");
    await t.hooks.event(idle("s"));
    await t.hooks.event(userMsg("s", "resume-1", 111));
    await t.hooks.event(userMsg("s", "resume-1", 111)); // later update of the same message
    expect(t.replies).toEqual([]);
    t.tool("s");
    await t.hooks.event(idle("s"));
    expect(t.prompts.at(-1)!.text).toContain(`Auto-resume 2/${MAX_IDLE_RESUMES}`);
    await t.hooks.event(userMsg("s", "resume-2", 112));
    await t.hooks.event(userMsg("s", "real", 222));
    expect(t.replies).toEqual([222]);
  });

  test("a stage change resets the count", async () => {
    const t = setup();
    const s = t.start("s", "execute");
    for (let i = 1; i <= MAX_IDLE_RESUMES; i++) {
      await t.hooks.event(idle("s"));
      await t.hooks.event(userMsg("s", `r${i}`));
      t.tool("s");
    }
    await t.hooks.event(idle("s"));
    expect(t.prompts).toHaveLength(MAX_IDLE_RESUMES);
    s.stage = "verify";
    await t.hooks.event(idle("s"));
    expect(t.prompts).toHaveLength(MAX_IDLE_RESUMES + 1);
    expect(t.prompts.at(-1)!.text).toContain('stage "verify"');
  });

  test("the final stage is never resumed", async () => {
    const t = setup({ finalStage: "report" });
    t.start("s", "report");
    await t.hooks.event(idle("s"));
    expect(t.prompts).toHaveLength(0);
  });

  test("another slash command turns it off for a kept session; restarting the command turns it back on", async () => {
    const t = setup({ keepOnOtherCommand: true });
    t.start("s");
    await t.hooks.commandBefore({ command: "f-review", sessionID: "s", arguments: "" }, { parts: [] });
    await t.hooks.event(idle("s"));
    expect(t.prompts).toHaveLength(0);
    t.start("s");
    await t.hooks.event(idle("s"));
    expect(t.prompts).toHaveLength(1);
  });

  test("a failing promptAsync is logged, not thrown", async () => {
    const t = setup({ promptFails: true });
    t.start("s");
    const err = console.error;
    console.error = () => {};
    try {
      await t.hooks.event(idle("s"));
    } finally {
      console.error = err;
    }
    expect(t.prompts).toHaveLength(0);
  });
});

describe("workflow idle watchdog through the plugin", () => {
  async function plugin() {
    const prompts: string[] = [];
    const aborts: string[] = [];
    const hooks = await OpenCodeAdapter({
      directory: "/tmp",
      client: {
        session: {
          abort: async (req: { path: { id: string } }) => (aborts.push(req.path.id), { data: true }),
          messages: async () => ({ data: [] }),
          promptAsync: async (req: { body: { parts: Array<{ text: string }> } }) => {
            prompts.push(req.body.parts.map((p) => p.text).join(""));
            return { data: true };
          },
        },
      },
    } as unknown as PluginInput);
    const command = (hooks as unknown as Record<string, (i: unknown, o: unknown) => Promise<void>>)["command.execute.before"];
    return { hooks, prompts, aborts, command };
  }

  test("/f-unit-test-code resumed in plan stage before the plan, exactly one prompt from one module", async () => {
    const { hooks, prompts, command } = await plugin();
    await command({ command: "f-unit-test-code", sessionID: "p1", arguments: "--files A.java" }, { parts: [] });
    await hooks.event!(idle("p1"));
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain("/f-unit-test-code");
    expect(prompts[0]).toContain('stage "plan"');
  });

  test("/f-pb-daemon-code is resumed mid-stage, but not after a tool result said END YOUR TURN", async () => {
    const { hooks, prompts, command } = await plugin();
    await command({ command: "f-pb-daemon-code", sessionID: "p3", arguments: "SONAS003" }, { parts: [] });
    await hooks.event!(idle("p3"));
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain("/f-pb-daemon-code");
    // A tool call after the resume counts as progress, so only END YOUR TURN can hold the next resume.
    await hooks["tool.execute.before"]!({ tool: "read", sessionID: "p3", callID: "c" } as never, { args: {} } as never);
    await hooks["tool.execute.after"]!({ tool: "read", sessionID: "p3", callID: "c" } as never, { title: "", output: "Rejected: ... END YOUR TURN.", metadata: {} } as never);
    await hooks.event!(idle("p3"));
    expect(prompts).toHaveLength(1);
  });

  test("/f-pb-daemon-code: a plan call without `note` repeated is aborted, then resumed once with the rejection (real stage tool)", async () => {
    const { hooks, aborts, prompts, command } = await plugin();
    await command({ command: "f-pb-daemon-code", sessionID: "p4", arguments: "SONAQ402" }, { parts: [] });
    const stage = (hooks as unknown as { tool: Record<string, { execute: (a: unknown, c: unknown) => Promise<string> }> }).tool.f_pb_fixed_daemon_code_stage;
    for (let i = 0; i < MAX_REPEATED_REJECTIONS; i++) {
      const args = { stage: "plan", user_approved: false };
      const out = await stage.execute(args, { sessionID: "p4" });
      expect(out).toContain("Rejected");
      await hooks["tool.execute.after"]!({ tool: "f_pb_fixed_daemon_code_stage", sessionID: "p4", callID: `c${i}`, args } as never, { title: "", output: out, metadata: {} } as never);
    }
    expect(aborts).toEqual(["p4"]);
    await hooks.event!(idle("p4"));
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain("Rejected");
  });

  test("/f-unittest-analysis is resumed in plan but not in its final report stage", async () => {
    const { hooks, prompts, command } = await plugin();
    await command({ command: "f-unittest-analysis", sessionID: "p2", arguments: "" }, { parts: [] });
    await hooks.event!(idle("p2"));
    expect(prompts).toHaveLength(1);
    const wf = await import("../../../core/f-unittest-analysis/workflow");
    wf.getSession("p2")!.stage = "report";
    await hooks.event!(idle("p2"));
    expect(prompts).toHaveLength(1);
  });
});
