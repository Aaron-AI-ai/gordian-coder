/**
 * Parallel-review orchestration (Model A): the two operations an orchestrator
 * agent calls.
 *
 * f_review_plan creates the run — resolves the target files, runs fcq once over
 * them, and hands back per-file fan-out instructions. f_review_finalize
 * verifies coverage (expected vs written), aggregates the per-file findings
 * into the report, and appends a run-quality summary.
 *
 * The run directory those operate on belongs to run-store.ts.
 *
 * Defensive limits: MAX_RUN_TARGETS caps a run's size, RUN_BATCH_SIZE is the
 * spawn-batch guidance given to the orchestrator, and pruneRuns keeps recent
 * terminal runs while expiring abandoned unfinished runs.
 */

import { createHash } from "node:crypto";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";

import { SEVERITIES, dedupeFindings, reportScriptWarning, verdict, type Finding, type Severity } from "../contract";
import {
  collectTargetsDetailed,
  generatedNote,
  countOutsideCwd,
  outsideNote,
  resolveDiffRange,
  unreadableTargets,
  type CommitSpec,
} from "./context";
import { ACTIVE_RUN_IDLE_MS, FinalizeCacheSchema, MAX_RUN_TARGETS, MAX_UNFINISHED_RUNS, RUN_BATCH_SIZE, absoluteOutputPath, createRun, diskTextHash, filesSnapshotIdentity, finalizeFingerprint, pruneRuns, readRunResults, reviewCriteriaIdentity, runCoverage, runFreshness, runLastActivity, unfinishedRuns } from "./run-store";
import { loadRun, resultUnit, runUnits, type RunInput, type RunMeta } from "./artifact";
import type { FileStatus, ReportContext } from "../report/html";
import { RUNS_DIR, reviewArtifactHash, runDir } from "./artifact";
import { planSegments, targetPath, targetRange } from "./segment";
import { afterRef, fileLineCount } from "../tools/read";
import { loadConfigSource, resolveBatchSize, resolveDeepPasses } from "../config";
import { defaultLabel, loadBaseline, manifestTimestamp, renderReviewContext, resolveOutputPath, writeReport } from "../report/output";
import { readRunJudgments } from "./judge-store";
import { DEFAULT_JUDGE_THRESHOLD, describeTruncation } from "./judge-store";
import { fcqFindings, mergeFcqFindings, readFcqFile, readFcqSummary, renderFcqSection, runFcq } from "../evidence/fcq";
import { applyFixes, fixCoverage, fixPartPlan, loadAllFixes, loadFixes, unfixedFixParts } from "./fixer";
import { rubricSources } from "../evidence/rubric";

export interface PlanReviewArgs {
  commit?: string;
  from?: string;
  to?: string;
  files?: string[];
  whole?: boolean;
  exclude?: string[];
  output?: string;
  failOn?: Severity;
  requirementBackground?: string;
  planGuidance?: string;
  language?: string;
  deepPasses?: number; // review rounds per target (arg > config `deepPasses` > 1; clamp 1..5)
  judge?: boolean; // judge gate (arg > config `judge` > off)
  fcq?: boolean; // static analysis step (arg > config `fcq` > off)
}

type PlannedRun = Omit<RunMeta, "runId" | "createdAt" | "baseline">;

/** The command-line-expressible plan args, verbatim, for the report header.
 * Always an object for a new run (a bare plan is `{}`), so an absent field
 * means a run planned before it was kept, not a plan with no arguments. */
function planInput(args: PlanReviewArgs): RunInput {
  const input: RunInput = {};
  if (args.commit) input.commit = args.commit;
  if (args.from) input.from = args.from;
  if (args.to) input.to = args.to;
  if (args.files?.length) input.files = args.files;
  if (args.whole !== undefined) input.whole = args.whole;
  if (args.exclude?.length) input.exclude = args.exclude;
  if (args.output) input.output = args.output;
  if (args.deepPasses !== undefined) input.deepPasses = args.deepPasses;
  if (args.judge !== undefined) input.judge = args.judge;
  if (args.fcq !== undefined) input.fcq = args.fcq;
  return input;
}

/** The /f-review command line that expresses `input`, in the flag spelling
 * the command template documents. "" for a run that kept no input. */
export function renderCommand(input: RunInput | undefined): string {
  if (!input) return "";
  const parts = ["f-review"];
  if (input.commit) parts.push(input.commit);
  if (input.from) parts.push(`--from=${input.from}`);
  if (input.to) parts.push(`--to=${input.to}`);
  if (input.files?.length) parts.push(`--files=${input.files.join(",")}`);
  if (input.whole) parts.push("--whole");
  if (input.exclude?.length) parts.push(`--exclude=${input.exclude.join(",")}`);
  if (input.output) parts.push(`--output=${input.output}`);
  if (input.deepPasses !== undefined) parts.push(`--deep=${input.deepPasses}`);
  if (input.judge) parts.push("--judge");
  if (input.fcq) parts.push("--fcq");
  return parts.join(" ");
}

