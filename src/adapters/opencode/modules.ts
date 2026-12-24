/**
 * Feature-module registry for the OpenCode adapter.
 *
 * A module contributes tools and (optionally) a system-prompt transform.
 * To add a module: write its factory, then append it to `factories` below.
 * index.ts consumes the registry and never changes.
 */

import type { PluginInput, Hooks } from "@opencode-ai/plugin";
import type { tool } from "@opencode-ai/plugin";
import { createReviewModule } from "./review";
import { createLogModule } from "./log";
import { createPbOnlineModule } from "./pb-online";
import { createPbDaemonModule } from "./pb-daemon";
import { createPbBatchModule } from "./pb-batch";
import { createFUnitTestModule } from "./f-unit-test";
import { createFUnittestAnalysisModule } from "./f-unittest-analysis";
import { createSqlGenModule } from "./sql-gen";
import { createSqlByWikiModule } from "./sql-by-wiki";
import { createMapperGenModule } from "./mapper-gen";
import { createUtilsGuideModule } from "./utils-guide";
import { createGitWorkflowModule } from "./git-workflow";
import { createBuildFixModule } from "./build-fix";
import { createRuleAddModule } from "./rule-add";
import { createSqlWikiEnrichModule, createSqlWikiModule } from "./sql-wiki";

/** OpenCode's `command.execute.before` (raw slash-command arguments; `parts`
 * is what the model receives). Declared here because the pinned plugin SDK
 * predates it — the runtime has fired it since 1.1.x. */
export type CommandBeforeHook = (
  input: { command: string; sessionID: string; arguments: string },
  output: { parts: Array<{ type: string; text?: string }> }
) => Promise<void>;

/** Runs before every tool call; throw to reject the call. */
export type ToolGate = (tool: string, sessionID: string, args: Record<string, unknown>) => void;

/** Runs only after a tool succeeded; OpenCode skips it when the tool throws or is denied. */
export type ToolResultHook = (
  tool: string,
  sessionID: string,
  metadata: Record<string, unknown>,
  output: string,
  args?: Record<string, unknown>,
) => void;

export interface OpenCodeModule {
  tools: Record<string, ReturnType<typeof tool>>;
  systemTransform?: NonNullable<Hooks["experimental.chat.system.transform"]>;
  event?: NonNullable<Hooks["event"]>;
  /** Inject agents/commands into the OpenCode config (bundled definitions). */
  config?: NonNullable<Hooks["config"]>;
  commandBefore?: CommandBeforeHook;
  toolBefore?: ToolGate;
  toolAfter?: ToolResultHook;
}

/** Registered module factories — the single place to add a new module. */
const factories: Array<(input: PluginInput) => OpenCodeModule> = [
  createReviewModule,
  createLogModule,
  createPbOnlineModule,
  createPbDaemonModule,
  createPbBatchModule,
  createFUnitTestModule,
  createFUnittestAnalysisModule,
  createSqlGenModule,
  createMapperGenModule,
  createUtilsGuideModule,
  createGitWorkflowModule,
  createBuildFixModule,
  createRuleAddModule,
  createSqlWikiModule,
  createSqlWikiEnrichModule,
  createSqlByWikiModule,
];

export function createModules(input: PluginInput): OpenCodeModule[] {
  return factories.map((factory) => factory(input));
}
