/**
 * f_rule_add: turn a repeated mistake into a project rule file.
 *
 * The model drafts the rule (text, globs, regexes) and gives examples of the
 * mistake and of correct code. The code checks the draft against those
 * examples, so a regex that misses the mistake or catches correct code is
 * sent back with the reason, and writes `.fico/rules/<name>.md` only when it
 * holds. The file is the same one f-review reads as a criterion and the
 * write-time guard enforces, so one rule works in both places.
 */

import { existsSync, lstatSync, mkdirSync, realpathSync, unlinkSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, sep } from "node:path";
import { ruleFiles, rulesDirsOf } from "../review/evidence/rubric";
import { loadGuardRules } from "../rule-guard";

export const MAX_TRIES = 3;
const MAX_TEXT = 1_500; // the write-time guard shows no more than this of a rule
const MAX_REGEX = 300;
const MAX_EXAMPLES = 20;
const MAX_EXAMPLE_CHARS = 2_000;
const SLOW_MS = 100;
const NAME = /^[a-z0-9][a-z0-9-]{0,59}$/;

export interface RuleDraft {
  name: string;
  text: string;
  globs: string[];
  conditions: string[];
  /** Snippets that break the rule: every one must be caught by a regex. */
  bad: string[];
  /** Snippets that follow it: none may be caught. */
  good: string[];
}

const tries = new Map<string, number>();
const MAX_TRACKED = 256;

export function resetRuleAdd(): void {
  tries.clear();
}

/** The rules folder as the readers see it (`join(cwd, dir)`), or null when it is
 * absolute, or ends up outside the project once symlinks are followed. A
 * folder that does not exist yet is judged by its nearest existing ancestor;
 * a dangling link counts as existing and is refused. */
function containedDir(cwd: string, dir: string): string | null {
  if (isAbsolute(dir)) return null;
  const target = join(cwd, dir);
  let p = target;
  for (;;) {
    try {
      lstatSync(p);
      break;
    } catch {
      if (dirname(p) === p) return null;
      p = dirname(p);
    }
  }
  try {
    const root = realpathSync(cwd);
    const real = realpathSync(p);
    return real === root || real.startsWith(root + sep) ? target : null;
  } catch {
    return null; // a dangling link, or a folder that cannot be resolved
  }
}

/** Plain words (no regex syntax but escaped punctuation) that start differently,
 * so no two branches can match the same text. */
function disjointWords(branches: string[]): boolean {
  const word = /^(?:[^\\.[\](){}*+?^$|]|\\[^A-Za-z0-9])+$/;
  if (!branches.every((b) => word.test(b))) return false;
  const firsts = branches.map((b) => (b[0] === "\\" ? b.slice(0, 2) : b[0]));
  return new Set(firsts).size === firsts.length;
}

/** A regex shape that can backtrack catastrophically: a quantified group whose
 * body repeats without bound or alternates overlapping branches. The regex
 * runs on every later write, so it is refused here rather than found slow there.
 * A heuristic, not a proof; it errs toward refusing. */
function backtrackRisk(src: string): string | undefined {
  const open: number[] = [];
  const unbounded = (s: string): boolean => /(^|[^\\])(\*|\+|\{\d+,\d*\})/.test(s.replace(/\\./g, "").replace(/\[(?:\\.|[^\]])*\]/g, "X"));
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (c === "\\") i++;
    else if (c === "[") {
      for (i++; i < src.length && src[i] !== "]"; i++) if (src[i] === "\\") i++;
    } else if (c === "(") open.push(i);
    else if (c === ")" && open.length) {
      const start = open.pop()!;
      if (!/^(\*|\+|\{)/.test(src.slice(i + 1, i + 2))) continue;
      const body = src.slice(start + 1, i).replace(/^\?[:=!]|^\?<[=!]/, "");
      const plain = body.replace(/\\./g, "E").replace(/\[(?:\\.|[^\]])*\]/g, "X");
      if (unbounded(body)) return "a repeated group that itself repeats (nested quantifiers)";
      if (/[^(]\?/.test(plain)) return "a repeated group with an optional part";
      if (body.includes("|") && !disjointWords(body.split("|"))) return "a repeated group with alternatives that are not distinct plain words";
    }
  }
  return undefined;
}

