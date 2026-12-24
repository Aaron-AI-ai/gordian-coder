import { afterEach, describe, expect, test } from "bun:test";
import type { Hooks, PluginInput } from "@opencode-ai/plugin";
import { createModules } from "../modules";
import { createSqlByWikiModule, planInReply, planInputs, sqlInReply } from "../sql-by-wiki";
import * as wf from "../../../core/sql-by-wiki/workflow";

const SID = "ses-by-wiki";
const input = { directory: "/nonexistent" } as unknown as PluginInput;
afterEach(() => wf.endSession(SID));

describe("sql-by-wiki module", () => {
  test("is registered once, with its command, stage tool and search tool", async () => {
    const mods = createModules(input);
    for (const name of [wf.STAGE_TOOL, wf.SEARCH_TOOL]) expect(mods.filter((m) => name in m.tools)).toHaveLength(1);
    const cfg = {} as Parameters<NonNullable<Hooks["config"]>>[0];
    await createSqlByWikiModule(input).config!(cfg);
    expect(cfg.command!["f-sql-query-by-wiki"]!.template).toContain(wf.SEARCH_TOOL);
  });

  test("plan inputs are read flat, nested, or under a garbled name", () => {
    expect(planInputs({ stage: "plan", note: "p", user_approved: true })).toBeUndefined();
    expect(planInputs({ db_id: "pg", tables: ["t"] })).toEqual({ db_id: "pg", tables: ["t"] });
    expect(planInputs({ inputs: { db_id: "pg", query_types: [], "query_types明细": [], query_typesx: "select" } })).toEqual({ db_id: "pg", query_types: ["select"] });
  });

  test("a plan or SQL submitted without it is read from the model's last reply that has one", async () => {
    const say = (role: string, text: string) => ({ info: { role }, parts: [{ type: "text", text }] });
    const client = (...data: unknown[]) => ({ session: { messages: async () => ({ data }) } }) as never;
    const plan = "## 계획\n## 확인할 기준\n없음";
    expect(await planInReply(client(say("user", "x"), say("assistant", plan), say("assistant", "제출합니다")), SID)).toBe(plan);
    // Seen live: the user approved, and the model then submitted the plan it showed a turn earlier.
    expect(await planInReply(client(say("assistant", plan), say("user", "승인"), say("assistant", "네")), SID)).toBe(plan);
    expect(await planInReply(client(say("user", plan), say("assistant", "네")), SID)).toBeUndefined();
    expect(await planInReply({} as never, SID)).toBeUndefined();
    const sql = "SQL:\n```sql\nSELECT 1 FROM t WHERE 1=1;\n```\n```sql\nSELECT 2 FROM t WHERE 1=1\n```";
    expect(await sqlInReply(client(say("assistant", "```sql\nSELECT 0\n```"), say("assistant", sql), say("assistant", "제출")), SID)).toBe("SELECT 1 FROM t WHERE 1=1;\n\nSELECT 2 FROM t WHERE 1=1");
    expect(await sqlInReply(client(say("assistant", "없음")), SID)).toBeUndefined();
  });

  test("a search and an EXPLAIN in the session are recorded, writes are blocked", async () => {
    const m = createSqlByWikiModule(input);
    await m.commandBefore!({ command: wf.COMMAND_NAME, sessionID: SID, arguments: "x" }, { parts: [] });
    await m.tools[wf.SEARCH_TOOL]!.execute({ query: "x", dbms: "postgresql" }, { sessionID: SID } as never);
    const session = wf.getSession(SID)!;
    expect(session.found).toEqual(new Set());
    session.inputs = { db_id: "pg", dbms: "postgresql", tables: ["t"], query_types: ["select"] };
    m.toolAfter!("fico-mcp_explain_sql", SID, {}, '{"valid": true}', { db_id: "pg", sql: "SELECT 1" });
    expect(session.explained.get("SELECT 1")).toEqual({ state: "valid" });
    expect(() => m.toolBefore!("write", SID, { filePath: "x" })).toThrow();
  });
});
