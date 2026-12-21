/**
 * Review input contract + target collection.
 *
 * Builds the set of files to review from two optional inputs (commit /
 * files), then subtracts excludes:
 *
 *   targets = (commit diff) ∪ (files)  −  exclude
 *
 * If commit and files are BOTH empty, the commit defaults to the
 * latest commit (HEAD~1..HEAD).
 */

import { existsSync, readFileSync, statSync } from "node:fs";
import { basename, isAbsolute, join, relative } from "node:path";
import { z } from "zod";
import { loadConfig } from "../config";
import { afterRef, listFilesAt, readFileAt } from "../tools/read";
import { RUNS_DIR } from "./artifact";

export const CommitSpec = z.union([
  z.string(), // single ref ("HEAD", "<sha>") or range ("A..B")
  z.object({ from: z.string(), to: z.string().default("HEAD") }),
]);
export type CommitSpec = z.infer<typeof CommitSpec>;

export const ReviewInputSchema = z.object({
  commit: CommitSpec.optional(),
  files: z.array(z.string()).optional(),
  exclude: z.array(z.string()).optional(),
  output: z.string().optional(),
  requirementBackground: z.string().optional(),
  planGuidance: z.string().optional(),
  language: z.string().optional(),
});
export type ReviewInput = z.infer<typeof ReviewInputSchema>;

/**
 * Translate a commit spec into a `git diff` range, or null when there is no
 * commit to diff (files-only review).
 */
export function resolveDiffRange(
  commit: CommitSpec | undefined,
  hasFiles: boolean
): string | null {
  if (commit === undefined) return hasFiles ? null : "HEAD~1..HEAD";
  if (typeof commit === "object") return `${commit.from}..${commit.to ?? "HEAD"}`;
  if (commit.includes("..")) return commit;
  return `${commit}~1..${commit}`;
}

/**
 * Always-excluded paths, regardless of user config:
 *  - any path with a segment starting with "." (.gitignore, .github/, .idea/, …)
 *  - compiled class files (*.class)
 *
 * INTENTIONAL and non-overridable, including for explicitly-passed `files`:
 * collectTargets applies this before the user's exclude globs, so
 * `--files=.github/workflows/ci.yml` is silently dropped and CI/tool config
 * under a dot path is never reviewed. The rubric is a source-code checklist
 * (correctness / security / performance / maintainability / tests / framework), and the dot namespace is
 * dominated by editor state, VCS metadata, and build caches that produce noise.
 *
 * Reviewing CI workflows is a real need this deliberately does not serve. If it
 * becomes one, add an opt-in (e.g. `.f-review.json` "includeDotPaths") rather
 * than loosening this predicate — the noise it blocks is the reason it exists.
 */
export function isDefaultExcluded(path: string): boolean {
  if (path.split("/").some((seg) => seg.startsWith("."))) return true;
  if (path.endsWith(".class")) return true;
  return false;
}

/**
 * Generated or vendored files: lock files, minified bundles, source maps,
 * `node_modules`, a top-level `vendor/`, and the generated-sources folders of
 * build tools. Nobody wrote them, so a review of them is noise and tokens.
 *
 * Unlike the dot-path rule this one gives way to intent: a file named in
 * `--files` is reviewed, and `includeGenerated` in the config turns the rule
 * off. A directory or glob does not count as naming the file. `vendor` is only
 * matched at the project top, because `…/vendor/…` is also a plausible business
 * package name in application code.
 */
const GENERATED_FILES = new Set(["package-lock.json", "npm-shrinkwrap.json", "pnpm-lock.yaml", "go.sum"]);
export function isGeneratedPath(path: string): boolean {
  const name = basename(path);
  if (GENERATED_FILES.has(name)) return true;
  if (/\.(lock|lockb|lockfile)$/.test(name) || /\.min\.(js|mjs|css)$/.test(name) || name.endsWith(".map")) return true;
  if (/(^|\/)(node_modules|__generated__|generated-sources|generated-test-sources)(\/|$)/.test(path)) return true;
  if (/(^|\/)(build|target|out)\/generated[^/]*(\/|$)/.test(path)) return true;
  return path.startsWith("vendor/");
}

