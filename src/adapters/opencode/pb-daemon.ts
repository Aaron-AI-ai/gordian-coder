/**
 * /f-pb-daemon-code wiring for the OpenCode plugin. Every hook is a no-op unless
 * the session started this workflow.
 */

import type { PluginInput } from "@opencode-ai/plugin";
import { tool } from "@opencode-ai/plugin";
import * as wf from "../../core/pb-daemon/workflow";
import {
  COMMAND_NAME,
  KB_TOOL,
  KB_TOOL_DESCRIPTION,
  STAGE_TOOL,
  STAGE_TOOL_DESCRIPTION,
  completeStage,
  getSession,
  noteToolResult,
  type DaemonStageInput,
} from "../../core/pb-daemon/workflow";
import { kbSearch } from "../../core/kb/framework-kb";
import type { OpenCodeModule, ToolResultHook } from "./modules";
import { workflowHooks } from "./workflow-module";
import { COMMAND_NAME as MAPPER_COMMAND } from "../../core/mapper-gen/workflow";
import { COMMAND_NAME as GIT_COMMAND } from "../../core/git-workflow/workflow";
import { COMMAND_NAME as ONLINE_COMMAND } from "../../core/pb-online/workflow";
import { COMMAND_NAME as BATCH_COMMAND } from "../../core/pb-batch/workflow";

const z = tool.schema;

export function createPbDaemonModule(input: PluginInput): OpenCodeModule {
  // Both PB gates run on every tool call: starting one PB command ends the other's leftover session.
  const { stopIfLooping, toolAfter: idleToolAfter, ...hooks } = workflowHooks(input, wf, { keepOnOtherCommand: true, endOn: [ONLINE_COMMAND, MAPPER_COMMAND, BATCH_COMMAND, GIT_COMMAND] });
  const toolAfter: ToolResultHook = (toolName, sessionID, metadata, output, args) => {
    idleToolAfter(toolName, sessionID, metadata, output, args);
    noteToolResult(sessionID, toolName, metadata, output, args);
  };

  return {
    tools: {
      [STAGE_TOOL]: tool({
        description: STAGE_TOOL_DESCRIPTION,
        args: {
          stage: z.enum(["plan", "execute", "verify", "report"]).describe("The stage being finished"),
          note: z.string().optional().describe("plan: the plan. verify: findings per rule. report: the summary."),
          inputs: z
            .object({
              program_id: z.string().optional(),
              group_name: z.string().optional(),
              package_path: z.string().optional(),
              files: z.array(z.string()).optional().describe("The three files to create (project-relative)"),
            })
            .optional()
            .describe("plan only: the required inputs, submitted with the plan"),
          user_approved: z.boolean().optional().describe("plan only: true once the user has approved the plan"),
          result: z.enum(["pass", "fail"]).optional().describe("verify only"),
        },
        execute: async (args, ctx) => {
          const result = completeStage(ctx.sessionID, args as DaemonStageInput);
          stopIfLooping(ctx.sessionID);
          return result;
        },
      }),
      [KB_TOOL]: tool({
        description: KB_TOOL_DESCRIPTION,
        args: { query: z.string().min(1).describe("Keywords or identifiers, e.g. 'PBDaemonService' or 'FixedData'") },
        execute: async (args, ctx) => {
          const session = getSession(ctx.sessionID);
          return session ? kbSearch(session.cwd, args.query) : `No /${COMMAND_NAME} workflow is active in this session.`;
        },
      }),
    },
    ...hooks,
    toolAfter,
  };
}
