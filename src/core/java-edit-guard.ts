/**
 * Warn right after a Java edit when it left the file unparseable.
 *
 * Why it exists: `edit` always answers "applied", so a dropped brace or
 * semicolon stays invisible until a later build. Local history shows this is
 * rare with strong models (1 of 1,093 Java edits), but it is a cheap guard
 * against small slips and against smaller or weaker models, so it was added
 * on purpose despite the low measured rate.
 *
 * Syntax only: a duplicate declaration or a missing symbol still parses and is
 * left to the compiler. It warns, never repairs, and stays quiet for a file
 * that was already broken before the edit.
 */

import { existsSync, readFileSync, statSync } from "node:fs";
import { basename, isAbsolute, resolve } from "node:path";
import { parse } from "java-parser";

const MAX_BYTES = 1_000_000;
const MAX_PENDING = 100;

/** Where the file stops parsing, or null when it parses. */
export function javaSyntaxProblem(src: string): string | null {
  try {
    parse(src);
    return null;
  } catch (e) {
    const line = /line: (\d+)/.exec(e instanceof Error ? e.message : "")?.[1];
    return line ? `near line ${line}` : "at the end of the file (an unclosed block or string)";
  }
}

const isEditTool = (tool: string): boolean => tool === "edit" || tool === "write";

export function createJavaEditGuard(directory: string) {
  // Per tool call: the edited file and whether it parsed before (absent counts as parsing).
  // `after` reads the path from here, so it needs nothing from the runtime's after-hook args.
  const pending = new Map<string, { path: string; parsedBefore: boolean }>();

  const pathOf = (args: Record<string, unknown>): string | undefined => {
    const p = args.filePath;
    if (typeof p !== "string" || !p.endsWith(".java")) return undefined;
    return isAbsolute(p) ? p : resolve(directory, p);
  };

  const read = (path: string): string | undefined => {
    try {
      if (!existsSync(path) || statSync(path).size > MAX_BYTES) return undefined;
      return readFileSync(path, "utf8");
    } catch {
      return undefined;
    }
  };

  return {
    before(callId: string, tool: string, args: Record<string, unknown>): void {
      if (!isEditTool(tool)) return;
      const path = pathOf(args);
      if (!path) return;
      const src = read(path);
      pending.set(callId, { path, parsedBefore: src === undefined ? true : javaSyntaxProblem(src) === null });
      if (pending.size > MAX_PENDING) pending.delete(pending.keys().next().value as string);
    },

    after(callId: string, tool: string): string | undefined {
      if (!isEditTool(tool)) return undefined;
      const before = pending.get(callId);
      pending.delete(callId);
      if (!before?.parsedBefore) return undefined;
      const { path } = before;
      const src = read(path);
      if (src === undefined) return undefined;
      const problem = javaSyntaxProblem(src);
      if (!problem) return undefined;
      return `⚠️ ${basename(path)} no longer parses as Java after this edit (it parsed before), ${problem}. Fix the syntax before building.`;
    },
  };
}