/** What is wrong with the draft, one sentence each; [] when it holds. */
function problemsOf(cwd: string, d: RuleDraft): string[] {
  const out: string[] = [];

  if (!NAME.test(d.name)) out.push("name must be lowercase letters, digits and hyphens, at most 60 characters, e.g. no-system-out");
  else {
    const taken = rulesDirsOf(cwd)
      .flatMap((rel) => ruleFiles(cwd, rel).map((f) => `${rel}/${f}`))
      .find((f) => basename(f) === `${d.name}.md`);
    if (taken) out.push(`a rule named "${d.name}" already exists (${taken}); it is never overwritten, pick another name`);
  }

  if (!d.text.trim()) out.push("text is empty: write the rule the model must follow");
  else if (d.text.length > MAX_TEXT) out.push(`text is ${d.text.length} characters; keep it under ${MAX_TEXT}`);

  if (!d.globs.length) out.push("globs: give at least one (a rule without globs would stop writes to every file)");
  for (const g of d.globs) if (!g.trim() || /["'\r\n`]/.test(g)) out.push(`glob ${JSON.stringify(g)} is empty or has a quote or a line break`);

  const regexes: RegExp[] = [];
  if (!d.conditions.length) out.push("condition: give at least one regex");
  for (const c of d.conditions) {
    if (/[\r\n]/.test(c)) out.push(`regex ${JSON.stringify(c)} must be one line`);
    else if (c.includes("'")) out.push(`regex ${JSON.stringify(c)} must not contain a single quote; write it as \\x27`);
    else if (c.length > MAX_REGEX) out.push(`regex ${JSON.stringify(c.slice(0, 40))}… is longer than ${MAX_REGEX} characters`);
    else {
      try {
        const re = new RegExp(c, "m");
        const risk = backtrackRisk(c);
        if (risk) out.push(`regex ${JSON.stringify(c)} can backtrack catastrophically (${risk}); it runs on every write, so rewrite it without nested repetition`);
        else if (re.test("")) out.push(`regex ${JSON.stringify(c)} matches the empty string, so it would match every write`);
        else regexes.push(re);
      } catch (e) {
        out.push(`regex ${JSON.stringify(c)} is not a valid regex: ${(e as Error).message}`);
      }
    }
  }

  if (!d.bad.length) out.push("bad_examples: give at least one snippet that breaks the rule, to check the regex against");
  if (!d.good.length) out.push("good_examples: give at least one snippet that follows the rule, to check the regex is not too broad");

  for (const [label, list] of [["bad_examples", d.bad], ["good_examples", d.good]] as const) {
    if (list.length > MAX_EXAMPLES) out.push(`${label}: at most ${MAX_EXAMPLES} snippets`);
    if (list.some((x) => x.length > MAX_EXAMPLE_CHARS)) out.push(`${label}: each snippet at most ${MAX_EXAMPLE_CHARS} characters`);
  }

  if (regexes.length === d.conditions.length && !out.some((p) => /snippet/.test(p))) {
    const started = performance.now();
    for (const b of d.bad) if (!regexes.some((r) => r.test(b))) out.push(`bad example not matched by any regex: ${JSON.stringify(b)}`);
    for (const g of d.good) {
      const hit = regexes.find((r) => r.test(g));
      if (hit) out.push(`good example matched by ${JSON.stringify(hit.source)}, the regex is too broad: ${JSON.stringify(g)}`);
    }
    if (performance.now() - started > SLOW_MS) out.push(`the regexes took over ${SLOW_MS} ms on the examples; they are too slow to run on every write`);
  }
  return out;
}

function render(d: RuleDraft): string {
  const cond =
    d.conditions.length === 1
      ? `condition: '${d.conditions[0]}'`
      : `condition:\n${d.conditions.map((c) => `  - '${c}'`).join("\n")}`;
  return `---\nglobs: "${d.globs.join(", ")}"\n${cond}\n---\n${d.text.trim()}\n`;
}

export type PreparedRule = { refusal: string } | { rel: string; content: string; save: () => string };

/** Check the draft. A refusal counts as an attempt; otherwise `save` writes it,
 * so the caller can ask for permission between the check and the write. */
export function prepareRule(sessionKey: string, cwd: string, draft: RuleDraft): PreparedRule {
  const fail = (problems: string[]): { refusal: string } => {
    const n = (tries.get(sessionKey) ?? 0) + 1;
    if (tries.size >= MAX_TRACKED && !tries.has(sessionKey)) tries.delete(tries.keys().next().value!);
    tries.set(sessionKey, n);
    const list = problems.map((p) => `- ${p}`).join("\n");
    return {
      refusal:
        n >= MAX_TRIES
          ? `Not saved (attempt ${n}/${MAX_TRIES}):\n${list}\n\nStop. Report to the user what you tried and why it was refused. Do not call f_rule_add again.`
          : `Not saved (attempt ${n}/${MAX_TRIES}):\n${list}\n\nFix these and call f_rule_add again.`,
    };
  };

  const dir = rulesDirsOf(cwd)[0]!;
  // About the setup, not the draft: another draft would hit the same wall, so it is not counted as an attempt.
  if (!containedDir(cwd, dir)) {
    return { refusal: `Not saved: the rules folder "${dir}" is outside the project (a rulesDir setting or a symlink points out). Do not retry; tell the user.` };
  }
  const problems = problemsOf(cwd, draft);
  if (problems.length) return fail(problems);

  const rel = `${dir}/${draft.name}.md`;
  const content = render(draft);
  return {
    rel,
    content,
    save: () => {
      // Checked again where it is written: the folder may have changed since the check.
      const outside = () => ({ refusal: `Not saved: the rules folder "${dir}" is outside the project. Do not retry; tell the user.` }).refusal;
      const target = containedDir(cwd, dir);
      if (!target) return outside();
      mkdirSync(target, { recursive: true });
      const made = containedDir(cwd, dir);
      if (!made) return outside();
      const path = join(made, `${draft.name}.md`);
      try {
        writeFileSync(path, content, { flag: "wx" }); // never overwrites, never follows a link at the file
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code === "EEXIST") return `Not saved: ${rel} already exists; it is never overwritten, pick another name.`;
        throw e;
      }

      // Read it back with the reader that will enforce it: a file the guard cannot
      // parse the way it was written is worse than no file.
      const loaded = loadGuardRules(cwd).find((r) => r.file === rel);
      if (!loaded || loaded.patterns.length !== draft.conditions.length || loaded.globs.join(",") !== draft.globs.join(",")) {
        if (existsSync(path)) unlinkSync(path);
        return (fail(["the saved file did not read back the way it was written (check the globs and regexes for characters that break the header)"]) as { refusal: string }).refusal;
      }

      tries.delete(sessionKey);
      return (
        `Saved ${rel}. From now on an edit or write to ${draft.globs.join(", ")} whose new text matches ` +
        `${draft.conditions.map((c) => `/${c}/`).join(" or ")} is stopped and shown this rule; f-review reads the same text as a review criterion.`
      );
    },
  };
}

export function addRule(sessionKey: string, cwd: string, draft: RuleDraft): string {
  const p = prepareRule(sessionKey, cwd, draft);
  return "refusal" in p ? p.refusal : p.save();
}