function planFingerprint(meta: PlannedRun | RunMeta): string {
  return JSON.stringify({
    targets: meta.targets,
    range: meta.range,
    whole: meta.whole,
    language: meta.language,
    output: meta.output ?? null,
    failOn: meta.failOn ?? null,
    requirementBackground: meta.requirementBackground ?? null,
    planGuidance: meta.planGuidance ?? null,
    deepPasses: meta.deepPasses ?? 1,
    judge: meta.judge ?? false,
    judgeThreshold: meta.judgeThreshold ?? DEFAULT_JUDGE_THRESHOLD,
    sourceIdentity: meta.sourceIdentity ?? null,
    criteriaIdentity: meta.criteriaIdentity ?? null,
  });
}

const PLAN_CLAIM_WAIT_MS = 10_000;

const PLAN_CLAIM_STALE_MS = 30_000;

/** Acquire a cross-process claim for one semantic plan. The caller repeats the
 * reuse/cap checks only after owning this claim, closing the scan→create race
 * that otherwise fans out duplicate runs. A crashed planner's claim expires. */
async function acquirePlanClaim(fingerprint: string, cwd: string): Promise<string | null> {
  const directory = join(cwd, RUNS_DIR, ".claims", "plans");
  mkdirSync(directory, { recursive: true });
  const id = createHash("sha256").update(fingerprint).digest("hex");
  const path = join(directory, `${id}.lock`);
  const deadline = Date.now() + PLAN_CLAIM_WAIT_MS;

  for (;;) {
    try {
      closeSync(openSync(path, "wx"));
      return path;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    }
    try {
      if (Date.now() - statSync(path).mtimeMs > PLAN_CLAIM_STALE_MS) {
        rmSync(path, { force: true });
        continue;
      }
    } catch {
      continue;
    }
    if (Date.now() >= deadline) return null;
    await Bun.sleep(25);
  }
}

function resolveCommitRef(cwd: string, ref: string): string | null {
  const process = Bun.spawnSync(["git", "rev-parse", "--verify", `${ref}^{commit}`], { cwd });
  return process.exitCode === 0 ? process.stdout.toString().trim() || null : null;
}

/** Freeze a symbolic diff range so workers joining later cannot observe a
 * different HEAD. Preserve two-dot vs three-dot diff semantics. */
function pinDiffRange(range: string | null, cwd: string): string | null {
  if (!range) return null;
  const match = /^(.*?)(\.{2,3})(.*)$/.exec(range);
  if (!match) return resolveCommitRef(cwd, range) ?? range;
  const left = resolveCommitRef(cwd, match[1] || "HEAD");
  const right = resolveCommitRef(cwd, match[3] || "HEAD");
  return left && right ? `${left}${match[2]}${right}` : range;
}

function shortSha(cwd: string): string | undefined {
  const p = Bun.spawnSync(["git", "rev-parse", "--short", "HEAD"], { cwd });
  return p.exitCode === 0 ? p.stdout.toString().trim() || undefined : undefined;
}

/**
 * The dispatch units of a run. Diff mode: the targets, in order — the work is
 * the diff, not the file. Whole-file mode: every target over SEGMENT_THRESHOLD
 * expanded to its segment ids, the whole list sorted by line count descending
 * so a batch holds units of similar cost; ties by (path, start) so the order is
 * deterministic. A file's short last segment may therefore sort after a small
 * whole file — intended.
 */
export function planUnits(targets: string[], whole: boolean, ref: string | null, cwd: string): string[] {
  if (!whole) return [...targets];
  const lines = new Map<string, number>();
  const units = targets.flatMap((path) => {
    const total = fileLineCount(cwd, ref, path) ?? 0;
    const segments = planSegments(cwd, ref, path);
    for (const unit of segments) {
      const range = targetRange(unit);
      lines.set(unit, range ? range.end - range.start + 1 : total);
    }
    return segments;
  });
  return units.sort(
    (a, b) =>
      lines.get(b)! - lines.get(a)! ||
      targetPath(a).localeCompare(targetPath(b)) ||
      (targetRange(a)?.start ?? 0) - (targetRange(b)?.start ?? 0)
  );
}

/** Collect targets, create the run, and return the fan-out instructions the
 * orchestrator follows. All error cases come back as text (shown to the model). */