const GENERATED_NOTE_SHOWN = 5;
/** One line for the plan and the report: what was skipped and how to get it reviewed. */
export function generatedNote(files: string[], total: number = files.length): string {
  if (!total) return "";
  const more = total > Math.min(files.length, GENERATED_NOTE_SHOWN) ? `, … +${total - Math.min(files.length, GENERATED_NOTE_SHOWN)}` : "";
  return (
    `${total} generated file(s) were skipped (lock, minified, vendor, build/generated): ` +
    `${files.slice(0, GENERATED_NOTE_SHOWN).join(", ")}${more}. ` +
    `Name a file in --files to review it, or set "includeGenerated": true in .f-review.json.`
  );
}

/** Drop files matching any exclude glob.
 * A pattern without "/" matches by basename at any depth (gitignore-like),
 * because Bun.Glob's "*" does not cross "/" — so "*.test.ts" still excludes
 * "src/a.test.ts". Patterns containing "/" match against the full path. */
export function applyExclude(files: string[], patterns: string[]): string[] {
  if (patterns.length === 0) return files;
  const globs = patterns.map((p) => ({
    glob: new Bun.Glob(p),
    basenameOnly: !p.includes("/"),
  }));
  return files.filter(
    (f) => !globs.some((g) => g.glob.match(g.basenameOnly ? basename(f) : f))
  );
}

// ── git / fs helpers (subprocess; thin by design) ────────────────

