/**
 * /f-sql-query-gen wiring for the OpenCode plugin. Every hook is a no-op unless
 * the session started this workflow.
 */

import type { PluginInput } from "@opencode-ai/plugin";
import { tool } from "@opencode-ai/plugin";
import * as wf from "../../core/sql-gen/workflow";
import { STAGE_TOOL, STAGE_TOOL_DESCRIPTION, completeStage, noteToolResult, type SqlStageInput } from "../../core/sql-gen/workflow";
import type { OpenCodeModule, ToolResultHook } from "./modules";
import { workflowHooks } from "./workflow-module";

const z = tool.schema;

export function createSqlGenModule(input: PluginInput): OpenCodeModule {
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
          stage: z.enum(["plan", "generate", "verify", "report"]).describe("The stage being finished"),
          note: z.string().optional().describe("plan: the plan. verify: findings per rule. report: the summary."),
          inputs: z
            .object({
              db_id: z.string().optional(),
              dbms: z.enum(["oracle", "postgresql"]).optional(),
              tables: z.array(z.string()).optional().describe("Every table the queries use (schema already fetched)"),
              query_types: z.array(z.enum(["select", "insert", "update", "delete"])).optional(),
            })
            .optional()
            .describe("plan only: the required inputs, submitted with the plan"),
          user_approved: z.boolean().optional().describe("plan only: true once the user has approved the plan"),
          result: z.enum(["pass", "fail"]).optional().describe("verify only"),
          sql: z.string().optional().describe("generate only: every SQL statement, separated by `;`"),
        },
        execute: async (args, ctx) => {
          const result = completeStage(ctx.sessionID, args as SqlStageInput);
          stopIfLooping(ctx.sessionID);
          return result;
        },
      }),
    },
    ...hooks,
    toolAfter,
  };
}