export async function planReview(args: PlanReviewArgs, cwd: string, sessionId?: string): Promise<string> {
  let commit: CommitSpec | undefined;
  if (args.from) commit = { from: args.from, to: args.to ?? "HEAD" };
  else if (args.commit) commit = args.commit;

  // Resolve symbolic refs before collecting targets, then use the same pinned
  // range for collection and every worker. Otherwise HEAD could move between
  // `git diff --name-only` and run metadata creation, mixing two snapshots.
  const symbolicRange = resolveDiffRange(commit, !!args.files?.length);
  const range = pinDiffRange(symbolicRange, cwd);
  const collectionCommit: CommitSpec | undefined = range ?? undefined;

  let targets: string[];
  let generated: string[];
  try {
    ({ targets, generated } = await collectTargetsDetailed(
      { commit: collectionCommit, files: args.files, exclude: args.exclude },
      cwd
    ));
  } catch (err) {
    return `Could not collect review targets: ${err instanceof Error ? err.message : String(err)}`;
  }
  const outsideCwd = countOutsideCwd(range, cwd);
  if (targets.length === 0) {
    const why = [outsideCwd ? outsideNote(outsideCwd) : "", generatedNote(generated)].filter(Boolean).join(" ");
    return `No files to review (empty target set after excludes).${why ? ` ${why}` : ""}`;
  }
  const unreadable = unreadableTargets(range, targets, cwd);
  if (unreadable.length) {
    return `❌ Cannot read ${unreadable.join(", ")} at the reviewed range. Nothing was reviewed.`;
  }
  if (targets.length > MAX_RUN_TARGETS) {
    return (
      `❌ ${targets.length} files exceed the per-run cap of ${MAX_RUN_TARGETS}. ` +
      `Narrow the commit range or add exclude globs, and run several smaller reviews.`
    );
  }

  const config = loadConfigSource(cwd).config;
  // Files-only reviews default to whole-file (same rule as startReview):
  // no commit diff exists, so a diff-mode review could be empty.
  const whole = args.whole ?? (commit === undefined && !!args.files?.length);
  const planned: PlannedRun = {
    targets,
    // Pinned here, once: every reviewer join, judge, and finalize reads this
    // list instead of re-deriving it, so they can never disagree about what a
    // unit is.
    units: planUnits(targets, whole, afterRef(range), cwd),
    batchSize: resolveBatchSize(cwd),
    range,
    whole,
    label: shortSha(cwd) ?? defaultLabel(),
    language: args.language ?? config.language ?? "ko",
    output: args.output,
    // arg wins, else config value only if a valid severity (same rule as startReview)
    failOn:
      args.failOn ??
      (SEVERITIES.includes(config.failOn as Severity) ? (config.failOn as Severity) : undefined),
    requirementBackground: args.requirementBackground,
    planGuidance: args.planGuidance,
    deepPasses: resolveDeepPasses(args.deepPasses, cwd),
    judge: args.judge ?? config.judge === true,
    judgeThreshold:
      typeof config.judgeThreshold === "number"
        ? Math.max(0, Math.min(100, config.judgeThreshold))
        : undefined,
    judgeRounds:
      typeof config.judgeRounds === "number"
        ? Math.max(0, Math.min(5, Math.trunc(config.judgeRounds)))
        : undefined,
    sourceIdentity: range ?? filesSnapshotIdentity(cwd, targets),
    criteriaIdentity: reviewCriteriaIdentity(cwd),
    excludes: [...(config.exclude ?? []), ...(args.exclude ?? [])],
    ...(outsideCwd ? { outsideCwd } : {}),
    ...(generated.length ? { generatedSkipped: generated.length, generatedFiles: generated } : {}),
    ...(config.fcqFix === true ? { fcqFix: true } : {}),
    input: planInput(args),
    ...(sessionId ? { createdBy: sessionId } : {}),
  };

  const fingerprint = planFingerprint(planned);
  const claimPath = await acquirePlanClaim(fingerprint, cwd);
  if (!claimPath) {
    return (
      `⚠️ An identical f_review_plan is still being created by another process. ` +
      `No run was created by this call; retry once after the other planner returns.`
    );
  }
  try {
    // An identical plan from the SAME session before any review was saved is
    // a re-plan, not a new review: a model that thought its `output` was lost
    // re-planned up to 7 times, one orphan run each. Hand the first run back.
    // Once a review artifact exists the run is in progress — resuming it is
    // still future work, so that case keeps fanning out a fresh run.
    pruneRuns(cwd);
    const now = Date.now();
    const replanned = sessionId
      ? unfinishedRuns(cwd).find(
          (run) =>
            run.createdBy === sessionId &&
            planFingerprint(run) === fingerprint &&
            readRunResults(run.runId, cwd).length === 0
        )
      : undefined;
    if (replanned) {
      return (
        `ℹ️ This session already planned the same review as run ${replanned.runId}; no new run was ` +
        `created. Use it:\n${renderPlanInstructions(replanned, cwd)}`
      );
    }
    const active = unfinishedRuns(cwd).filter((run) => now - runLastActivity(run, cwd) <= ACTIVE_RUN_IDLE_MS);
    if (active.length >= MAX_UNFINISHED_RUNS) {
      // Never list the other runs: a model told "finalize one of" finalized
      // another orchestrator's run and overwrote that review's report.
      return (
        `⚠️ Refusing to create another run: ${active.length} other reviews are still in progress ` +
        `(cap ${MAX_UNFINISHED_RUNS}). Do NOT finalize, inspect, or clean up runs you did not create. ` +
        `Stop now and tell the user to retry after the running reviews finish.`
      );
    }

    let meta = await createRun(
      { ...planned, baseline: [...loadBaseline(args.output, cwd)] },
      cwd
    );
    // Static analysis runs BEFORE the fan-out so every reviewer gets the same
    // evidence; the result (ok or failed) is pinned into run.json.
    if (args.fcq ?? config.fcq === true) {
      const fcq = await runFcq(cwd, targets, runDir(meta.runId, cwd));
      meta = { ...meta, fcq };
      await Bun.write(join(runDir(meta.runId, cwd), "run.json"), JSON.stringify(meta, null, 2));
    }
    pruneRuns(cwd);
    return renderPlanInstructions(meta, cwd);
  } finally {
    rmSync(claimPath, { force: true });
  }
}

