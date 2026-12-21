/**
 * /f-build-fix wiring for the OpenCode plugin: one tool that builds, lists the
 * compile errors per file and re-checks, and the command that drives the loop.
 * Not a staged workflow — there is nothing to gate, the build is the judge.
 */

import type { PluginInput } from "@opencode-ai/plugin";
import { tool } from "@opencode-ai/plugin";
import { scanBuild } from "../../core/build-fix";
import type { OpenCodeModule } from "./modules";

const z = tool.schema;

export const BUILD_FIX_TOOL = "f_build_fix_scan";
export const BUILD_FIX_COMMAND_NAME = "f-build-fix";
export const BUILD_FIX_COMMAND_DESCRIPTION = "Fix Java compile errors: build, fix file by file, rebuild until clean";
export const BUILD_FIX_COMMAND_TEMPLATE = `Fix the project's compile errors. The build decides when you are done.

Free-form arguments: $ARGUMENTS

1. Call \`${BUILD_FIX_TOOL}\`. If the arguments name a module or a build command, pass a full command
   as \`command\`, starting with the build tool (for example \`./gradlew :on-stk-ord-online:compileJava\`,
   not just \`:on-stk-ord-online:compileJava\`). It runs the build and answers with the errors grouped
   by file, most errors first.
2. Fix the errors it lists. Read a file before you edit it; fix the cause (a missing import, a wrong
   type, a misspelled symbol), not the symptom. Never silence an error: no @SuppressWarnings, no
   deleting the code that fails, no edits to build files or dependencies. If an error points at a file
   that is not on the list, you may change that file too.
3. With 8 or more files and a subagent tool available, you may give disjoint groups of files to
   subagents. Each file belongs to exactly one of them.
4. Call \`${BUILD_FIX_TOOL}\` again. It rebuilds, so it is the check. Repeat until it says BUILD OK.
5. If it says there was no progress, the round limit was reached, or the build failed without compile
   errors (a dependency or configuration problem), stop and tell the user what remains and why.

Finish with a short list: the files you changed and what was wrong in each.`;

/** The command as a user's bash rule would be written ("./gradlew …") and as it
 * runs (the wrapper's absolute path); a rule on either form must apply. */
export function commandForms(argv: string[], cwd: string): string[] {
  const resolved = argv.join(" ");
  const prefix = cwd.endsWith("/") || cwd.endsWith("\\") ? cwd : `${cwd}${cwd.includes("\\") ? "\\" : "/"}`;
  if (!argv[0].startsWith(prefix)) return [resolved];
  const typed = [`./${argv[0].slice(prefix.length)}`, ...argv.slice(1)].join(" ");
  return [typed, resolved];
}

export function createBuildFixModule(input: PluginInput): OpenCodeModule {
  return {
    tools: {
      [BUILD_FIX_TOOL]: tool({
        description:
          "Build the project (Gradle or Maven, tests compiled but not run), parse the compile errors and return them grouped by file. Calling it again after fixing is the verification. Stops you when the same errors repeat.",
        args: {
          command: z
            .string()
            .optional()
            .describe(
              'Optional: one gradle/maven command instead of the default, e.g. "./gradlew :mod:compileJava --offline" or "./mvnw -pl mod -am test-compile". Compile tasks (compileJava, compileTestJava, classes, testClasses, clean) or modules and a few reporting flags only; init scripts, other project paths, -D properties and plugin goals are refused.'
            ),
        },
        execute: async (args, ctx) =>
          scanBuild(ctx.sessionID, input.directory, {
            command: args.command,
            // Running the build is running project code: it gets the user's bash policy.
            authorize: (argv) => {
              const forms = commandForms(argv, input.directory);
              return ctx.ask({ permission: "bash", patterns: forms, always: forms, metadata: {} });
            },
          }),
      }),
    },
    config: async (cfg) => {
      (cfg.command ??= {})[BUILD_FIX_COMMAND_NAME] ??= {
        description: BUILD_FIX_COMMAND_DESCRIPTION,
        template: BUILD_FIX_COMMAND_TEMPLATE,
      };
    },
  };
}
