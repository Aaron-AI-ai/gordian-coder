/**
 * Write-time rule check: stop an edit/write whose new text breaks a project
 * rule, and hand the model just that rule.
 *
 * Rules are the project's `.fico/rules/*.md` files that f-review already
 * reads. A rule opts in with one or more regexes in its frontmatter:
 *
 *   ---
 *   globs: "*.java"
 *   condition:
 *     - 'System\.out\.print'
 *     - 'printStackTrace\('
 *   ---
 *   Use the @Slf4j logger instead of System.out.
 *
 * `condition` is either one value or a `-` list. Write regexes in single
 * quotes: only the outer quotes are removed, backslashes stay literal.
 * Rules without a condition stay review-only, and with no such rule at all
 * this guard does nothing.
 *
 * It runs in tool.execute.before, so a block throws and the file is untouched.
 * A rule blocks the same session up to `ruleBlockLimit` times (default 3) with
 * wording that gets firmer; after that the write goes through with a warning,
 * so a false positive or a stubborn model cannot wedge the session. A bash
 * command that writes a guarded file (sed -i, redirect, tee, python...) would
 * skip the check, so it is sent back to edit/write under the same limit.
 * That detection is a heuristic over the command text, not a sandbox.
 *
 * It only reads the text being written, never the whole file, and it never
 * fails the tool call because of its own errors.
 */

import { readFileSync } from "node:fs";
import { basename, isAbsolute, join, relative, resolve } from "node:path";
import { loadConfig } from "./review/config";
import { FRONTMATTER, parseRule, ruleFiles, rulesDirsOf } from "./review/evidence/rubric";

export const DEFAULT_BLOCK_LIMIT = 3;
const MAX_RULE_CHARS = 1_500;
// A write is checked in windows of this size, overlapping so a match that
// straddles a boundary is still seen: a regex that backtracks badly then costs
// a bounded amount per window, and nothing in a large write goes unchecked.
const WINDOW = 200_000;
const OVERLAP = 10_000;

function windows(text: string): string[] {
  if (text.length <= WINDOW) return [text];
  const out: string[] = [];
  for (let at = 0; ; at += WINDOW - OVERLAP) {
    out.push(text.slice(at, at + WINDOW));
    if (at + WINDOW >= text.length) return out;
  }
}

interface GuardRule {
  file: string;
  globs: string[];
  patterns: RegExp[];
  text: string;
}