export function renderPlanInstructions(meta: RunMeta, cwd: string): string {
  // List every UNIT: the orchestrator dispatches from this text, so a truncated
  // list would silently drop work onto the single finalize retry. Order is the
  // spawn order (planUnits sorted it by cost).
  const units = runUnits(meta);
  const split = units.length !== meta.targets.length;
  const segmentsOf = new Map<string, string[]>();
  for (const unit of units) {
    const path = targetPath(unit);
    if (targetRange(unit)) (segmentsOf.get(path) ?? segmentsOf.set(path, []).get(path)!).push(unit);
  }
  // Siblings in file order, so "segment 2/6" counts by position, not by cost.
  for (const siblings of segmentsOf.values()) {
    siblings.sort((a, b) => targetRange(a)!.start - targetRange(b)!.start);
  }
  const list = units.map((unit) => {
    const range = targetRange(unit);
    if (!range) return `  - ${unit}`;
    const path = targetPath(unit);
    const siblings = segmentsOf.get(path)!;
    const index = siblings.findIndex((u) => targetRange(u)!.start === range.start) + 1;
    const total = targetRange(siblings[siblings.length - 1])!.end;
    const first = index === 1 ? `, ${total} lines` : "";
    return `  - ${unit} (segment ${index}/${siblings.length} of ${path}${first})`;
  });
  // Steps are numbered at the end: the fix pass is conditional, and a hardcoded
  // "3." in the judge block silently collided with it.
  // Spawn a fixer only where there is something to fix. "for EACH file above"
  // burned a subagent per clean file, and with a partial fcq run most files
  // have no shard at all. The list is the gate.
  const filesToFix =
    meta.fcqFix && meta.fcq?.status === "ok"
      ? meta.targets.filter((f) => readFcqFile(runDir(meta.runId, cwd), f).length > 0)
      : [];
  // Recomputed here, deterministically, from the same inputs the fix tools use.
  const fixParts = new Map(filesToFix.map((f) => [f, fixPartPlan(meta.runId, f, cwd).length]));
  const anySplitFix = [...fixParts.values()].some((n) => n > 1);
  const fixSteps = filesToFix.length
    ? [
        [
          `FIX PASS — spawn ONE subagent of type \`f-fixer\` (NOT f-reviewer, NOT f-judge — only f-fixer can call these tools) for EACH of these ${filesToFix.length} file(s), and ONLY these — the others have no static-analysis violations:`,
          // The part count comes with the file: the orchestrator never calls
          // f_review_fix_context itself, so this line is its only way to know a
          // file is more than one subagent's work before it dispatches.
          ...filesToFix.map(
            (f) =>
              `     - ${f}${fixParts.get(f)! > 1 ? ` — ${fixParts.get(f)} part(s): one f-fixer EACH, in order, starting at part=0` : ""}`
          ),
          `   Prompt: "Call f_review_fix_context with runId=\"${meta.runId}\" and file=\"<file>\"${anySplitFix ? ", part=<part> (start at 0 for a file listed with parts)" : ""}, write the corrected code for every violation, then call f_review_fix_submit${anySplitFix ? " with that same part" : ""}."`,
          `   A file with several parts is fixed one part at a time: each f_review_fix_submit result names the next part to spawn a NEW f-fixer for, and the file is done only when a result names none.`,
          `   It runs independently of the review — same batch limit. WAIT for every fix subagent to return before you finalize: finalize merges whatever is on disk at that moment, and a fix that lands afterwards is not in the report.`,
        ].join("\n"),
      ]
    : [];
  // "every fix subagent has returned" is literally true the moment part 0's
  // fixer returns, so on its own it licenses a finalize in the middle of the
  // part chain — the partial result the split exists to prevent. Shared by both
  // branches below; an unsplit run reads exactly as it did before.
  const fixReturned = filesToFix.length
    ? ` AND every fix subagent has returned${anySplitFix ? ", every part of it included" : ""}`
    : "";
  // Same hazard on the recovery path: "ONLY those files ONCE" caps a split
  // file's retry at one subagent, which can only re-serve part 0.
  const recoveryParts = anySplitFix
    ? ` A file finalize lists with parts needs one subagent per part — that is still one recovery round.`
    : "";
  const judgeSteps = meta.judge
    ? [
        [
          `JUDGE GATE — after EACH f-reviewer subagent finishes, spawn ONE subagent of type \`f-judge\` with this prompt:`,
          `   "Call f_review_judge_context with runId=\"${meta.runId}\" and file=\"<unit id>\", evaluate that review, then call f_review_judge."`,
        ].join("\n"),
        `Follow the message f_review_judge returns EXACTLY: it either accepts the unit, tells you to spawn a NEW f-judge for the next part of the same review, or tells you to re-spawn the f-reviewer for that unit (judge feedback is injected automatically) and judge again. A large review is judged in several parts — each part needs its OWN fresh f-judge subagent, one after another, called with the part number the previous tool result named. The rework cap is enforced by the tool — never re-spawn beyond what it instructs.`,
        `When every unit is accepted${fixReturned}, call f_review_finalize with runId="${meta.runId}".`,
        `If finalize reports missing units, re-spawn ONE subagent per missing unit ONCE (judging each again), then finalize again.${recoveryParts}`,
      ]
    : [
        `When every unit has been dispatched${fixReturned}, call f_review_finalize with runId="${meta.runId}".`,
        `If finalize reports missing units, re-spawn ONE subagent per missing unit ONCE, then finalize again.${recoveryParts}`,
      ];
  const fcqLine = !meta.fcq
    ? []
    : meta.fcq.status === "ok"
      ? [
          `Static analysis (fcq): done in ${(meta.fcq.durationMs / 1000).toFixed(1)}s — violations are injected into each reviewer as evidence and merged at finalize.` +
            (meta.fcqFix
              ? filesToFix.length
                ? ` \`fcqFix\` is on: an f-fixer pass writes the corrected code for every hit in the ${filesToFix.length} file(s) listed below.`
                : " `fcqFix` is on, but no file has violations — there is no fix pass to run."
              : ""),
          ...(meta.fcq.partial
            ? [
                `⚠️ fcq exited ${meta.fcq.exitCode} — PARTIAL result: ${meta.fcq.reason}`,
                `   The report it did write is used as-is; files it could not analyse simply have no violations listed.`,
              ]
            : []),
        ]
      : [`⚠️ Static analysis (fcq) FAILED: ${meta.fcq.reason}. The LLM review proceeds without it; finalize fails closed on failOn.`];
  const steps = [
    [
      `For EACH unit above, spawn ONE subagent of type \`f-reviewer\` with this prompt:`,
      `   "Call f_review_context with runId=\"${meta.runId}\" and files=[\"<unit id exactly as listed above, including any #start-end suffix>\"], review that single unit, and call f_review_submit. Review nothing else."`,
    ].join("\n"),
    `Spawn at most ${meta.batchSize ?? RUN_BATCH_SIZE} subagents at a time; wait for a batch to finish before the next.`,
    ...fixSteps,
    ...judgeSteps,
  ];
  // The orchestrator must never narrate settings it guessed from a file it
  // read itself: state every resolved run mode here, on and off alike, with
  // the config that supplied them.
  const configSource = loadConfigSource(cwd).source;
  const settingsLine =
    `Effective settings: deepPasses=${meta.deepPasses ?? 1} · judge=${meta.judge ? "on" : "off"} · ` +
    `fcq=${meta.fcq ? "on" : "off"} · fcqFix=${meta.fcqFix ? "on" : "off"} ` +
    (configSource ? `(config: ${configSource}, plus any call arguments)` : "(no project config found; tool defaults)");
  // Echo where the report goes: with no visible output path a model concluded
  // its `output` was ignored and re-planned up to 7 times (one run each).
  const reportLine =
    `Report output: ${resolveOutputPath(meta.output, meta.runId, cwd, new Date(meta.createdAt))} ` +
    `— fixed for this run. Do NOT call f_review_plan again; dispatch the reviewers below.`;
  return [
    `Run created: ${meta.runId} — ${meta.targets.length} file(s)${split ? ` → ${units.length} unit(s)` : ""}, mode: ${meta.range ? `commit diff (${meta.range})` : "explicit files"}${meta.whole ? " · whole-file" : ""}${(meta.deepPasses ?? 1) > 1 ? ` · ${meta.deepPasses} review rounds/target` : ""}${meta.failOn ? ` · gate: failOn=${meta.failOn}` : ""}${meta.judge ? ` · judge gate on` : ""}${meta.fcqFix ? ` · fix pass on` : ""}.`,
    settingsLine,
    reportLine,
    ...(meta.outsideCwd ? [`⚠️ ${outsideNote(meta.outsideCwd)}`] : []),
    ...(meta.generatedSkipped ? [`ℹ️ ${generatedNote(meta.generatedFiles ?? meta.generatedSample ?? [], meta.generatedSkipped)}`] : []),
    ...(split
      ? [`Units (spawn in this order; a large file is split into segment units — ONE f-reviewer per unit):`]
      : []),
    ...list,
    ...fcqLine,
    "",
    `Fan-out instructions (follow exactly):`,
    ...steps.map((step, i) => `${i + 1}. ${step}`),
  ].join("\n");
}

