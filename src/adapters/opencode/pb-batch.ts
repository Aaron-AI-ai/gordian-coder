/**
 * /f-pb-batch-code wiring for the OpenCode plugin. Every hook is a no-op unless
 * the session started this workflow.
 */

import type { PluginInput } from "@opencode-ai/plugin";
import { tool } from "@opencode-ai/plugin";
import * as wf from "../../core/pb-batch/workflow";
import {
  COMMAND_NAME,
  KB_TOOL,
  KB_TOOL_DESCRIPTION,
  STAGE_TOOL,
  STAGE_TOOL_DESCRIPTION,
  completeStage,
  getSession,
  noteToolResult,
  type BatchStageInput,
} from "../../core/pb-batch/workflow";
import { BATCH_CASES, DATASOURCES } from "../../core/pb-batch/cases";
import { kbSearch } from "../../core/kb/framework-kb";
import type { OpenCodeModule, ToolResultHook } from "./modules";
import { workflowHooks } from "./workflow-module";
import { COMMAND_NAME as MAPPER_COMMAND } from "../../core/mapper-gen/workflow";
import { COMMAND_NAME as GIT_COMMAND } from "../../core/git-workflow/workflow";
import { COMMAND_NAME as ONLINE_COMMAND } from "../../core/pb-online/workflow";
import { COMMAND_NAME as DAEMON_COMMAND } from "../../core/pb-daemon/workflow";

const z = tool.schema;

export function createPbBatchModule(input: PluginInput): OpenCodeModule {
  // Every PB gate runs on every tool call: starting one PB command ends the others' leftover sessions.
  const { stopIfLooping, toolAfter: idleToolAfter, ...hooks } = workflowHooks(input, wf, { keepOnOtherCommand: true, endOn: [ONLINE_COMMAND, DAEMON_COMMAND, MAPPER_COMMAND, GIT_COMMAND] });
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
              job_name: z.string().optional().describe("Job class name ending with Job; only the user can give this"),
              case: z.enum(BATCH_CASES).optional(),
              parallel: z.boolean().optional().describe("Only for chunk cases whose writer is the DB"),
              package_path: z.string().optional().describe("Base package of the -batch module"),
              reader_query_id: z.string().optional().describe("{namespace}.{id} of the select (DB reader)"),
              writer_statement_id: z.string().optional().describe("{namespace}.{id} of the insert/update (DB writer)"),
              mapper_method: z.string().optional().describe("{Mapper interface FQN}.{method} (tasklet cases)"),
              db_dto: z.string().optional().describe("Fully qualified DB DTO class (chunk cases touching the DB)"),
              reader_datasource: z.enum(DATASOURCES).optional(),
              writer_datasource: z.enum(DATASOURCES).optional(),
              layout: z
                .object({
                  dto_name: z.string(),
                  format: z.enum(["csv", "fixed", "json"]),
                  source: z.string().optional().describe("The layout file it was read from, if any"),
                  has_header: z.boolean().optional(),
                  fields: z.array(
                    z.object({
                      name: z.string(),
                      java_type: z.string(),
                      description: z.string(),
                      length: z.number().optional().describe("Byte length, fixed-length files only"),
                    }),
                  ),
                })
                .optional()
                .describe("File layout DTO (cases with a file)"),
              files: z.array(z.string()).optional().describe("Every file to create (project-relative)"),
            })
            .optional()
            .describe("plan only: the required inputs, submitted with the plan"),
          user_approved: z.boolean().optional().describe("plan only: true once the user has approved the plan"),
          result: z.enum(["pass", "fail"]).optional().describe("verify only"),
        },
        execute: async (args, ctx) => {
          const result = completeStage(ctx.sessionID, args as BatchStageInput);
          stopIfLooping(ctx.sessionID);
          return result;
        },
      }),
      [KB_TOOL]: tool({
        description: KB_TOOL_DESCRIPTION,
        args: { query: z.string().min(1).describe("Keywords or identifiers, e.g. 'BaseChunk' or 'FixedDataFileReadTasklet'") },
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