function git(args: string[], cwd: string): string {
  // ponytail: shell out to git rather than depend on a git library
  // quotepath=false: emit non-ASCII paths (한글 등) raw instead of quoted
  // octal escapes, so diff headers / --name-only match our path strings.
  const proc = Bun.spawnSync(["git", "-c", "core.quotepath=false", ...args], { cwd });
  if (proc.exitCode !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${proc.stderr.toString().trim()}`);
  }
  return proc.stdout.toString();
}

/** Files changed in `range` under `cwd`, as cwd-relative paths. `--relative`
 * matters when cwd is below the git root: a root-relative name matches no
 * pathspec or `ref:./path` read from here, so the review saw empty files. */
export function gitDiffFiles(range: string, cwd: string = process.cwd()): string[] {
  return git(["diff", "--name-only", "--relative", range], cwd)
    .split("\n")
    .map((s) => s.trim())
    .filter(Boolean);
}

/** How many files `range` changed outside `cwd` — dropped by `--relative`, so
 * the run has to say so. 0 without a range or a readable repository. */
export function countOutsideCwd(range: string | null, cwd: string): number {
  if (!range) return 0;
  try {
    const all = git(["diff", "--name-only", range], cwd).split("\n").filter(Boolean);
    return all.length - gitDiffFiles(range, cwd).length;
  } catch {
    return 0;
  }
}

export function outsideNote(count: number): string {
  return (
    `Not part of this run: ${count} changed file(s) outside this folder. The files under review ` +
    `are unaffected, review them as usual; tell the user to run from the git root to cover the rest.`
  );
}

/** Diff-review targets with neither a diff nor readable content: a reviewer
 * would submit zero findings and the gate would pass on code nobody saw. */
export function unreadableTargets(range: string | null, targets: string[], cwd: string): string[] {
  if (!range) return [];
  const diffs = buildDiffMap(range, targets, cwd);
  return targets.filter((f) => !diffs[f] && readFileAt(cwd, afterRef(range), f) === null);
}

/** Split a `git diff` output into per-file chunks, keyed by the wanted paths. */
function parseDiffPerFile(full: string, want: Set<string>): Record<string, string> {
  const map: Record<string, string> = {};
  // Each file's diff starts with a "diff --git a/<path> b/<path>" header.
  for (const chunk of full.split(/(?=^diff --git )/m)) {
    const m = /^diff --git a\/.+? b\/(.+)$/m.exec(chunk);
    if (!m) continue;
    const path = m[1].trim();
    if (want.has(path)) map[path] = chunk.trim();
  }
  return map;
}

/** Pre-parse the review diff into a per-file snapshot (used by file_read_diff).
 * One `git diff` call, split per-file — not N spawns.
 * range given → diff of that commit range; range null (files mode) →
 * working tree (staged + unstaged) vs HEAD, so uncommitted local changes are
 * still shown as a diff. Safe on a non-git dir or a repo without HEAD ({}).
 * ponytail: targets passed as pathspec — fine up to thousands of files;
 * chunk the args if ARG_MAX ever bites. */
export function buildDiffMap(
  range: string | null,
  files: string[],
  cwd: string = process.cwd()
): Record<string, string> {
  try {
    return parseDiffPerFile(
      git(["diff", "--relative", range ?? "HEAD", "--", ...files], cwd),
      new Set(files)
    );
  } catch {
    return {};
  }
}

/**
 * A user-supplied path in git's repo-relative forward-slash form.
 *
 * An ABSOLUTE path must be rebased onto `cwd`: every consumer joins the target
 * against cwd (`readFileAt` → `join(cwd, path)`, `git show <ref>:<path>`,
 * evidence, judge), so an absolute target resolves to `<cwd>/<cwd>/…` and every
 * read returns "file not found" — the reviewer survives only because the model
 * happens to pass relative paths to file_read, while the judge reads the stored
 * target verbatim and scores 0 on a file it believes does not exist.
 *
 * A path outside the repo is left as-is: `relative()` would yield `../…`, which
 * matches no diff header and is silently dropped by isDefaultExcluded's leading
 * dot rule. Keeping it absolute fails the same way but visibly.
 */
function normalizeTarget(file: string, cwd: string): string {
  const path = file.replaceAll("\\", "/").replace(/^\.\//, "");
  if (!isAbsolute(path)) return path;
  const rel = relative(cwd, path).replaceAll("\\", "/");
  return rel && !rel.startsWith("../") ? rel : path;
}

/**
 * Resolve one user-supplied target to a real repository path.
 *
 * A caller that names a file rather than a path ("SONAQ002Service.java", or
 * "qry/service/SONAQ002Service.java") is doing the obvious thing, and an
 * orchestrator model does it constantly. Left unresolved the run is created
 * anyway and every downstream read misses, so the reviewer reports the file as
 * missing context instead of reviewing it — a silent, expensive no-op.
 *
 * Resolution is a path-suffix match, so ambiguity is fixed by naming one more
 * directory. Our own run artifacts are excluded: `reviews/<file>.java--<hash>.json`
 * shares the basename of the file it reviewed, and every past run would
 * otherwise make its own subject ambiguous.
 *
 * Throws on no match or several, naming the candidates — collectTargets's
 * callers turn that into text for the model.
 */
function resolveTargetPath(spec: string, cwd: string, ref: string | null): string {
  if (existsSync(join(cwd, spec)) && statSync(join(cwd, spec)).isFile()) return spec;

  const suffix = spec.startsWith("/") ? spec : `/${spec}`;
  const candidates = listFilesAt(cwd, ref).filter(
    (f) => !f.startsWith(`${RUNS_DIR}/`) && (f === spec || f.endsWith(suffix))
  );
  if (candidates.length === 1) return candidates[0]!;
  if (candidates.length === 0) {
    throw new Error(
      `no file matching "${spec}" in this repository — pass a repo-relative path`
    );
  }
  throw new Error(
    `"${spec}" matches ${candidates.length} files; name one of them (or add a parent directory):\n` +
      candidates.slice(0, 10).map((f) => `  - ${f}`).join("\n") +
      (candidates.length > 10 ? `\n  … and ${candidates.length - 10} more` : "")
  );
}

/**
 * Expand a `--files` entry that names many files — a directory, `.` for the
 * whole project, or a glob — into the repository files it covers. Returns
 * null for a plain path so the single-file resolver keeps handling those.
 *
 * Candidates come from the same listing resolveTargetPath searches
 * (tracked + untracked minus .gitignore in a git repo), so a directory and a
 * file name resolve against one view of the tree. The glob dialect is
 * Bun.Glob's, the one `exclude` already uses: `*` stays within a segment,
 * `**` crosses directories.
 */
function expandTargetSpec(spec: string, cwd: string, ref: string | null): string[] | null {
  const isGlob = /[*?[]/.test(spec);
  const dir = spec.replace(/\/+$/, "");
  const isDir =
    !isGlob &&
    (dir === "" || dir === "." || (existsSync(join(cwd, dir)) && statSync(join(cwd, dir)).isDirectory()));
  if (!isGlob && !isDir) return null;
  const files = listFilesAt(cwd, ref).filter((f) => !f.startsWith(`${RUNS_DIR}/`));
  if (isGlob) {
    const glob = new Bun.Glob(spec);
    return files.filter((f) => glob.match(f));
  }
  if (dir === "" || dir === ".") return files;
  return files.filter((f) => f.startsWith(`${dir}/`));
}

/** Build the deduped, exclude-filtered, sorted target file list. */
export async function collectTargets(
  input: ReviewInput,
  cwd: string = process.cwd()
): Promise<string[]> {
  return (await collectTargetsDetailed(input, cwd)).targets;
}

/** `collectTargets` plus the generated files it left out, for the run to report. */
export async function collectTargetsDetailed(
  input: ReviewInput,
  cwd: string = process.cwd()
): Promise<{ targets: string[]; generated: string[] }> {
  const set = new Set<string>();
  // Files named one by one; a directory or glob expansion does not count.
  const named = new Set<string>();
  const range = resolveDiffRange(input.commit, !!input.files?.length);

  if (range) for (const f of gitDiffFiles(range, cwd)) set.add(f);
  // Normalize user-supplied paths ("./x", backslashes, absolute) to git's
  // repo-relative forward-slash form, so they match diff headers and each other.
  // Resolve every named file to a real path, reporting ALL bad ones at once:
  // fixing them one plan call at a time is the worst version of this.
  if (input.files) {
    const problems: string[] = [];
    for (const f of input.files) {
      const spec = normalizeTarget(f, cwd);
      // A directory or glob stands for many files; an empty expansion is an
      // error like a missing file, reported together with the others.
      const expanded = expandTargetSpec(spec, cwd, afterRef(range));
      if (expanded) {
        if (!expanded.length) problems.push(`no file matching "${spec}" in this repository`);
        for (const path of expanded) set.add(path);
        continue;
      }
      try {
        const path = resolveTargetPath(spec, cwd, afterRef(range));
        set.add(path);
        named.add(path);
      } catch (err) {
        problems.push(err instanceof Error ? err.message : String(err));
      }
    }
    if (problems.length) throw new Error(problems.join("\n"));
  }

  const kept = [...set].filter((f) => !isDefaultExcluded(f));
  const config = loadConfig(cwd);
  const patterns = [...(config.exclude ?? []), ...(input.exclude ?? [])];
  const dropped: string[] = [];
  const reviewable = config.includeGenerated
    ? kept
    : kept.filter((f) => {
        if (named.has(f) || !isGeneratedPath(f)) return true;
        dropped.push(f);
        return false;
      });
  // A file the user's own exclude removes is not "skipped as generated".
  return { targets: applyExclude(reviewable, patterns).sort(), generated: applyExclude(dropped, patterns).sort() };
}
