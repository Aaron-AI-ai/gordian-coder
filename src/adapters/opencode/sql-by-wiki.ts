/**
 * /f-sql-query-by-wiki wiring for the OpenCode plugin. The hooks are a no-op unless the session
 * started this workflow; the wiki search tool works in any session.
 */

import type { PluginInput } from "@opencode-ai/plugin";
import { tool } from "@opencode-ai/plugin";
import * as wf from "../../core/sql-by-wiki/workflow";
import type { SqlStageInput } from "../../core/sql-gen/engine";
import type { OpenCodeModule, ToolResultHook } from "./modules";
import { workflowHooks } from "./workflow-module";

const z = tool.schema;
const dbms = z.enum(["oracle", "postgresql"]);

export function createSqlByWikiModule(input: PluginInput): OpenCodeModule {
  const { stopIfLooping, toolAfter: idleToolAfter, ...hooks } = workflowHooks(input, wf);
  const toolAfter: ToolResultHook = (toolName, sessionID, metadata, output, args) => {
    idleToolAfter(toolName, sessionID, metadata, output, args);
    wf.noteToolResult(sessionID, toolName, metadata, output, args);
  };

  return {
    tools: {
      [wf.SEARCH_TOOL]: tool({
        description:
          "Find existing SQL of this project to follow, in the SQL wiki built by /f-sql-wiki. Returns the most similar SQL in full (text, writing points, tables) and more keys. Use it before writing SQL.",
        args: {
          query: z.string().describe("What the query should do, in Korean business words, e.g. '고객번호로 전체 계좌 조회'"),
          tables: z.array(z.string()).optional().describe("Tables it will use, when known"),
          dbms: dbms.optional(),
          query_type: z.enum(wf.QUERY_TYPES).optional(),
        },
        execute: async (args, ctx) => wf.search(ctx.sessionID, input.directory, args),
      }),
      [wf.STAGE_TOOL]: tool({
        description: wf.STAGE_TOOL_DESCRIPTION,
        args: {
          stage: z.enum(["plan", "generate", "verify", "report"]).describe("The stage being finished"),
          note: z.string().optional().describe("plan: the plan. verify: the findings. report: the summary."),
          inputs: z
            .object({
              db_id: z.string().optional(),
              dbms: dbms.optional(),
              tables: z.array(z.string()).optional().describe("Every table the queries use (schema already fetched)"),
              query_types: z.array(z.enum(wf.QUERY_TYPES)).optional(),
              references: z.array(z.string()).optional().describe(`Keys from ${wf.SEARCH_TOOL} the SQL follows, or ["none"]`),
            })
            .optional()
            .describe("plan only: the required inputs, submitted with the plan"),
          user_approved: z.boolean().optional().describe("plan only: true once the user has approved the plan"),
          result: z.enum(["pass", "fail"]).optional().describe("verify only"),
          sql: z.string().optional().describe("generate only: every SQL statement, separated by `;`"),
        },
        execute: async (args, ctx) => {
          const result = wf.completeStage(ctx.sessionID, args as SqlStageInput);
          stopIfLooping(ctx.sessionID);
          return result;
        },
      }),
    },
    ...hooks,
    toolAfter,
  };
}