/** Aggregate a run: verify coverage, merge per-file findings into the standard
 * report (+ run summary appendix), and report what is still missing. */
export async function finalizeRun(runId: string, cwd: string, sessionId?: string): Promise<string> {
  const meta = loadRun(runId, cwd);
  if (!meta) return `Unknown run: ${runId}. Call f_review_plan first.`;
  if (sessionId && meta.createdBy && meta.createdBy !== sessionId) {
    return (
      `❌ Run ${runId} was planned by another session; you may finalize only the run ` +
      `your own f_review_plan returned. Do NOT touch other runs.`
    );
  }

  const results = readRunResults(runId, cwd);
  const allJudgments = readRunJudgments(runId, cwd);
  const freshness = runFreshness(meta, cwd);
  const { criteriaStale, sourceStale } = freshness;
  const fingerprint = finalizeFingerprint(
    meta,
    results,
    allJudgments,
    freshness.currentCriteriaIdentity,
    freshness.currentSourceIdentity,
    loadAllFixes(runId, meta.targets, cwd)
  );
  const cachePath = join(runDir(runId, cwd), "finalize.json");
  if (existsSync(cachePath)) {
    try {
      const cached = FinalizeCacheSchema.safeParse(JSON.parse(readFileSync(cachePath, "utf8")));
      // Unchanged state → same answer, no write. The report only has to exist;
      // a hand-edited one is left alone, a deleted one is rewritten in place.
      if (
        cached.success &&
        cached.data.fingerprint === fingerprint &&
        existsSync(absoluteOutputPath(cached.data.reportPath, cwd))
      ) {
        return cached.data.response;
      }
    } catch {
      /* corrupt cache is ignored; normal finalize rebuilds it */
    }
  }
  const { reviewed, missing } = runCoverage(meta, results);
  const units = runUnits(meta);
  const split = units.length !== meta.targets.length;

  const unitResults = results.filter((result) => units.includes(resultUnit(result)));
  const resultByUnit = new Map(unitResults.map((result) => [resultUnit(result), result]));
  // Segments of one file merge back under its real path, in segment order.
  // dedupeFindings returns a NEW array, which is also the copy this needs: the
  // fcq merge below appends to it, and the judge check hashes the parsed review
  // objects — mutating those would unmatch every recorded judgment and report
  // the run as unjudged. It also collapses the overlap-band repeats two
  // segments report with different wording, and it runs BEFORE the fcq merge
  // so one fcq row pairs with one reviewer finding, never with two copies.
  const byFile = new Map<string, typeof unitResults>();
  for (const result of unitResults) {
    (byFile.get(result.file) ?? byFile.set(result.file, []).get(result.file)!).push(result);
  }
  const findings: Record<string, Finding[]> = {};
  for (const [file, group] of byFile) {
    group.sort(
      (a, b) =>
        (targetRange(resultUnit(a))?.start ?? 0) - (targetRange(resultUnit(b))?.start ?? 0)
    );
    findings[file] = dedupeFindings(group.flatMap((result) => result.findings));
  }

  // Static-analysis findings merge into the same per-file tables (rule `fcq:…`).
  const runRoot = runDir(runId, cwd);
  const fcqSummary = meta.fcq?.status === "ok" ? readFcqSummary(runRoot) : null;
  if (meta.fcq?.status === "ok") {
    for (const file of meta.targets) {
      // The fix pass wrote the corrected code for these hits; without it a row
      // ships with only the rule's own description as its TO-BE.
      const rows = applyFixes(
        fcqFindings(file, readFcqFile(runRoot, file)),
        loadFixes(runId, file, cwd).fixes
      );
      if (rows.length) findings[file] = mergeFcqFindings(findings[file] ?? [], rows);
    }
  }
  const all = Object.values(findings).flat();
  // Named by unit: the orchestrator re-spawns exactly the segment that failed.
  const partials = unitResults.filter((r) => r.partial).map(resultUnit);
  const forced = unitResults.filter((r) => r.forced).map(resultUnit);
  const coverageIncomplete = unitResults.filter((r) => !r.coverageComplete).map(resultUnit);

  // Judge outcomes are bound to the current review revision. A pass for an
  // artifact that was subsequently rewritten cannot bless the newer review.
  let judgeBelowThreshold: string[] = [];
  let judgeUnjudged: string[] = [];
  let judgeIncomplete: string[] = [];
  let judgeTruncated: string[] = [];
  if (meta.judge) {
    const threshold = meta.judgeThreshold ?? DEFAULT_JUDGE_THRESHOLD;
    const judgments = allJudgments;
    // Judgments are keyed by unit (a judgment's `file` field holds the unit id).
    const judgmentByUnit = new Map(judgments.map((judgment) => [judgment.file, judgment]));
    const currentAttempt = (unit: string) => {
      const review = resultByUnit.get(unit);
      if (!review) return undefined;
      const hash = reviewArtifactHash(review);
      return judgmentByUnit.get(unit)?.attempts.findLast(
        (attempt) =>
          attempt.reviewRevision === review.revision &&
          attempt.reviewArtifactHash === hash
      );
    };
    const currentTerminal = (unit: string) => {
      const review = resultByUnit.get(unit);
      if (!review) return undefined;
      const hash = reviewArtifactHash(review);
      const terminal = judgmentByUnit.get(unit)?.terminal;
      return terminal?.reviewRevision === review.revision &&
        terminal.reviewArtifactHash === hash
        ? terminal
        : undefined;
    };
    judgeIncomplete = reviewed.filter((file) => !!currentTerminal(file));
    judgeBelowThreshold = reviewed.filter((file) => {
      const attempt = currentAttempt(file);
      return (
        !currentTerminal(file) &&
        !!attempt &&
        (attempt.verdict !== "pass" || attempt.score < threshold)
      );
    });
    judgeUnjudged = reviewed.filter(
      (file) => !currentTerminal(file) && !currentAttempt(file)
    );
    // Not a quality reason — the verdict stands. But a PASS reached over a
    // salvaged partial view is not the same evidence as one reached over the
    // whole change, and nothing else says so.
    judgeTruncated = reviewed.flatMap((file) => {
      const shown = currentAttempt(file)?.truncated;
      return shown ? [`${file} (${describeTruncation(shown)})`] : [];
    });
  }

  const qualityReasons: string[] = [];
  if (missing.length) qualityReasons.push(`${missing.length} missing artifact(s)`);
  if (partials.length) qualityReasons.push(`${partials.length} partial review(s)`);
  if (forced.length) qualityReasons.push(`${forced.length} bounded-recovery review(s)`);
  if (coverageIncomplete.length) {
    qualityReasons.push(`${coverageIncomplete.length} review(s) without complete coverage`);
  }
  if (judgeIncomplete.length) qualityReasons.push(`${judgeIncomplete.length} judge-incomplete`);
  if (judgeBelowThreshold.length) {
    qualityReasons.push(`${judgeBelowThreshold.length} below judge threshold`);
  }
  if (judgeUnjudged.length) {
    // A split judgment with some parts in is still unjudged: no verdict exists
    // until every part arrives, and the recovery is a fresh f-judge per part —
    // not a re-review, which is what "unjudged" alone reads as.
    qualityReasons.push(
      `${judgeUnjudged.length} unjudged review(s) (a partially submitted split judgment counts here — ` +
        `spawn a fresh f-judge for each remaining part)`
    );
  }
  if (criteriaStale) qualityReasons.push("effective review rules changed after planning");
  if (sourceStale) qualityReasons.push("review source files changed after planning");
  if (meta.fcq && (meta.fcq.status !== "ok" || !fcqSummary)) {
    qualityReasons.push(`static analysis (fcq) did not complete: ${meta.fcq.reason ?? "no summary"}`);
  }
  const qualityIncomplete = qualityReasons.length > 0;

  let gate = "";
  if (meta.failOn) {
    if (qualityIncomplete) {
      gate = ` Verdict: FAIL — review quality INCOMPLETE (failOn: ${meta.failOn}; fail closed).`;
    } else {
      const v = verdict(all, meta.failOn);
      gate = v.pass
        ? ` Verdict: PASS (failOn: ${meta.failOn}).`
        : ` Verdict: FAIL — ${v.failing} finding(s) at/above ${meta.failOn}.`;
    }
    // The verdict covers only what was reviewed. Say so next to it.
    if (meta.generatedSkipped) {
      gate += ` ⚠️ ${meta.generatedSkipped} file(s) were not reviewed (generated) — the verdict does not cover them.`;
    }
  }

  // Name the report by runId, not just label: runId is claimed under an
  // exclusive-create lock, so parallel runs of the same commit (even across
  // processes, in the same second) can never resolve to the same directory.
  // Dated by createdAt so a re-finalize on a later day reuses it.
  const path = resolveOutputPath(meta.output, meta.runId, cwd, new Date(meta.createdAt));
  const baseline = new Set(meta.baseline ?? []); // plan-time snapshot (see RunMeta.baseline)
  // renderReport only knows finding severity, not run quality. Suppress its
  // finding-only PASS line for incomplete runs; the tool response carries the
  // fail-closed quality verdict. The only appendix is the Review Context —
  // input parameters and criteria sources, never run-quality noise.
  const contextFiles = meta.targets.map((file) => {
    const n = units.filter((unit) => targetPath(unit) === file).length;
    return n > 1 ? `${file} (${n} segments)` : file;
  });
  const rubric = rubricSources(cwd);
  const mode = `${meta.range ? `commit diff (${meta.range})` : "explicit files"}${meta.whole ? " · whole-file" : ""}`;
  const context = renderReviewContext(contextFiles, {
    mode,
    range: meta.range,
    excludes: meta.excludes ?? [],
    outsideCwd: meta.outsideCwd,
    generatedSkipped: meta.generatedSkipped,
    generatedFiles: meta.generatedFiles ?? meta.generatedSample,
    rubricSources: rubric,
    generatedAt: manifestTimestamp(new Date(meta.createdAt)),
  });
  // The HTML header and target table: what was asked, how it was configured,
  // how far it got, per file. The markdown keeps its Review Context appendix
  // instead — loadBaseline parses the .md, and the HTML trims the repeat.
  const unitsOf = (file: string) => units.filter((unit) => targetPath(unit) === file);
  const statusOf = (file: string): FileStatus => {
    const own = unitsOf(file);
    const gone = own.filter((unit) => missing.includes(unit)).length;
    if (gone === own.length) return "missing";
    if (gone > 0 || own.some((unit) => partials.includes(unit))) return "partial";
    return own.some((unit) => forced.includes(unit)) ? "forced" : "done";
  };
  const finishedAt = new Date();
  const reportContext: ReportContext = {
    command: renderCommand(meta.input),
    settings: [
      mode,
      ...(meta.excludes?.length ? [`exclude ${meta.excludes.join(", ")}`] : []),
      ...(meta.outsideCwd ? [`${meta.outsideCwd} file(s) outside this folder not reviewed`] : []),
      ...(meta.generatedSkipped ? [`${meta.generatedSkipped} generated file(s) skipped`] : []),
      ...((meta.deepPasses ?? 1) > 1 ? [`deepPasses ${meta.deepPasses}`] : []),
      ...(meta.judge ? [`judge${meta.judgeRounds !== undefined ? ` ×${meta.judgeRounds}` : ""}`] : []),
      ...(meta.fcq ? [`fcq ${meta.fcq.status}${meta.fcqFix ? " + fix" : ""}`] : []),
      ...(meta.failOn ? [`failOn ${meta.failOn}`] : []),
      // Grouped by source, not listed per category: five "← built-in defaults"
      // in a row is noise where "built-in defaults: a, b, c, d, e" is one glance.
      `rubric ${[...new Set(Object.values(rubric))]
        .map((src) => `${src}: ${Object.keys(rubric).filter((c) => rubric[c] === src).join(", ")}`)
        .join(" · ")}`,
    ],
    startedAt: new Date(meta.createdAt),
    finishedAt,
    files: meta.targets.map((file) => ({ path: file, status: statusOf(file), units: unitsOf(file).length })),
    notReviewed: meta.generatedFiles ?? meta.generatedSample,
  };
  await writeReport(
    path,
    findings,
    meta.label,
    cwd,
    meta.language,
    qualityIncomplete ? undefined : meta.failOn,
    baseline,
    finishedAt,
    `${renderFcqSection(meta.fcq, fcqSummary)}${context}`,
    reportContext
  );

  // Post-write check: the submit gate bounces foreign-script words, but past its
  // cap (or in fcq/fix text) they can still reach the file — name them here.
  const scriptWarn = reportScriptWarning(readFileSync(absoluteOutputPath(path, cwd), "utf8"), meta.language);

  const truncatedWarn = judgeTruncated.length
    ? ` ℹ️ ${judgeTruncated.length} file(s) were judged over a partial view of the change: ${judgeTruncated.join(", ")}.`
    : "";
  const forcedWarn = forced.length
    ? ` ⚠️ ${forced.length} file(s) force-advanced by bounded recovery: ${forced.join(", ")}.`
    : "";

  // fcqFix promises real code for every violation. When the fix pass did not
  // run — a spawn that never reached f-fixer, a subagent that gave up — those
  // rows ship with the rule's own text and nothing says so. An unrun pass was
  // observed twice before anyone noticed, because finalize reported normally.
  const fixWarn =
    meta.fcqFix && meta.fcq?.status === "ok"
      ? (() => {
          const cov = fixCoverage(runId, meta.targets, cwd).filter((c) => c.violations > 0);
          const unfixed = cov.reduce((n, c) => n + (c.violations - c.fixed), 0);
          // The only place a human learns an entry was thrown away: submitFix
          // reports the count to the fixer, and that fixer is told not to
          // re-send it and then stops.
          const dropped = cov.reduce((n, c) => n + c.dropped, 0);
          const droppedWarn = dropped
            ? `\nℹ️ ${dropped} submitted fix entry(ies) were dropped as outside their declared part ` +
              `(${cov.filter((c) => c.dropped).map((c) => c.file).join(", ")}) — normally an f-fixer ` +
              `guessing at a violation it was never shown.`
            : "";
          if (!unfixed) return droppedWarn;
          const never = cov.filter((c) => c.fixed === 0).map((c) => c.file);
          // Named, not counted: "start at part=0" re-serves the parts that are
          // already done and burns the one allowed retry before reaching the
          // part that actually has the gap.
          const split = cov
            .filter((c) => c.violations - c.fixed > 0)
            .map((c) => ({ file: c.file, ...unfixedFixParts(runId, c.file, cwd) }))
            .filter((c) => c.total > 1)
            // A split file with a gap must always name a part: submitFix refuses
            // an undeclared submission on one, so "spawn an f-fixer for this
            // file" with no part is an instruction nobody can carry out. The
            // per-part list can still be empty here — violations past
            // FIX_MAX_ITEMS belong to no part at all — so fall back to part 0.
            .map((c) => (c.parts.length ? c : { ...c, parts: [0] }));
          return (
            `\n⚠️ fcqFix is on but ${unfixed} violation(s) have no fix — they ship with the rule text only` +
            (never.length ? `; the fix pass produced nothing for ${never.join(", ")}` : "") +
            `.\nSpawn ONE subagent of type \`f-fixer\` for each of those files (f_review_fix_context / ` +
            `f_review_fix_submit), WAIT for them to return, then call f_review_finalize again — ` +
            `the report is rewritten with the fixes. Do this at most once.` +
            // Without a part these files re-serve part 0 and the retry cannot
            // reach the violations that are actually missing.
            (split.length
              ? `\nThese file(s) are fixed in parts — spawn one f-fixer for each part named here (and ` +
                `follow any further part a submit result names): ` +
                split
                  .map((c) => `${c.file} part=${c.parts.join(", part=")} (of ${c.total})`)
                  .join("; ") + `.`
              : "") +
            droppedWarn
          );
        })()
      : "";
  // "file(s)" stays the word for an unsplit run; a split run counts units and
  // says so, because its missing/partial names are segment ids.
  const unitWord = split ? "unit" : "file";
  const scope = split
    ? `${reviewed.length} unit(s) across ${meta.targets.length} file(s)`
    : `${reviewed.length} file(s)`;
  let response: string;
  if (missing.length) {
    response = (
      `⚠️ INCOMPLETE — ${reviewed.length}/${units.length} ${unitWord}(s) reviewed; missing: ${missing.join(", ")}.` +
      `${gate}${forcedWarn}${truncatedWarn} Partial report: ${path}\n` +
      `Re-spawn ONE f-reviewer subagent per missing ${unitWord} (same runId), then call f_review_finalize again. Do this at most once.`
    );
  } else if (qualityIncomplete) {
    response = (
      `⚠️ Run terminated — INCOMPLETE: ${reviewed.length}/${units.length} review artifact(s) present; ` +
      `${qualityReasons.join("; ")}.${gate}${forcedWarn}${truncatedWarn}${fixWarn} Report: ${path}`
    );
  } else {
    const fcqNote = fcqSummary ? ` (incl. ${fcqSummary.targetViolations} from fcq)` : "";
    response = `✅ Run complete — ${scope}, ${all.length} issue(s)${fcqNote}.${gate}${forcedWarn}${truncatedWarn}${fixWarn} Report: ${path}`;
  }
  if (scriptWarn) response += `\n${scriptWarn}`;
  await Bun.write(
    cachePath,
    JSON.stringify(
      {
        fingerprint,
        response,
        reportPath: path,
        reportHash: diskTextHash(absoluteOutputPath(path, cwd)) ?? "missing",
        terminal: missing.length === 0,
      },
      null,
      2
    )
  );
  return response;
}
