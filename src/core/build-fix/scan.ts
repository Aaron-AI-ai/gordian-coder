/**
 * f_build_fix_scan: run the project's compile, turn the output into a per-file
 * work list, and keep the model from looping.
 *
 * The code does the deterministic part — find the build tool, run it, parse,
 * group by file. The model does the part that needs judgement: the fix. Each
 * call to scanBuild is also the verification of the previous round's fixes.
 */

import { detectBuild, parseCommand } from "./detect";
import { groupByFile } from "./group";
import { parseBuildOutput } from "./parse";

export const MAX_ROUNDS = 5;
const TIMEOUT_MS = 10 * 60_000;
const FILES_SHOWN = 30;
const ERRORS_PER_FILE = 10;
const TAIL_LINES = 40;
const JAVAC_CAP = 100; // javac stops reporting here by default (-Xmaxerrs)

export interface BuildRun {
  exitCode: number;
  output: string;
  timedOut: boolean;
}
export type BuildRunner = (argv: string[], cwd: string, timeoutMs: number) => Promise<BuildRun>;

export async function runBuild(argv: string[], cwd: string, timeoutMs: number = TIMEOUT_MS): Promise<BuildRun> {
  const proc = Bun.spawn(argv, { cwd, stdout: "pipe", stderr: "pipe", stdin: "ignore" });
  const done = (async () => {
    const [out, err] = await Promise.all([new Response(proc.stdout).text(), new Response(proc.stderr).text()]);
    return { exitCode: await proc.exited, output: `${out}\n${err}`, timedOut: false };
  })();
  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<BuildRun>((resolve) => {
    timer = setTimeout(() => {
      proc.kill();
      resolve({ exitCode: -1, output: "", timedOut: true });
    }, timeoutMs);
  });
  try {
    return await Promise.race([done, timeout]);
  } finally {
    clearTimeout(timer!);
  }
}

interface Round {
  round: number;
  count?: number;
  signature?: string;
}
const rounds = new Map<string, Round>();
const MAX_TRACKED = 256;

export function resetBuildFix(): void {
  rounds.clear();
}

export async function scanBuild(
  sessionKey: string,
  cwd: string,
  opts: { command?: string; authorize?: (argv: string[]) => Promise<void> } = {},
  run: BuildRunner = runBuild
): Promise<string> {
  let argv: string[];
  try {
    if (opts.command) argv = parseCommand(opts.command, cwd);
    else {
      const found = detectBuild(cwd);
      if (!found) {
        return `No build file found in ${cwd} (looked for build.gradle[.kts], settings.gradle[.kts], pom.xml). Pass \`command\` (e.g. "./gradlew :mod:compileJava") or run the command from the project folder.`;
      }
      argv = found.argv;
    }
  } catch (e) {
    return `Not run: ${(e as Error).message}`;
  }
  try {
    // The caller's permission policy sees the exact command before it runs.
    await opts.authorize?.(argv);
  } catch (e) {
    return `Not run: permission to run \`${argv.join(" ")}\` was denied (${(e as Error).message}).`;
  }
  const shown = argv.map((a) => (a.startsWith(cwd) ? a.slice(cwd.length + 1) || a : a)).join(" ");

  const r = await run(argv, cwd, TIMEOUT_MS);
  if (r.timedOut) {
    return `The build timed out after ${TIMEOUT_MS / 60_000} minutes (${shown}). Nothing was parsed. Report this to the user; a narrower \`command\` (one module) may finish in time.`;
  }
  const diags = parseBuildOutput(r.output);

  if (!diags.length) {
    if (r.exitCode === 0) {
      rounds.delete(sessionKey);
      return `BUILD OK — no compile errors (${shown}).`;
    }
    const tail = r.output.split("\n").filter((l) => l.trim()).slice(-TAIL_LINES).join("\n");
    return (
      `The build failed (exit ${r.exitCode}) but printed no compile errors, so there is no code to fix from this output ` +
      `(${shown}). This is usually a dependency, configuration or environment problem. Do not edit code for this: ` +
      `report it to the user with the output below.\n\n${tail}`
    );
  }

  const prev = rounds.get(sessionKey);
  const round = (prev?.round ?? 0) + 1;
  const signature = diags
    .map((d) => `${d.file}:${d.line}:${d.message}:${d.detail.join("|")}`)
    .sort()
    .join("\n");
  if (rounds.size >= MAX_TRACKED && !rounds.has(sessionKey)) rounds.delete(rounds.keys().next().value!);
  rounds.set(sessionKey, { round, count: diags.length, signature });

  const files = groupByFile(diags, cwd);
  const head = `BUILD FAILED — ${diags.length} error(s) in ${files.length} file(s) (round ${round}/${MAX_ROUNDS}`;
  const moved = prev?.count !== undefined ? `, was ${prev.count}` : "";

  if (prev && prev.signature === signature) {
    return (
      `${head}${moved}) — no progress: these are exactly the errors of the last round. Stop. ` +
      `Report to the user which errors remain, what you changed and why it did not help. Do not call f_build_fix_scan again.`
    );
  }
  if (round > MAX_ROUNDS) {
    return (
      `${head}${moved}) — round limit reached. Stop and report to the user the ${diags.length} error(s) that remain ` +
      `(${files.slice(0, 5).map((f) => f.file).join(", ")}${files.length > 5 ? ", …" : ""}). Do not call f_build_fix_scan again.`
    );
  }

  const lines: string[] = [`${head}${moved}) — ${shown}`, "", "Files, most errors first:"];
  files.slice(0, FILES_SHOWN).forEach((f, i) => {
    lines.push(`${i + 1}. ${f.file} (${f.errors.length} error${f.errors.length === 1 ? "" : "s"})`);
    for (const e of f.errors.slice(0, ERRORS_PER_FILE)) {
      lines.push(`   L${e.line}: ${e.message}${e.detail.length ? ` — ${e.detail.join("; ")}` : ""}`);
      if (e.source) lines.push(`      > ${e.source}`);
    }
    if (f.errors.length > ERRORS_PER_FILE) lines.push(`   … and ${f.errors.length - ERRORS_PER_FILE} more in this file`);
  });
  if (files.length > FILES_SHOWN) lines.push(``, `… and ${files.length - FILES_SHOWN} more file(s); they show up in the next scan.`);
  if (diags.length >= JAVAC_CAP) {
    lines.push(``, `javac stops reporting at ${JAVAC_CAP} errors, so more may appear once these are fixed.`);
  }
  lines.push(
    ``,
    `Fix the errors in these files. Do not suppress or hide errors: no @SuppressWarnings, no deleting the failing code, no changes to build files or dependencies.`,
    `A file belongs to one fixer: if you hand files to subagents, give each file to exactly one of them.`,
    `Then call f_build_fix_scan again — it rebuilds and is the check that the fixes worked.`
  );
  return lines.join("\n");
}
