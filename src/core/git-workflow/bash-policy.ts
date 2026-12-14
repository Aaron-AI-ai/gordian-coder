/**
 * Which shell commands the /f-git-workflow model may run. An allowlist down to the options,
 * so anything unknown is refused: the plugin, not the model, runs worktree add/remove,
 * branch deletion and merge --abort.
 *
 * - read: inspection only (plan, resolve, verify)
 * - commit: add, commit
 * - sync: a plain fetch and a plain merge of the approved base, nothing else (a conflict needs approval first)
 * - resolved: after the user approved the resolution: add/rm of the conflicted files, commit, compile
 */

export type BashPolicy = "read" | "commit" | "sync" | "resolved";

export interface PolicyContext {
  /** sync: the only ref `git merge` may take. */
  base?: string;
  /** resolved: the only paths `git add`/`git rm` may take (relative to the worktree). */
  files?: string[];
}

const READ_SUBCOMMANDS = new Set([
  "status", "diff", "log", "show", "rev-parse", "ls-files", "merge-base", "rev-list",
  "for-each-ref", "cat-file", "blame", "shortlog", "describe", "check-ref-format",
]);
/** Read-only programs allowed after a pipe or on their own. None of them can write a file. */
const FILTERS = new Set(["head", "tail", "grep", "wc", "cat"]);
const BUILD = /^(?:\.\/)?(?:gradlew(?:\.bat)?|mvnw(?:\.cmd)?)$|^(?:gradle|mvn)$/;
/** Compile only: no init scripts, no plugins that rewrite files, no exec goals. */
const BUILD_ARG = /^(?:(?::[\w.-]+)*:?(?:compileJava|compileTestJava|classes|testClasses)|compile|test-compile|-q|--quiet|--offline|-o)$/;
const BRANCH_LIST_FLAGS = /^(?:-a|-r|-v|-vv|--all|--remotes|--list|--show-current|--merged|--no-merged|--contains|--verbose)$/;
const MERGE_FLAGS = new Set(["--no-edit", "--no-ff", "--ff"]);
/** Options that write a file or run another program, whatever the subcommand. */
const DANGEROUS_GIT_OPTION = /^--(?:output|upload-pack|receive-pack|exec|ext-diff|textconv|open-files-in-pager)(?:=|$)/;

type Token = { op: string } | { word: string };

/**
 * Splits the command the way the shell does: quoted and unquoted pieces of one word are joined
 * and unquoted, so `--out"put"` is `--output`. Returns why it refuses what it cannot judge
 * (comments, expansion, redirects, background jobs, backslashes, unterminated quotes).
 */
function lex(command: string): Token[] | string {
  const tokens: Token[] = [];
  let word: string | undefined;
  const end = (): void => {
    if (word !== undefined) tokens.push({ word });
    word = undefined;
  };
  for (let i = 0; i < command.length; i++) {
    const c = command[i]!;
    if (c === "'") {
      const close = command.indexOf("'", i + 1);
      if (close < 0) return "unterminated quote.";
      word = (word ?? "") + command.slice(i + 1, close);
      i = close;
    } else if (c === '"') {
      let j = i + 1;
      let text = "";
      for (; j < command.length && command[j] !== '"'; j++) {
        if (command[j] === "$" || command[j] === "`") return "shell expansion ($VAR, ${...}, $(...) command substitution, backticks) is not allowed; quote literal text with single quotes.";
        // bash keeps a backslash before most characters inside double quotes; refuse rather than guess.
        if (command[j] === "\\") return "a backslash is not allowed; quote literal text with single quotes.";
        text += command[j];
      }
      if (j >= command.length) return "unterminated quote.";
      word = (word ?? "") + text;
      i = j;
    } else if (c === "$" || c === "`") {
      return "shell expansion ($VAR, ${...}, $(...) command substitution, backticks) is not allowed; quote literal text with single quotes.";
    } else if (c === "\\") {
      return "a backslash outside quotes is not allowed; use forward slashes in paths.";
    } else if (c === "<" || c === ">") {
      return "redirects (<, >) are not allowed: they write files outside the workflow.";
    } else if ("(){}".includes(c)) {
      return `${c} outside quotes is not allowed (no subshells, groups or functions); quote literal text with single quotes.`;
    } else if (c === "#" && word === undefined) {
      return "shell comments (#) are not allowed.";
    } else if (c === "&" || c === "|") {
      end();
      if (command[i + 1] === c) {
        tokens.push({ op: c + c });
        i++;
      } else if (c === "&") {
        return "background jobs (&) are not allowed; chain commands with &&.";
      } else tokens.push({ op: "|" });
    } else if (c === ";" || c === "\n") {
      end();
      tokens.push({ op: ";" });
    } else if (/\s/.test(c)) {
      end();
    } else {
      word = (word ?? "") + c;
    }
  }
  end();
  return tokens;
}

