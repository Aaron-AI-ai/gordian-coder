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

const FIELDS = ["db_id", "dbms", "tables", "query_types", "references"];
const filled = (v: unknown): boolean => (Array.isArray(v) ? v.length > 0 : v !== undefined && v !== null && v !== "");

/**
 * The plan's inputs out of the call. Seen live: a model nests them in `inputs` all the same, or
 * garbles a name past its end (`query_types明细`), so such a key counts when the real one is empty.
 */
export function planInputs(args: Record<string, unknown>): Record<string, unknown> | undefined {
  const nested = args.inputs !== null && typeof args.inputs === "object" ? (args.inputs as Record<string, unknown>) : {};
  const all = Object.entries({ ...nested, ...args });
  const found = FIELDS.flatMap((field) => {
    const hit = all.find(([k, v]) => k === field && filled(v)) ?? all.find(([k, v]) => k.startsWith(field) && filled(v));
    return hit ? [[field, field.endsWith("s") && field !== "dbms" && typeof hit[1] === "string" ? [hit[1]] : hit[1]]] : [];
  });
  return found.length ? Object.fromEntries(found) : undefined;
}

/** The model's reply texts of the session, oldest first. */
async function replies(client: PluginInput["client"], sessionID: string): Promise<string[]> {
  try {
    const messages = (await client.session.messages({ path: { id: sessionID } })).data ?? [];
    return messages.filter((m) => m.info.role === "assistant").flatMap((m) => m.parts.flatMap((p) => (p.type === "text" ? [p.text] : [])));
  } catch {
    return [];
  }
}

/**
 * The last plan the model wrote in a reply. Seen live: a model shows a long plan and then submits
 * it without the note, again and again, even after the user approved it in the next turn.
 */
export async function planInReply(client: PluginInput["client"], sessionID: string): Promise<string | undefined> {
  return (await replies(client, sessionID)).filter((t) => t.includes(wf.OPEN_POINTS)).at(-1);
}

/** The SQL blocks of the model's last reply that has any. Seen live: a model shows the SQL and calls generate without it. */
export async function sqlInReply(client: PluginInput["client"], sessionID: string): Promise<string | undefined> {
  const blocks = (await replies(client, sessionID)).map((t) => [...t.matchAll(/```sql\s*\n([\s\S]*?)```/gi)].map((m) => m[1]!.trim().replace(/;\s*$/, "")).filter(Boolean)).filter((b) => b.length);
  return blocks.at(-1)?.join(";\n\n");
}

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
          dbms: dbms.describe("Database the SQL is written for: SQL of this database comes first"),
          query_type: z.enum(wf.QUERY_TYPES).optional(),
        },
        execute: async (args, ctx) => wf.search(ctx.sessionID, input.directory, args),
      }),
      [wf.STAGE_TOOL]: tool({
        description: wf.STAGE_TOOL_DESCRIPTION,
        args: {
          stage: z.enum(["plan", "generate", "verify", "report"]).describe("The stage being finished"),
          note: z.string().optional().describe("plan: the plan. verify: the findings. report: the summary."),
          db_id: z.string().optional().describe("plan, with the note: database id"),
          dbms: dbms.optional().describe("plan, with the note"),
          tables: z.array(z.string()).optional().describe("plan, with the note: every table the queries use (schema already fetched)"),
          query_types: z.array(z.enum(wf.QUERY_TYPES)).optional().describe("plan, with the note"),
          references: z.array(z.string()).optional().describe(`plan, with the note: keys from ${wf.SEARCH_TOOL} the SQL follows, or ["none"]`),
          user_approved: z.boolean().optional().describe("plan only: true once the user has approved the recorded plan. Leave it out when submitting a plan."),
          result: z.enum(["pass", "fail"]).optional().describe("verify only"),
          sql: z.string().optional().describe("generate only: every SQL statement, separated by `;`"),
        },
        execute: async (args, ctx) => {
          const session = wf.getSession(ctx.sessionID);
          const unsubmitted = args.stage === "plan" && !args.note && session?.stage === "plan" && !session.plan;
          const note = unsubmitted ? await planInReply(input.client, ctx.sessionID) : args.note;
          const sql = args.stage === "generate" && !args.sql?.trim() && session?.stage === "generate" ? await sqlInReply(input.client, ctx.sessionID) : args.sql;
          const result = wf.completeStage(ctx.sessionID, { ...args, note, sql, inputs: planInputs(args) } as SqlStageInput);
          stopIfLooping(ctx.sessionID);
          return result;
        },
      }),
    },
    ...hooks,
    toolAfter,
  };
}
