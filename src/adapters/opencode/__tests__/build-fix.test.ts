import { afterEach, describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Hooks, PluginInput } from "@opencode-ai/plugin";
import { BUILD_FIX_COMMAND_NAME, BUILD_FIX_TOOL, createBuildFixModule } from "../build-fix";
import { createModules } from "../modules";
import { resetBuildFix } from "../../../core/build-fix";

type Config = Parameters<NonNullable<Hooks["config"]>>[0];

const dirs: string[] = [];
afterEach(() => {
  resetBuildFix();
  while (dirs.length) rmSync(dirs.pop()!, { recursive: true, force: true });
});
const input = (directory: string) => ({ directory }) as unknown as PluginInput;

describe("build-fix module", () => {
  test("registers /f-build-fix, which drives f_build_fix_scan until BUILD OK", async () => {
    const cfg = {} as Config;
    await createBuildFixModule(input(process.cwd())).config!(cfg);
    const cmd = cfg.command![BUILD_FIX_COMMAND_NAME]!;
    expect(cmd.template).toContain(BUILD_FIX_TOOL);
    expect(cmd.template).toContain("$ARGUMENTS");
    expect(cmd.template).toMatch(/BUILD OK/);
    expect(cmd.template).toMatch(/no progress/i);
  });

  test("keeps a user-defined command of the same name", async () => {
    const cfg = { command: { [BUILD_FIX_COMMAND_NAME]: { template: "mine" } } } as Config;
    await createBuildFixModule(input(process.cwd())).config!(cfg);
    expect(cfg.command![BUILD_FIX_COMMAND_NAME]!.template).toBe("mine");
  });

  test("is in the registry", () => {
    const tools = Object.assign({}, ...createModules(input(process.cwd())).map((m) => m.tools));
    expect(Object.keys(tools)).toContain(BUILD_FIX_TOOL);
  });

  test("the tool runs a build in the project folder and returns the work list", async () => {
    const d = mkdtempSync(join(tmpdir(), "f-bfix-ad-"));
    dirs.push(d);
    writeFileSync(join(d, "build.gradle"), "");
    const sh = join(d, "gradlew");
    writeFileSync(
      sh,
      `#!/bin/sh\necho "${d}/src/A.java:7: error: cannot find symbol"\necho "  x"\necho "  ^"\necho "  symbol:   class Foo"\nexit 1\n`,
      { mode: 0o755 }
    );
    const t = createBuildFixModule(input(d)).tools[BUILD_FIX_TOOL]!;
    const asks: Array<{ permission: string; patterns: string[]; always: string[] }> = [];
    const ctx = { sessionID: "s", ask: async (a: { permission: string; patterns: string[]; always: string[] }) => void asks.push(a) };
    const out = await t.execute({}, ctx as never);
    expect(asks).toHaveLength(1);
    expect(asks[0].permission).toBe("bash");
    // the form a user's bash rule is written in, and the resolved one: a deny on either applies
    expect(asks[0].patterns).toContain("./gradlew compileJava compileTestJava --continue --console=plain -q");
    expect(asks[0].patterns).toContain(`${join(d, "gradlew")} compileJava compileTestJava --continue --console=plain -q`);
    expect(asks[0].always).toEqual(asks[0].patterns);
    expect(String(out)).toContain("1 error(s) in 1 file(s)");
    expect(String(out)).toContain("src/A.java");
    expect(String(out)).toContain("class Foo");
  });

  test("a command that is not a build tool is refused without running", async () => {
    const t = createBuildFixModule(input(process.cwd())).tools[BUILD_FIX_TOOL]!;
    const out = await t.execute({ command: "rm -rf /tmp/x" }, { sessionID: "s", ask: async () => {} } as never);
    expect(String(out)).toMatch(/Not run/);
  });

  test("the user's bash policy applies: a refused ask means the build does not run", async () => {
    const d = mkdtempSync(join(tmpdir(), "f-bfix-ad-"));
    dirs.push(d);
    writeFileSync(join(d, "build.gradle"), "");
    const marker = join(d, "ran");
    writeFileSync(join(d, "gradlew"), `#!/bin/sh\ntouch ${marker}\n`, { mode: 0o755 });
    const t = createBuildFixModule(input(d)).tools[BUILD_FIX_TOOL]!;
    const ctx = { sessionID: "s", ask: async () => { throw new Error("The user rejected permission"); } };
    const out = await t.execute({}, ctx as never);
    expect(String(out)).toMatch(/Not run/);
    expect(existsSync(marker)).toBe(false);
  });
});
