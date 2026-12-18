/**
 * /f-sql-wiki wiring for the OpenCode plugin. Every hook is a no-op unless the
 * session started this workflow.
 */

import type { PluginInput } from "@opencode-ai/plugin";
import { tool } from "@opencode-ai/plugin";
import * as wf from "../../core/sql-wiki/workflow";
import { STAGE_TOOL, STAGE_TOOL_DESCRIPTION, completeStage, type SqlWikiStageInput } from "../../core/sql-wiki/workflow";
import { RESULT_SHAPES } from "../../core/sql-wiki/docs";
import type { OpenCodeModule } from "./modules";
import { workflowHooks } from "./workflow-module";

const z = tool.schema;

const named = z.object({ name: z.string(), description: z.string() });

export function createSqlWikiModule(input: PluginInput): OpenCodeModule {
  const { stopIfLooping, ...hooks } = workflowHooks(input, wf);

  return {
    tools: {
      [STAGE_TOOL]: tool({
        description: STAGE_TOOL_DESCRIPTION,
        args: {
          stage: z.enum(["plan", "describe", "report"]).describe("The stage being finished"),
          note: z.string().optional().describe("plan: the request in one line. report: the summary."),
          inputs: z
            .object({
              target: z.string().optional().describe("Project, module, folder or XML file; omit for the current project"),
              out_dir: z.string().optional().describe("Output folder, only when the user named one"),
            })
            .optional()
            .describe("plan only"),
          user_approved: z.boolean().optional().describe("plan only: true once the user has approved"),
          docs: z
            .array(
              z.object({
                key: z.string().describe("Key of the batch item"),
                description: z.string().describe("One sentence: what the query does"),
                domain: z.string().describe("Business domain folder name, e.g. od"),
                category: z.string().describe("Feature within the domain, e.g. ord"),
                category_name: z.string().describe("Its Korean name, e.g. 주문"),
                result_shape: z.enum(RESULT_SHAPES),
                purpose: z.string(),
                search_when: z.string().describe("The situation in which to reuse this query"),
                params: z.array(z.object({ name: z.string(), meaning: z.string() })).optional(),
                notes: z.array(z.string()).optional().describe("How the query is written, worth copying"),
                warnings: z.array(z.string()).optional(),
                caution: z.string().optional().describe("Why it should NOT be copied; omit for a good query"),
                patterns: z
                  .array(z.object({ name: z.string(), description: z.string().optional(), example: z.string().optional() }))
                  .optional()
                  .describe("Habits shared by several statements; reuse an existing name, never one per table or DBMS function"),
                similar: z.array(z.string()).optional().describe("Keys of similar statements"),
                tables: z.array(named).optional().describe("Korean name of each table, when the SQL shows it"),
              }),
            )
            .optional()
            .describe("describe only: one item per key of the batch"),
        },
        execute: async (args, ctx) => {
          const result = completeStage(ctx.sessionID, args as SqlWikiStageInput);
          stopIfLooping(ctx.sessionID);
          return result;
        },
      }),
    },
    ...hooks,
  };
}