const unquote = (v: string): string => v.trim().replace(/^(['"])([\s\S]*)\1$/, "$2");

/** The `condition` values of one rule's frontmatter: a single value or a `-` list. */
function conditionsOf(frontmatter: string): string[] {
  const lines = frontmatter.split(/\r?\n/);
  const at = lines.findIndex((l) => /^condition:/.test(l));
  if (at < 0) return [];
  const inline = lines[at]!.slice("condition:".length).trim();
  if (inline) return [unquote(inline)];
  const out: string[] = [];
  for (const l of lines.slice(at + 1)) {
    const item = /^\s*-\s+(.+)$/.exec(l);
    if (!item) break;
    out.push(unquote(item[1]!));
  }
  return out;
}

function compile(source: string): RegExp | undefined {
  try {
    return new RegExp(source, "m");
  } catch {
    return undefined;
  }
}

export function loadGuardRules(cwd: string): GuardRule[] {
  const out: GuardRule[] = [];
  for (const rel of rulesDirsOf(cwd)) {
    for (const f of ruleFiles(cwd, rel)) {
      try {
        const raw = readFileSync(join(cwd, rel, f), "utf8").replace(/^\uFEFF/, "");
        const fm = FRONTMATTER.exec(raw)?.[1];
        if (!fm) continue;
        const patterns = conditionsOf(fm).map(compile).filter((r): r is RegExp => r !== undefined);
        if (!patterns.length) continue;
        const parsed = parseRule(raw);
        out.push({ file: `${rel}/${f}`, globs: parsed.globs, patterns, text: parsed.content.slice(0, MAX_RULE_CHARS) });
      } catch {
        // an unreadable rule file is skipped, never fatal
      }
    }
  }
  return out;
}

/** No globs = every file; a glob without "/" matches the basename (same as renderExtraRules). */
function covers(rule: { globs: string[] }, relPath: string): boolean {
  return rule.globs.length === 0 || rule.globs.some((p) => new Bun.Glob(p).match(p.includes("/") ? relPath : basename(relPath)));
}

const matchesGlob = (globs: string[], token: string): boolean =>
  globs.some((p) => new Bun.Glob(p).match(p.includes("/") ? token : basename(token)));

/** Does this shell command write to a file the given globs cover? Heuristic. */
export function bashWritesGuarded(command: string, globs: string[]): boolean {
  const tokens = command.match(/[^\s"'<>|;&()=,]+/g) ?? [];
  if (!tokens.some((t) => matchesGlob(globs, t))) return false;
  const targets = [...command.matchAll(/(?<![0-9&])>>?\s*([^\s&|;)]+)/g)].map((m) => m[1]!);
  if (targets.some((t) => matchesGlob(globs, t))) return true;
  if (/\bsed\b/.test(command) && /\s(-[a-zA-Z]*i\b|--in-place)/.test(command)) return true;
  if (/\bperl\b/.test(command) && /\s-[a-zA-Z]*i/.test(command)) return true;
  if (/\bawk\b/.test(command) && /-i\s*inplace/.test(command)) return true;
  if (/\btee\b/.test(command)) return true;
  if (/\b(python3?|node|ruby|php|bun)\b/.test(command) && /write_text|write_bytes|writeFile|\.write\(|open\([^)]*,\s*['"][wa]/.test(command)) return true;
  if (/\b(cp|mv|install)\b/.test(command) && matchesGlob(globs, tokens[tokens.length - 1]!)) return true;
  if (/\bpatch\b|\bgit\s+apply\b/.test(command)) return true;
  return false;
}

const EDIT_TOOLS = new Set(["edit", "write", "multiedit"]);

/** The text an edit/write is about to put into the file. */
function newTexts(args: Record<string, unknown>): string[] {
  const out: string[] = [];
  for (const k of ["newString", "content"]) if (typeof args[k] === "string") out.push(args[k] as string);
  if (Array.isArray(args.edits)) {
    for (const e of args.edits) if (e && typeof (e as { newString?: unknown }).newString === "string") out.push((e as { newString: string }).newString);
  }
  return out;
}

const BASH_KEY = "\0bash";

export function createRuleGuard(directory: string) {
  const blocked = new Map<string, number>();
  const passedWith = new Map<string, string[]>();

  const limitOf = (): number => {
    const n = loadConfig(directory).ruleBlockLimit;
    return typeof n === "number" && n >= 0 ? Math.floor(n) : DEFAULT_BLOCK_LIMIT;
  };

  /** Count one block for `key`: the attempt number, or undefined once the limit is used up. */
  const block = (sessionId: string, key: string, limit: number): number | undefined => {
    const id = `${sessionId}\0${key}`;
    const n = blocked.get(id) ?? 0;
    if (n >= limit) return undefined;
    blocked.set(id, n + 1);
    return n + 1;
  };

  const wording = (n: number, limit: number): string =>
    n >= limit ? "Last warning: the next identical write goes through unchecked." : n > 1 ? "This is the same rule again. Change the content to follow it." : "Fix the content and write it again.";

  return {
    /** Throws to stop the tool call; returns normally to let it run. */
    before(sessionId: string, callId: string, tool: string, args: Record<string, unknown>): void {
      let rules: GuardRule[];
      let limit: number;
      try {
        rules = loadGuardRules(directory);
        if (!rules.length) return;
        limit = limitOf();
      } catch {
        return;
      }

      if (tool === "bash") {
        const command = typeof args.command === "string" ? args.command : "";
        // Only rules with globs: a rule for every file would flag any command that writes anything.
        if (!rules.some((r) => r.globs.length > 0 && bashWritesGuarded(command, r.globs))) return;
        const n = block(sessionId, BASH_KEY, limit);
        if (n === undefined) {
          passedWith.set(callId, ["bash write to a rule-guarded file was not checked against the rules"]);
          return;
        }
        throw new Error(
          `This command writes a file that has write-time rules, which would skip the rule check (attempt ${n}/${limit}). Use the edit or write tool for this change. ${wording(n, limit)}`
        );
      }

      if (!EDIT_TOOLS.has(tool)) return;
      const path = typeof args.filePath === "string" ? args.filePath : "";
      if (!path) return;
      const rel = relative(directory, isAbsolute(path) ? path : resolve(directory, path)).split("\\").join("/");
      const texts = newTexts(args).flatMap(windows);
      const hit = rules.filter((r) => covers(r, rel) && texts.some((t) => r.patterns.some((p) => p.test(t))));
      if (!hit.length) return;

      const stopped: string[] = [];
      const letThrough: string[] = [];
      for (const r of hit) {
        const n = block(sessionId, r.file, limit);
        if (n === undefined) letThrough.push(r.file);
        else stopped.push(`Rule ${r.file} (attempt ${n}/${limit}):\n${r.text}\n${wording(n, limit)}`);
      }
      if (stopped.length) throw new Error(`Nothing was written: the new content breaks a project rule.\n\n${stopped.join("\n\n")}`);
      passedWith.set(callId, letThrough.map((f) => `${f} may still be violated`));
    },

    /** A warning to append to the tool result when a write was let through. */
    after(callId: string, _tool: string): string | undefined {
      const notes = passedWith.get(callId);
      passedWith.delete(callId);
      return notes?.length ? `⚠️ Saved without the rule check (limit reached): ${notes.join("; ")}.` : undefined;
    },
  };
}
