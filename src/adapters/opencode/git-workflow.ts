/**
 * /f-git-workflow wiring for the OpenCode plugin. Every hook is a no-op unless
 * the session started this workflow.
 */

import type { PluginInput } from "@opencode-ai/plugin";
import { tool } from "@opencode-ai/plugin";
import * as wf from "../../core/git-workflow/workflow";
import { ACTIONS, STAGE_TOOL, STAGE_TOOL_DESCRIPTION, completeStage, type GitStageInput } from "../../core/git-workflow/workflow";
import type { OpenCodeModule } from "./modules";
import { workflowHooks } from "./workflow-module";

const z = tool.schema;

export function createGitWorkflowModule(input: PluginInput): OpenCodeModule {
  const { stopIfLooping, ...hooks } = workflowHooks(input, wf);
  return {
    tools: {
      [STAGE_TOOL]: tool({
        description: STAGE_TOOL_DESCRIPTION,
        args: {
          stage: z.enum(["plan", "execute", "resolve", "verify"]).describe("The stage being finished"),
          note: z.string().optional().describe("plan: the plan. resolve: the resolution proposal for every conflicted file. verify: what you checked."),
          inputs: z
            .object({
              action: z.enum(ACTIONS).optional(),
              branch: z.string().optional().describe("Work branch, e.g. feature/add-order-paging"),
              base: z.string().optional().describe("start/sync/cleanup: base branch, e.g. develop or origin/develop"),
              message: z.string().optional().describe("commit: the full Korean commit message (subject, blank line, body)"),
            })
            .optional()
            .describe("plan only: submitted with the plan"),
          user_approved: z.boolean().optional().describe("plan/resolve: true once the user has approved"),
          result: z.enum(["pass", "fail"]).optional().describe("verify only"),
          abort: z.boolean().optional().describe("resolve, or execute of a sync with a merge in progress: true when the user wants to give up the merge"),
        },
        execute: async (args, ctx) => {
          const result = completeStage(ctx.sessionID, args as GitStageInput);
          stopIfLooping(ctx.sessionID);
          return result;
        },
      }),
    },
    ...hooks,
  };
}
