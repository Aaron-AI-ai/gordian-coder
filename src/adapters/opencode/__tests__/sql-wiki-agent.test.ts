import { expect, test } from "bun:test";
import { UNIT_TOOL, WORKER_AGENT } from "../../../core/sql-wiki/units";
import { createSqlWikiModule } from "../sql-wiki";

test("the worker subagent is denied everything but the unit tool", async () => {
  const module = createSqlWikiModule({ directory: "/tmp", client: {} } as never);
  const cfg: Record<string, any> = {};
  await module.config!(cfg as never);
  const agent = cfg.agent[WORKER_AGENT];
  expect(agent.mode).toBe("subagent");
  expect(agent.permission).toEqual({ "*": "deny", [UNIT_TOOL]: "allow" });
  expect(agent.tools[UNIT_TOOL]).toBe(true);
  expect(Object.entries(agent.tools).filter(([name, on]) => on && name !== UNIT_TOOL)).toEqual([]);
  expect(Object.keys(module.tools)).toContain(UNIT_TOOL);
});
