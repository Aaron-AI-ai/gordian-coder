import { afterEach, describe, expect, test } from "bun:test";
import type { Hooks, PluginInput } from "@opencode-ai/plugin";
import { createModules } from "../modules";
import { createSqlByWikiModule } from "../sql-by-wiki";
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

  test("a search and an EXPLAIN in the session are recorded, writes are blocked", async () => {
    const m = createSqlByWikiModule(input);
    await m.commandBefore!({ command: wf.COMMAND_NAME, sessionID: SID, arguments: "x" }, { parts: [] });
    await m.tools[wf.SEARCH_TOOL]!.execute({ query: "x" }, { sessionID: SID } as never);
    const session = wf.getSession(SID)!;
    expect(session.found).toEqual(new Set());
    session.inputs = { db_id: "pg", dbms: "postgresql", tables: ["t"], query_types: ["select"] };
    m.toolAfter!("fico-mcp_explain_sql", SID, {}, '{"valid": true}', { db_id: "pg", sql: "SELECT 1" });
    expect(session.explained.get("SELECT 1")).toEqual({ state: "valid" });
    expect(() => m.toolBefore!("write", SID, { filePath: "x" })).toThrow();
  });
});
