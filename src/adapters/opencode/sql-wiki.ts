/**
 * /f-sql-wiki and /f-sql-wiki-enrich wiring for the OpenCode plugin. Every hook is a no-op
 * unless the session started that workflow.
 */

import type { PluginInput, Hooks } from "@opencode-ai/plugin";
import { tool } from "@opencode-ai/plugin";
import * as wf from "../../core/sql-wiki/workflow";
import * as enrich from "../../core/sql-wiki/enrich";
import { RESULT_SHAPES } from "../../core/sql-wiki/docs";
import { UNIT_REJECT_LIMIT, UNIT_TOOL, WORKER_AGENT, unitCall, unitLooping } from "../../core/sql-wiki/units";
import type { OpenCodeModule } from "./modules";
import { workflowHooks } from "./workflow-module";

const z = tool.schema;

const stages = z.enum(["plan", "describe", "report"]).describe("The stage being finished");

const detail = {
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
  similar: z.array(z.string()).optional().describe("Keys of similar statements"),
};

const key = z.string().describe("Key of the statement");
const description = z.string().describe("One Korean sentence: what the query does");
const note = z.string().optional().describe("plan: the request in one line. report: the summary.");
const approved = z.boolean().optional().describe("plan only: true once the user has approved");
const self = z.boolean().optional().describe("describe only: do the units in this session (no task tool)");

export const WORKER_PERMISSION: Record<string, "allow" | "deny"> = { "*": "deny", [UNIT_TOOL]: "allow" };
const WORKER_TOOLS_OFF = Object.fromEntries(["write", "edit", "patch", "apply_patch", "multiedit", "bash", "task", "read", "grep", "glob", "list", "webfetch", "skill"].map((name) => [name, false]));

const WORKER_PROMPT = `You write descriptions for a SQL wiki. The prompt gives you a mode, a wiki folder and keys.
1. Call ${UNIT_TOOL} with that mode, wiki and keys: it returns the statements.
2. Call ${UNIT_TOOL} again with mode, wiki and docs, one item per key.
   mode describe: {key, description} where description is one Korean sentence saying what the query does.
   mode enrich: key, domain, category, category_name, result_shape, purpose, search_when and, when they apply, params, notes, warnings, caution, similar. Write Korean.
State only what the SQL, its comments or its callers show. Never write or edit a file and never run a command. Answer with one short line when saved.`;

export function createSqlWikiModule(input: PluginInput): OpenCodeModule {
  const { stopIfLooping, ...hooks } = workflowHooks(input, wf);
  const config: NonNullable<Hooks["config"]> = async (cfg) => {
    await hooks.config(cfg);
    (cfg.agent ??= {})[WORKER_AGENT] ??= {
      mode: "subagent",
      description: "Writes the descriptions of one unit of the SQL wiki (used by /f-sql-wiki and /f-sql-wiki-enrich).",
      prompt: WORKER_PROMPT,
      // The unit tool hands it everything. A worker that could see the other modules' tools ran a code review instead.
      permission: WORKER_PERMISSION,
      tools: { ...WORKER_TOOLS_OFF, [UNIT_TOOL]: true },
    };
  };

  return {
    tools: {
      [wf.STAGE_TOOL]: tool({
        description: wf.STAGE_TOOL_DESCRIPTION,
        args: {
          stage: stages,
          note,
          inputs: z
            .object({
              target: z.string().optional().describe("Project, module, folder or XML file; omit for the current project"),
              out_dir: z.string().optional().describe("Output folder, only when the user named one"),
              same_project: z.boolean().optional().describe("Only after the user confirmed the wiki folder of the same name is this project"),
            })
            .optional()
            .describe("plan only"),
          user_approved: approved,
          docs: z.array(z.object({ key, description })).optional().describe("describe only"),
          self,
        },
        execute: async (args, ctx) => {
          const result = wf.completeStage(ctx.sessionID, args as wf.SqlWikiStageInput);
          stopIfLooping(ctx.sessionID);
          return result;
        },
      }),
      [UNIT_TOOL]: tool({
        description: `For ${WORKER_AGENT} subagents only: read the statements of one unit (keys), or save their descriptions (docs), of an approved SQL wiki run.`,
        args: {
          mode: z.enum(["describe", "enrich"]),
          wiki: z.string(),
          keys: z.array(z.string()).optional(),
          docs: z
            .array(z.object({ key, description: description.optional(), ...Object.fromEntries(Object.entries(detail).map(([name, schema]) => [name, schema.optional()])) }))
            .optional(),
        },
        execute: async (args, ctx) => {
          const result = unitCall(args as Parameters<typeof unitCall>[0]);
          if (!unitLooping(ctx.sessionID, result)) return result;
          // A worker that repeats a refused call loops until its step limit; end its session instead.
          void input.client?.session.abort({ path: { id: ctx.sessionID } }).catch((err: unknown) => {
            console.error(`[gordian-coder] ${UNIT_TOOL} abort(${ctx.sessionID}) failed: ${err instanceof Error ? err.message : String(err)}`);
          });
          throw new Error(`${result}\nRefused ${UNIT_REJECT_LIMIT} times in a row: this worker is stopped.`);
        },
      }),
    },
    ...hooks,
    config,
  };
}

export function createSqlWikiEnrichModule(input: PluginInput): OpenCodeModule {
  const { stopIfLooping, ...hooks } = workflowHooks(input, enrich);

  return {
    tools: {
      [enrich.STAGE_TOOL]: tool({
        description: enrich.STAGE_TOOL_DESCRIPTION,
        args: {
          stage: stages,
          note,
          inputs: z
            .object({
              path: z.string().optional().describe("Folder or document inside the wiki; omit for the whole wiki"),
              wiki: z.string().optional().describe("Wiki folder, only when the user named one"),
            })
            .optional()
            .describe("plan only"),
          user_approved: approved,
          docs: z.array(z.object({ key, ...detail })).optional().describe("describe only"),
          self,
        },
        execute: async (args, ctx) => {
          const result = enrich.completeStage(ctx.sessionID, args as enrich.EnrichStageInput);
          stopIfLooping(ctx.sessionID);
          return result;
        },
      }),
    },
    ...hooks,
  };
}