function segments(tokens: Token[]): string[][] {
  const out: string[][] = [[]];
  for (const t of tokens) {
    if ("op" in t) out.push([]);
    else out[out.length - 1]!.push(t.word);
  }
  return out.filter((s) => s.length > 0);
}

function checkSyncGit(sub: string, rest: string[], policy: BashPolicy, ctx: PolicyContext): string | null | undefined {
  if (policy === "commit") return sub === "add" || sub === "commit" ? null : undefined;
  if (policy === "sync" && sub === "fetch") {
    const ok = rest.length <= 2 && rest.every((a) => !a.startsWith("-") && !/[:+*]/.test(a));
    return ok ? null : "only a plain `git fetch` or `git fetch origin [branch]` is allowed (no options, no refspecs).";
  }
  if (policy === "sync" && sub === "merge") {
    const refs = rest.filter((a) => !a.startsWith("-"));
    const bad = rest.find((a) => a.startsWith("-") && !MERGE_FLAGS.has(a));
    if (bad) return `git merge ${bad} is not allowed: merge only with --no-edit (conflicts are resolved after the user approves; the plugin runs --abort).`;
    if (refs.length !== 1 || refs[0]! !== ctx.base) return `merge only the approved base: \`git merge --no-edit ${ctx.base ?? "<base>"}\`.`;
    return null;
  }
  if (policy === "resolved" && (sub === "add" || sub === "rm")) {
    const files = ctx.files ?? [];
    const bad = rest.find((a) => !a.startsWith("-") ? !files.includes(a) : a !== "--");
    if (bad) return `git ${sub} ${bad} is not allowed: ${sub} only the conflicted files by path (${files.join(", ")}).`;
    return rest.some((a) => !a.startsWith("-")) ? null : `name the conflicted files: git ${sub} ${files.join(" ")}.`;
  }
  if (policy === "resolved" && sub === "commit") return null;
  return undefined;
}

function checkGit(args: string[], policy: BashPolicy, ctx: PolicyContext): string | null {
  let i = 0;
  while (i < args.length && args[i]!.startsWith("-")) {
    const flag = args[i]!;
    if (flag !== "--no-pager") {
      return `git ${flag} is not allowed before the subcommand (only --no-pager); run git in the stage's directory with the bash \`workdir\` parameter.`;
    }
    i++;
  }
  const sub = args[i];
  const rest = args.slice(i + 1);
  if (!sub) return "a bare `git` call does nothing.";
  const dangerous = rest.find((a) => DANGEROUS_GIT_OPTION.test(a));
  if (dangerous) return `git ${dangerous.split("=")[0]} is not allowed: it writes a file or runs another program.`;
  if (READ_SUBCOMMANDS.has(sub)) return null;
  if (sub === "branch" && rest.every((a, k) => BRANCH_LIST_FLAGS.test(a) || (k > 0 && /^--(?:merged|no-merged|contains)$/.test(rest[k - 1]!)))) return null;
  if (sub === "worktree" && rest[0] === "list") return null;
  if (sub === "remote" && rest.every((a) => a === "-v" || a === "--verbose")) return null;
  if (sub === "stash" && rest[0] === "list") return null;
  if (sub === "config" && /^--(?:get|get-all|get-regexp|list|-l)$/.test(rest[0] ?? "")) return null;

  if (policy !== "read") {
    const verdict = checkSyncGit(sub, rest, policy, ctx);
    if (verdict !== undefined) return verdict;
  }
  return `git ${sub} is not allowed in this stage${policy === "read" ? " (read-only: status, diff, log, show, branch list, worktree list, ...)" : ""}. Pushing, rebasing, resetting, switching branches and deleting are not part of /f-git-workflow.`;
}

/** Returns why the command is refused, or null. */
export function checkCommand(command: string, policy: BashPolicy, ctx: PolicyContext = {}): string | null {
  const tokens = lex(command);
  if (typeof tokens === "string") return tokens;
  for (const seg of segments(tokens)) {
    const [program, ...args] = seg;
    if (program === "cd" || program === "pushd") return "do not change directories in the command; use the bash `workdir` parameter.";
    if (program === "git") {
      const problem = checkGit(args, policy, ctx);
      if (problem) return problem;
      continue;
    }
    if (FILTERS.has(program!)) continue;
    if (BUILD.test(program!)) {
      if (policy !== "resolved") return `${program} runs only after the user approved the conflict resolution, to compile it.`;
      const bad = args.find((a) => !BUILD_ARG.test(a));
      if (bad) return `${program} ${bad} is not allowed: compile only (e.g. :module:compileJava, compile, -q, --offline).`;
      continue;
    }
    return `${program} is not allowed in /f-git-workflow; only git${policy === "resolved" ? ", the build wrappers (gradlew, mvnw) to compile" : ""} and read-only filters (head, tail, grep, wc, cat).`;
  }
  return null;
}
