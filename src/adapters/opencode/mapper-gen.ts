/**
 * /f-db-access-mapper-gen wiring for the OpenCode plugin. Every hook is a no-op unless
 * the session started this workflow.
 */

import type { PluginInput } from "@opencode-ai/plugin";
import { tool } from "@opencode-ai/plugin";
import * as wf from "../../core/mapper-gen/workflow";
import {
  COMMAND_NAME,
  DBMS,
  KB_TOOL,
  KB_TOOL_DESCRIPTION,
  STAGE_TOOL,
  STAGE_TOOL_DESCRIPTION,
  completeStage,
  getSession,
  noteToolResult,
  type MapperStageInput,
} from "../../core/mapper-gen/workflow";
import { QUERY_TYPES } from "../../core/mapper-gen/mapper-check";
import { kbSearch } from "../../core/kb/framework-kb";
import type { OpenCodeModule, ToolResultHook } from "./modules";
import { workflowHooks } from "./workflow-module";

const z = tool.schema;

export function createMapperGenModule(input: PluginInput): OpenCodeModule {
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
          stage: z.enum(["plan", "execute", "verify", "report"]).describe("The stage being finished"),
          note: z.string().optional().describe("plan: the plan. verify: findings per rule. report: the summary."),
          inputs: z
            .object({
              module: z.string().optional().describe("Module directory, e.g. xxx-online; ask the user when not given"),
              query_type: z.enum(QUERY_TYPES as [string, ...string[]]).optional(),
              method_name: z.string().optional(),
              mapper: z.string().optional().describe("Mapper interface name, e.g. OrderMapper"),
              package_path: z.string().optional().describe("Module base package"),
              dbms: z.enum(DBMS).optional(),
              files: z.array(z.string()).optional().describe("Every file to create or modify (project-relative)"),
            })
            .optional()
            .describe("plan only: the required inputs, submitted with the plan"),
          user_approved: z.boolean().optional().describe("plan only: true once the user has approved the plan"),
          result: z.enum(["pass", "fail"]).optional().describe("verify only"),
        },
        execute: async (args, ctx) => {
          const result = completeStage(ctx.sessionID, args as MapperStageInput);
          stopIfLooping(ctx.sessionID);
          return result;
        },
      }),
      [KB_TOOL]: tool({
        description: KB_TOOL_DESCRIPTION,
        args: { query: z.string().min(1).describe("Keywords or identifiers, e.g. 'PagingInfo' or 'Mapper'") },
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
