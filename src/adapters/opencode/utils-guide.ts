/**
 * /f-pb-fico-utils-guide wiring for the OpenCode plugin. Every hook is a no-op unless
 * the session started this workflow.
 */

import type { PluginInput } from "@opencode-ai/plugin";
import { tool } from "@opencode-ai/plugin";
import * as wf from "../../core/utils-guide/workflow";
import { STAGE_TOOL, STAGE_TOOL_DESCRIPTION, completeStage, noteToolResult, type UtilsGuideStageInput } from "../../core/utils-guide/workflow";
import type { OpenCodeModule, ToolResultHook } from "./modules";
import { workflowHooks } from "./workflow-module";

const z = tool.schema;

export function createUtilsGuideModule(input: PluginInput): OpenCodeModule {
  const { stopIfLooping, toolAfter: idleToolAfter, ...hooks } = workflowHooks(input, wf);
  const toolAfter: ToolResultHook = (toolName, sessionID, metadata, output, args) => {
    idleToolAfter(toolName, sessionID, metadata, output, args);
    noteToolResult(sessionID, toolName, metadata, output, args);
  };

  return {
    tools: {
      [STAGE_TOOL]: tool({
        description: STAGE_TOOL_DESCRIPTION,
        args: {
          stage: z.enum(["answer"]).describe("The stage being finished"),
          note: z.string().optional().describe("The answer shown to the user"),
          functions: z
            .array(z.object({ class: z.string().describe("Util class, e.g. DateUtils"), method: z.string().describe("Method name, e.g. getDaysBetween") }))
            .optional()
            .describe("Every FICO Util function the answer recommends; empty when no Util fits"),
        },
        execute: async (args, ctx) => {
          const result = completeStage(ctx.sessionID, args as UtilsGuideStageInput);
          stopIfLooping(ctx.sessionID);
          return result;
        },
      }),
    },
    ...hooks,
    toolAfter,
  };
}
