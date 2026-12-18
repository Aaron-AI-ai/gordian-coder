/**
 * What the judge subagent is shown: the change under review, the findings the
 * reviewer submitted, and the criteria to score them against.
 *
 * Every section is budgeted against JUDGE_CONTEXT_MAX_BYTES, because the judge
 * runs on the same context as the reviewer it is checking. When the change
 * alone cannot fit, the build fails with a JudgeContextOverflow rather than
 * silently handing over a truncated diff — a judge scoring a review of code it
 * only partly saw is worse than no judge.
 */

import { shownLines } from "../contract";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { type Finding } from "../contract";
import { buildDiffMap } from "./context";
import { afterRef, readFileAt, renderFileContent } from "../tools/read";
import { loadExtraRules, loadFrameworkGuide, renderExtraRules } from "../evidence/rubric";
import { readFcqFile, renderFcqEvidence, violationsForTarget } from "../evidence/fcq";
import { loadRun, resultUnit, type RunMeta } from "./artifact";
import { runDir, type PersistedFileReviewResult } from "./artifact";
import { planJudgeParts, type JudgePartPlan } from "./judge-parts";
import { fileDeclarations, targetPath, targetRange } from "./segment";
import {
  DEFAULT_JUDGE_THRESHOLD,
  artifactIdentity,
  type FileJudgment,
  type JudgeTerminal,
  type JudgeTruncation,
} from "./judge-store";

const DIFF_SCOPE_NOTE =
  "A defect in unchanged code that this change did not cause is not a coverage gap. " +
  "The reviewer may report a blocker that predates this change: verify it against its source " +
  "excerpt and do not refute it for being outside the diff.";

/** Cap on the change excerpt embedded in the judge context. */
const JUDGE_DIFF_MAX_BYTES = 10_000;

/** Whole-file lines shown to the judge before falling back to per-finding windows. */
const JUDGE_FILE_MAX_LINES = 2000;

/** Context lines around a finding whose line the capped excerpt did not show. */
const JUDGE_WINDOW = 25;

/**
 * Hard ceiling for the complete judge prompt.
 *
 * Bytes, not characters, and the same 45_000 the fix pass uses: the host
 * truncates a tool result before the model sees it (OpenCode's store cuts at
 * 51200 bytes) and the judge has no read tools to recover what was dropped. A
 * character budget silently doubles or triples in bytes on a file with Korean
 * comments, which is exactly where the judge would have been handed a cut
 * context while believing it complete.
 */
export const JUDGE_CONTEXT_MAX_BYTES = 45_000;

/** Section budgets leave room for the rules, identities, and instructions. */
const JUDGE_FINDINGS_MAX_BYTES = 20_000;

/** The change section, and so the whole-file base inside it. Sized to hold an
 * ordinary service class whole: a 400-line Java file renders to ~19_000 bytes,
 * and a base too small to hold it forced every finding into a window whose sum
 * then blew the same budget — a terminal INCOMPLETE for a file that fits. */
const JUDGE_CHANGE_MAX_BYTES = 24_000;

/** Cap on the authoritative-rules section (framework guide + glob-gated
 * project rules). Truncated, never rejected: a review judged against partial
 * rules still beats one judged against none. */
const JUDGE_RULES_MAX_BYTES = 8_000;

/** One scoring axis, kept apart from its rendered percentage: a part that
 * ships only some of them must renormalise the weights it shows. */
interface JudgeCriterion {
  title: string;
  /** Share of the full five-criteria rubric. */
  weight: number;
  /** First line follows "N. Title (W%) — "; the rest are indented under it. */
  body: string[];
}

const JUDGE_CRITERION_LIST: JudgeCriterion[] = [
  {
    title: "Validity",
    weight: 40,
    body: [
      `try to REFUTE each finding against the actual code shown.`,
      `A finding whose line/claim does not match the code is invalid.`,
    ],
  },
  {
    title: "Evidence",
    weight: 15,
    body: [
      `each finding states a concrete failure scenario`,
      `(input/state → wrong outcome), not just "this could be a problem".`,
    ],
  },
  {
    title: "Severity calibration",
    weight: 15,
    body: [
      `blockers/majors are truly that severe, and`,
      `real defects are not buried as minor/nit.`,
    ],
  },
  {
    title: "Actionability",
    weight: 10,
    body: [
      `every blocker/major carries an applicable fix`,
      `(\`asIs\` + \`toBe\`), not just a description of the problem.`,
    ],
  },
  {
    title: "Coverage",
    weight: 20,
    body: [
      `every significant part of the change was actually`,
      `examined; list unexamined areas in coverageGaps.`,
    ],
  },
];

/** Integer percentages that sum to exactly 100, largest remainder first. */
function renormalisedWeights(weights: number[]): number[] {
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  const exact = weights.map((weight) => (weight * 100) / total);
  const out = exact.map((value) => Math.floor(value));
  const slack = 100 - out.reduce((sum, value) => sum + value, 0);
  const byRemainder = exact
    .map((value, index) => ({ index, remainder: value - Math.floor(value) }))
    .sort((a, b) => b.remainder - a.remainder);
  for (let i = 0; i < slack; i++) {
    const at = byRemainder[i]!.index;
    out[at] = out[at]! + 1;
  }
  return out;
}

/**
 * The rubric as one prompt block, with the weights of the criteria actually
 * shipped renormalised to 100.
 *
 * A part told "criteria 1-4 only" under weights summing to 80 is scoring in a
 * 0-100 field against an 80-point rubric: the judge renormalises to that total
 * itself and every finding part comes back a fifth low — on top of which
 * `synthesiseParts` applies the 0.8 coverage split again. Passing the full list
 * reproduces the original percentages exactly, so an unsplit judge is unchanged.
 */
export function renderCriteria(criteria: JudgeCriterion[] = JUDGE_CRITERION_LIST): string {
  const weights = renormalisedWeights(criteria.map((criterion) => criterion.weight));
  return [
    `Evaluate the REVIEW, not the code. Score 0-100:`,
    ...criteria.flatMap((criterion, index) => [
      `${index + 1}. ${criterion.title} (${weights[index]}%) — ${criterion.body[0]}`,
      ...criterion.body.slice(1).map((line) => `   ${line}`),
    ]),
    ``,
    `Do NOT reward finding count — a clean file with zero findings can score 100.`,
    `Penalize noise: duplicates, style nits inflated to issues, hallucinated lines.`,
    `Prefer false negatives over false positives, matching the review's own rules.`,
  ].join("\n");
}

/** The judging rubric injected into every UNSPLIT judge context. Kept as data
 * so an offline evaluation script can reuse the exact same criteria. */
export const JUDGE_CRITERIA = renderCriteria();

/** Criteria 1-4, renormalised to 100 — what a finding part is scored against.
 * Criterion 5 belongs to the coverage part alone. */
const JUDGE_FINDING_CRITERIA = renderCriteria(JUDGE_CRITERION_LIST.slice(0, 4));

const byteLen = (s: string): number => Buffer.byteLength(s, "utf8");

/** Truncate to a UTF-8 byte budget, dropping a character split by the cut. */
function sliceBytes(s: string, max: number): string {
  if (byteLen(s) <= max) return s;
  const decoded = new TextDecoder("utf-8").decode(Buffer.from(s, "utf8").subarray(0, max));
  return decoded.replace(/\uFFFD$/, "");
}

export interface JudgeContextOverflow {
  reason: string;
}

export function contextOverflow(reason: string): JudgeContextOverflow {
  return { reason };
}

/** Structural, not "not a string": the part context below is an object too. */
export function isContextOverflow<T>(
  value: T | JudgeContextOverflow
): value is JudgeContextOverflow {
  return typeof value === "object" && value !== null && "reason" in value;
}

/** Merge overlapping finding windows so nearby anchors do not inject the same
 * source lines repeatedly. */
export function findingWindows(lines: number[], total: number): { start: number; end: number }[] {
  const windows: { start: number; end: number }[] = [];
  for (const line of [...new Set(lines)].sort((a, b) => a - b)) {
    const next = {
      start: Math.max(1, line - JUDGE_WINDOW),
      end: Math.min(total, line + JUDGE_WINDOW),
    };
    const previous = windows.at(-1);
    if (previous && next.start <= previous.end + 1) previous.end = Math.max(previous.end, next.end);
    else windows.push(next);
  }
  return windows;
}

/** The change being reviewed, as shown to the judge: a bounded base plus
 * merged windows around every finding anchor hidden by that base. If all
 * anchors cannot fit, fail closed instead of silently omitting evidence and
 * allowing a misleading PASS. */
export function changeExcerpt(
  meta: RunMeta,
  unit: string,
  cwd: string,
  findings: Finding[]
): string | JudgeContextOverflow {
  const file = targetPath(unit);
  const range = targetRange(unit);
  const ref = afterRef(meta.range);
  const content = readFileAt(cwd, ref, file);
  const totalLines = content === null ? 0 : content.replace(/\n$/, "").split("\n").length;
  let base = "";
  // Lines the base shows; null when it shows none (diff base, or no base).
  let shown: { start: number; end: number } | null = null;
  let needsWindows = false;
  // New-side lines an intact diff shows; findings elsewhere need their own window.
  let diffShown: Set<number> | null = null;

  if (meta.range && !meta.whole) {
    const diff = buildDiffMap(meta.range, [file], cwd)[file] ?? "";
    if (diff) {
      needsWindows = byteLen(diff) > JUDGE_DIFF_MAX_BYTES;
      base = needsWindows
        ? `${sliceBytes(diff, JUDGE_DIFF_MAX_BYTES)}\n… (diff truncated)`
        : diff;
      if (!needsWindows) diffShown = shownLines(diff);
    }
  }

  if (!base) {
    if (content === null) {
      base = `Error: file not found: ${file}. The reviewed source is unavailable.`;
    } else {
      // A segment unit's base is its own window, numbered with real line
      // numbers; a file unit's base is the whole file. Either is shown whole or
      // not at all (see below).
      const span = range ?? { start: 1, end: totalLines };
      const spanLines = span.end - span.start + 1;
      const rendered = renderFileContent(
        file,
        content,
        span.start,
        span.end,
        Math.min(spanLines, JUDGE_FILE_MAX_LINES),
        JUDGE_CHANGE_MAX_BYTES
      );
      // The reader caps characters; the budget is bytes. A multi-byte source
      // can pass its cap and still overrun, so measure the cut here too.
      const whole =
        spanLines <= JUDGE_FILE_MAX_LINES &&
        !rendered.includes("IS_TRUNCATED: true") &&
        byteLen(rendered) <= JUDGE_CHANGE_MAX_BYTES;
      // Whole or nothing. A partial base is a prefix the finding windows below
      // re-render line for line, and paying for it twice is what turned a file
      // that fits into a terminal INCOMPLETE. Without it the windows own the
      // whole change budget and the header says what is visible.
      base = whole ? rendered : "";
      shown = whole ? span : null;
      needsWindows = !whole;
    }
  }

  // Unreachable while both sources are byte-capped at or below the change
  // budget above. Kept as the guard on that invariant: raise either cap past
  // the change budget and this is what stops a partial excerpt from reaching
  // the judge.
  if (byteLen(base) > JUDGE_CHANGE_MAX_BYTES) {
    return contextOverflow(`the base change excerpt exceeds ${JUDGE_CHANGE_MAX_BYTES} bytes`);
  }
  // A segment base is complete for ITS window, but a finding anchored outside
  // it (a declaration inFileRelated surfaced from elsewhere in the file) still
  // needs its own window — otherwise the judge refutes it against absence. A
  // truncated diff has no reliable line coverage, so there every anchored
  // finding receives a window; an intact diff base returns as-is.
  const outside = (line: number): boolean =>
    diffShown ? !diffShown.has(line) && line <= totalLines : !shown || line < shown.start || line > shown.end;
  const hiddenLines =
    shown || needsWindows || diffShown
      ? findings
          .map((finding) => finding.line)
          .filter((line): line is number => line !== undefined && outside(line))
      : [];
  if (!needsWindows && !hiddenLines.length) return base;
  if (content === null) {
    return contextOverflow("the capped change excerpt requires finding windows but source is unavailable");
  }

  if (needsWindows) {
    // Once any part of the change is hidden, a clean review has no anchors from
    // which to recover the omitted code, and an unanchored finding cannot be
    // checked against a targeted window. Letting either case continue would let
    // a judge see only the prefix and still award PASS/complete coverage.
    if (!findings.length) {
      return contextOverflow(
        "the change excerpt is truncated and the zero-finding review has no anchors for the omitted code"
      );
    }
    const unanchored = findings.filter((finding) => finding.line === undefined).length;
    if (unanchored) {
      return contextOverflow(
        `the change excerpt is truncated and ${unanchored} finding(s) have no line anchor`
      );
    }
  }
  if (!hiddenLines.length) return base;

  const assemble = (withBase: string, lines: number[]): { text: string; count: number } => {
    const windows = findingWindows(lines, totalLines).map(({ start, end }) =>
      renderFileContent(file, content, start, end, end - start + 1, JUDGE_CHANGE_MAX_BYTES)
    );
    const text = [
      withBase,
      withBase
        ? `### Excerpts around finding lines the capped excerpt above does not show`
        : `### ${file} is ${totalLines} lines — too large to show whole; excerpts around every finding line`,
      `(judge these findings against the windows below, not against absence:\n` +
        `code outside these ranges was not shown to you and is not a coverage gap)`,
      ...windows,
    ]
      .filter(Boolean)
      .join("\n\n");
    return { text, count: windows.length };
  };

  let { text: excerpt, count } = assemble(base, hiddenLines);
  if (byteLen(excerpt) > JUDGE_CHANGE_MAX_BYTES && base && shown) {
    // The base fit on its own but not beside the windows — a 500-line segment
    // renders to ~23 KB and leaves no room for even one. Same rule as a file
    // too large for the base: drop it and let windows around EVERY anchored
    // finding own the budget. Unanchored findings would then be judged
    // against nothing, so they keep the fail-closed path below.
    const anchored = findings
      .map((finding) => finding.line)
      .filter((line): line is number => line !== undefined);
    if (anchored.length === findings.length) {
      ({ text: excerpt, count } = assemble("", anchored));
    }
  }
  // The windows are extra evidence on an intact diff: never worth failing the file for.
  if (byteLen(excerpt) > JUDGE_CHANGE_MAX_BYTES && diffShown) return base;
  if (byteLen(excerpt) > JUDGE_CHANGE_MAX_BYTES) {
    return contextOverflow(
      `${count} merged finding window(s) plus the base exceed ${JUDGE_CHANGE_MAX_BYTES} bytes`
    );
  }
  return excerpt;
}

export function overflowContext(file: string, revision: number, reason: string): string {
  return (
    `⚠️ Judge context INCOMPLETE for ${file} review revision ${revision}: ${reason}. ` +
    `The bounded context cannot show every finding and its evidence within ${JUDGE_CONTEXT_MAX_BYTES} bytes. ` +
    `This artifact is now terminal Judge INCOMPLETE — Do NOT call f_review_judge or re-spawn it, ` +
    `because a partial judgment must never PASS. Continue with the remaining files, then call ` +
    `f_review_finalize; the run fails closed as INCOMPLETE.`
  );
}

export function contextOverflowTerminal(
  review: PersistedFileReviewResult,
  reason: string
): JudgeTerminal {
  return {
    status: "judge-incomplete",
    reviewRevision: review.revision,
    reviewArtifactHash: artifactIdentity(review),
    reason: `bounded judge context unavailable: ${reason}`,
    at: new Date().toISOString(),
  };
}

/**
 * The rulebook the reviewer was held to, as shown to the judge.
 *
 * Without it the judge scores against general best practice and rejects
 * correct rule-based findings as style preferences — observed as "Spring
 * supports @RequiredArgsConstructor, this is not a blocker" against a project
 * whose authoritative guide forbids exactly that, sinking every file below the
 * threshold no matter how many rework rounds ran.
 *
 * Mirrors what the reviewer's prompt injects (framework guide + glob-gated
 * project rules) minus the category rubric: `JUDGE_CRITERIA` already defines
 * scoring, and handing the judge the review checklist invites it to re-review
 * the code instead of judging the review.
 */
export function authoritativeRules(file: string, cwd: string): string {
  const body = [loadFrameworkGuide(cwd), renderExtraRules(loadExtraRules(cwd), file)]
    .map((section) => section.trim())
    .filter(Boolean)
    .join("\n\n");
  if (!body) return "";
  const capped =
    byteLen(body) > JUDGE_RULES_MAX_BYTES
      ? `${sliceBytes(body, JUDGE_RULES_MAX_BYTES)}\n… (rules truncated)`
      : body;
  return [
    `### Authoritative project rules (the reviewer was REQUIRED to follow these)`,
    `A finding that correctly applies a rule below is VALID even when it`,
    `contradicts general best practice. Do not penalize it as a style`,
    `preference, an outdated pattern, or a framework misunderstanding. These`,
    `rules are not up for debate — judge only whether the reviewer applied them`,
    `correctly to this file.`,
    ``,
    capped,
    ``,
  ].join("\n");
}

/**
 * Which part of a split judgment a prompt covers.
 *
 * Carried instead of a pre-rendered label so the planner's size measurement and
 * the real assembly render the SAME wording: a placeholder label shorter than
 * the final one lets a part measure under budget and ship over it.
 */
interface JudgePartScope {
  /** 0-based, and exactly what the judge must send back as `part`. */
  number: number;
  total: number;
}

export function buildJudgePrompt(
  meta: RunMeta,
  result: PersistedFileReviewResult,
  judgment: FileJudgment,
  cwd: string,
  indices?: number[],
  scope?: JudgePartScope
): string | JudgeContextOverflow {
  // The judge answers by index, so a part must show the ORIGINAL review index
  // of every finding it carries — a bare subset renumbers from 0 and the
  // verdicts come back pointing at the wrong findings.
  const scopedIndices = indices ?? result.findings.map((_, index) => index);
  const scoped: Finding[] = scopedIndices.map((index) => result.findings[index]!);
  const scopedEntries = scopedIndices.map((index, at) => ({ index, ...scoped[at]! }));
  const findingsJson = JSON.stringify(scopedEntries, null, 2);
  if (byteLen(findingsJson) > JUDGE_FINDINGS_MAX_BYTES) {
    return contextOverflow(
      `${scoped.length} serialized finding(s) exceed ${JUDGE_FINDINGS_MAX_BYTES} bytes`
    );
  }

  // The unit is what the verdict is filed under and what the judge must send
  // back; the real path is only for reading source and rules.
  const unit = resultUnit(result);
  const range = targetRange(unit);
  const excerpt = changeExcerpt(meta, unit, cwd, scoped);
  if (isContextOverflow(excerpt)) return excerpt;

  const round = judgment.attempts.length + 1;
  const threshold = meta.judgeThreshold ?? DEFAULT_JUDGE_THRESHOLD;
  // The judge must see the list AND the same instructions the reviewer was
  // given — `meta.fcqFix` included. Without the flag it read "give the fix for
  // CRITICAL/MAJOR hits" while the reviewer had been told a separate pass owns
  // every fix, and scored the reviewer against an instruction it never got.
  // Scoped to the unit's window, exactly as the reviewer saw it.
  const fcq =
    meta.fcq?.status === "ok"
      ? renderFcqEvidence(
          violationsForTarget(readFcqFile(runDir(meta.runId, cwd), result.file), unit),
          meta.fcqFix
        )
      : "";
  const prompt = [
    `You are judging the review of ${result.file}${range ? ` lines ${range.start}-${range.end}` : ""} (run ${meta.runId}, judge round ${round})` +
      (scope ? ` — part ${scope.number + 1}/${scope.total}.` : `.`),
    ...(scope
      ? [
          `Judge ONLY the findings listed below, by the index each one carries.`,
          `Criteria 1-4 only: a separate part scores coverage against the whole`,
          `file, so do NOT report coverage gaps here.`,
        ]
      : []),
    `Score threshold: ${threshold} (score < ${threshold} ⇒ the review is sent back for rework).`,
    ``,
    `### Criteria`,
    scope ? JUDGE_FINDING_CRITERIA : JUDGE_CRITERIA,
    ``,
    authoritativeRules(result.file, cwd),
    ...(fcq
      ? [
          `### Static analysis already applied`,
          `The reviewer was instructed NOT to re-report these; do not count them as coverage gaps.`,
          ...(meta.fcqFix
            ? [
                `A separate fix pass writes their corrected code, so the reviewer owed you`,
                `NO fix for them. A review that only restates these rules, however, has`,
                `added nothing this run did not already have — score it accordingly.`,
              ]
            : []),
          fcq,
          ``,
        ]
      : []),
    `### The change under review`,
    ...(meta.range && !meta.whole ? [DIFF_SCOPE_NOTE] : []),
    excerpt,
    ``,
    `### The submitted review (findings to judge, by index)`,
    findingsJson,
    ``,
    ...(scope
      ? [
          `Judge every finding by its index AS NUMBERED ABOVE, then call f_review_judge`,
          `with runId="${meta.runId}", file="${unit}", part=${scope.number}, your`,
          `findingJudgments, coverageGaps=[] (another part scores coverage), score, and`,
          `feedback. Feedback must be concrete, numbered instructions the next reviewer`,
          `can follow (required when the score is below the threshold).`,
        ]
      : [
          `Judge every finding by its index, list coverage gaps, then call f_review_judge`,
          `with runId="${meta.runId}", file="${unit}", your findingJudgments, coverageGaps,`,
          `score, and feedback. Feedback must be concrete, numbered instructions the`,
          `next reviewer can follow (required when the score is below the threshold).`,
        ]),
  ].join("\n");
  return byteLen(prompt) <= JUDGE_CONTEXT_MAX_BYTES
    ? prompt
    : contextOverflow(`the assembled judge prompt is ${byteLen(prompt)} bytes`);
}

/** Cap on one finding-summary line. The coverage part needs the anchor and the
 * rule, never the finding's prose — that is another part's job. */
const COVERAGE_SUMMARY_MAX_CHARS = 120;

/**
 * This review's part plan. It measures by assembling the real prompt, so it is
 * deterministic on the same inputs — submission validation recomputes it and
 * checks the submitted part against the index set it names.
 *
 * O(n) assemblies, each re-reading the source. Accepted: findings are capped at
 * 50 and this runs once per judge spawn.
 */
export function judgePartPlanFor(
  meta: RunMeta,
  result: PersistedFileReviewResult,
  judgment: FileJudgment,
  cwd: string
): JudgePartPlan {
  // The widest part numbering this review could produce, so the measured
  // prompt is never shorter than the one actually built.
  const widest: JudgePartScope = { number: result.findings.length, total: result.findings.length + 1 };
  const measure = (indices: number[]): number => {
    const prompt = buildJudgePrompt(meta, result, judgment, cwd, indices, widest);
    // Assembly failing at all means the budget is already lost; report it as
    // over budget so the planner splits further instead of shipping it.
    return isContextOverflow(prompt) ? Number.MAX_SAFE_INTEGER : byteLen(prompt);
  };
  return planJudgeParts(result.findings.length, measure, JUDGE_CONTEXT_MAX_BYTES);
}

/** A part's prompt, plus what its judge was NOT shown. */
export interface JudgePartContext {
  prompt: string;
  /** Set when this part scored less than the whole change. */
  truncated?: JudgeTruncation;
}

/** One part's prompt, as a plain string. */
export function buildPartPrompt(
  meta: RunMeta,
  result: PersistedFileReviewResult,
  judgment: FileJudgment,
  cwd: string,
  part: number,
  plan: JudgePartPlan
): string | JudgeContextOverflow {
  const built = buildPartContext(meta, result, judgment, cwd, part, plan);
  return isContextOverflow(built) ? built : built.prompt;
}

/** One part's prompt. `part === plan.findingParts.length` is the coverage part. */
export function buildPartContext(
  meta: RunMeta,
  result: PersistedFileReviewResult,
  judgment: FileJudgment,
  cwd: string,
  part: number,
  plan: JudgePartPlan
): JudgePartContext | JudgeContextOverflow {
  const total = plan.findingParts.length + (plan.hasCoveragePart ? 1 : 0);
  if (!Number.isInteger(part) || part < 0 || part >= total) {
    return contextOverflow(`part ${part} does not exist (this review has ${total} part(s))`);
  }
  // An unsplit review gets exactly the prompt it has always got: one judge sees
  // the whole file and scores all five criteria, and parts never surface.
  if (total === 1) {
    const whole = buildJudgePrompt(meta, result, judgment, cwd);
    // The one case with no way back: a CLEAN review of a file too large for the
    // bounded base has no finding anchors from which to recover the code the
    // base could not show, so the ordinary prompt fails closed on the anchor
    // guard above and the file is lost to a terminal INCOMPLETE. Judging
    // coverage over the lines that do fit beats not judging it at all.
    // Conditioned on the overflow, not on the finding count: a clean file small
    // enough to be shown whole keeps its unchanged 5-criteria judging, and
    // synthesiseParts scores either shape correctly (no findings ⇒
    // coverage.score). A review WITH findings never takes this path — dropping
    // its findings from judging to salvage the prompt would silently pass them.
    if (result.findings.length || !isContextOverflow(whole)) {
      return isContextOverflow(whole) ? whole : { prompt: whole };
    }
    return coveragePrompt(meta, result, cwd, part, total);
  }
  if (part < plan.findingParts.length) {
    const prompt = buildJudgePrompt(meta, result, judgment, cwd, plan.findingParts[part], {
      number: part,
      total,
    });
    return isContextOverflow(prompt) ? prompt : { prompt };
  }
  return coveragePrompt(meta, result, cwd, part, total);
}

/** What the coverage judge was actually shown. `whole` is the entire change;
 * `outline` is every declaration without its body; `partial` is a leading cut. */
type CoverageView = {
  text: string;
  /** How far into the change the view reaches — what the heading claims. */
  shownTo: number;
  kind: "whole" | "outline" | "partial";
  /** Declarations listed, for `outline`. */
  declared?: number;
};

/**
 * The file as a declaration outline: every declared symbol with the line it
 * starts on, and no bodies.
 *
 * Spec §2 asks the coverage part for 파일 구조 — file structure — and the byte
 * cap on raw leading lines is not that: on the spec's own 1431-line case it
 * shows roughly the first 497, so criterion 5 (a fifth of the verdict) is
 * scored over a third of the file and the rest is reported back as unexamined.
 * A whole-file outline fits the same file in a few KB.
 *
 * `null` when the file yields no declarations — `fileDeclarations` knows the
 * TS/JS/Python shapes, so a Java or Kotlin source comes back empty — or when
 * the outline is itself too big. Either way the leading-lines outline stays as
 * the fallback: worse, but never worse than nothing.
 */
function declarationOutline(
  file: string,
  content: string,
  totalLines: number,
  budget: number,
  /** The unit's window. A segment unit lists only the declarations inside
   * it: the other segments are other units' reviews, and listing their
   * symbols here reads as areas THIS reviewer skipped. */
  lo = 1,
  hi = totalLines
): string | null {
  const declared = [...fileDeclarations(content)]
    .filter(([, line]) => line >= lo && line <= hi)
    .sort((a, b) => a[1] - b[1]);
  if (!declared.length) return null;
  const scope = lo === 1 && hi === totalLines ? "this file" : `lines ${lo}-${hi} of this file`;
  const text = [
    `File: ${file} (Total lines: ${totalLines}${lo === 1 && hi === totalLines ? "" : `; this unit: lines ${lo}-${hi}`})`,
    `DECLARATION OUTLINE — every symbol ${scope} declares, and its line.`,
    ...declared.map(([name, line]) => `L${line}: ${name}`),
  ].join("\n");
  return byteLen(text) <= budget ? text : null;
}

/**
 * The file as shown to the coverage judge: whole when it fits the byte budget,
 * else a declaration outline of the whole file, else the longest leading run of
 * lines that fits, plus how far that run actually reaches.
 *
 * `renderFileContent` caps CHARACTERS, so a byte budget cannot be handed to it
 * as `maxChars`: a multi-byte source overruns it, and — worse — its character
 * cut leaves the header still advertising `LINE_RANGE: 1-2000` while the body
 * stops around line 1000. Asking "was every significant part examined?" under a
 * heading that claims lines the judge never saw is how a clean review earns
 * fabricated coverage gaps and a guaranteed rework. So the line count is scaled
 * to the budget here and the range is reported honestly by the caller.
 */
function coverageOutline(
  file: string,
  content: string,
  totalLines: number,
  budget: number,
  /** The unit's window: a segment's own lines, or the whole file. `shownTo`
   * counts lines from `lo`. */
  lo = 1,
  hi = totalLines
): CoverageView {
  // An explicit end line with a matching line cap and no character cap: the
  // renderer then truncates nothing, so its header describes what is really there.
  const render = (lines: number): string =>
    renderFileContent(file, content, lo, lo + lines - 1, lines, Number.POSITIVE_INFINITY);

  let shownTo = hi - lo + 1;
  let text = render(shownTo);
  if (byteLen(text) <= budget) return { text, shownTo, kind: "whole" };

  const outline = declarationOutline(file, content, totalLines, budget, lo, hi);
  if (outline) {
    return {
      text: outline,
      shownTo: hi - lo + 1,
      kind: "outline",
      declared: outline.split("\n").length - 2,
    };
  }

  // Shrink by the measured bytes-per-line ratio rather than a line at a time.
  // The estimate only ever undershoots (the header is a fixed cost the ratio
  // charges to the body), so this converges in two or three passes.
  while (shownTo > 1 && byteLen(text) > budget) {
    shownTo = Math.max(1, Math.floor((shownTo * budget) / byteLen(text)) - 1);
    text = render(shownTo);
  }
  return { text, shownTo, kind: "partial" };
}

/**
 * The coverage-only part: the file and a one-line-per-finding index, scored
 * against criterion 5 alone. The finding bodies (message/asIs/toBe) stay out —
 * what is judged here is not whether a finding holds but which areas the review
 * never looked at, and the bodies are exactly what did not fit.
 */
function coveragePrompt(
  meta: RunMeta,
  result: PersistedFileReviewResult,
  cwd: string,
  part: number,
  total: number
): JudgePartContext | JudgeContextOverflow {
  const ref = afterRef(meta.range);
  const content = readFileAt(cwd, ref, result.file);
  if (content === null) {
    return contextOverflow(`source unavailable for the coverage part of ${result.file}`);
  }
  const totalLines = content.replace(/\n$/, "").split("\n").length;
  // Coverage is judged over the unit's own window: a segment's lines, or the
  // whole file. The verdict is filed under the unit, so the call names it.
  const unit = resultUnit(result);
  const range = targetRange(unit);
  const lo = range?.start ?? 1;
  const hi = range?.end ?? totalLines;
  const summary = result.findings.length
    ? result.findings.map((finding, index) =>
        `  ${index}. L${finding.line ?? "?"} [${finding.severity}] ${finding.rule}`.slice(
          0,
          COVERAGE_SUMMARY_MAX_CHARS
        )
      )
    : ["  (no findings — the review reported no problem in this file)"];
  const threshold = meta.judgeThreshold ?? DEFAULT_JUDGE_THRESHOLD;

  const assemble = (heading: string[], outline: string): string =>
    [
      `You are judging the review of ${result.file}${range ? ` lines ${lo}-${hi}` : ""} (run ${meta.runId})` +
        (total > 1 ? ` — part ${part + 1}/${total}: COVERAGE ONLY.` : ` — COVERAGE ONLY.`),
      `Score threshold: ${threshold}.`,
      ``,
      // There are no other parts in the 1/1 salvage: the review reported no
      // findings and this is the only judge the file gets.
      ...(total > 1
        ? [`Other parts have already scored the individual findings. Your ONLY job is`, `criterion 5:`]
        : [`This review reported no findings. Your ONLY job is criterion 5:`]),
      `Coverage — was every significant part of this change actually examined?`,
      ``,
      `Score 0-100 for coverage alone, and list every unexamined significant area`,
      `in coverageGaps. Do NOT re-judge the findings themselves.`,
      ``,
      authoritativeRules(result.file, cwd),
      ...heading,
      outline,
      ``,
      `### What the review reported (index, line, severity, rule)`,
      ...summary,
      ``,
      `Call f_review_judge with runId="${meta.runId}", file="${unit}", part=${part},`,
      `findingJudgments=[] (this part judges no findings), your coverageGaps, your`,
      `coverage score, and feedback naming what a next reviewer must examine.`,
    ].join("\n");

  // The same branch changeExcerpt takes. Without it the coverage judge was
  // handed the whole file in diff mode and asked whether every significant part
  // of THIS CHANGE was examined — over code that was never in scope. It duly
  // reported the untouched remainder as gaps, the merged payload clamped to
  // threshold - 1, and the file rode the rework cap to terminal INCOMPLETE.
  const diff =
    meta.range && !meta.whole ? (buildDiffMap(meta.range, [result.file], cwd)[result.file] ?? "") : "";

  const wholeHeading = diff
    ? [`### The change under review (diff)`, DIFF_SCOPE_NOTE]
    : range
      ? [`### The file under review (lines ${lo}-${hi} of ${totalLines} — this unit's segment)`]
      : [`### The file under review (${totalLines} lines)`];
  // Coverage is the one criterion that can be answered wrongly by omission, so
  // a partial outline must say so — otherwise the judge reports every unshown
  // line as an unexamined area the reviewer skipped.
  const partialHeading = (shownTo: number, of: number): string[] =>
    diff
      ? [
          `### The change under review (diff) — the first ${shownTo} of ${of} diff lines`,
          `The rest of the diff was NOT shown to you and is outside what you can`,
          `judge. Do not score it as examined, and do not report it as a coverage`,
          `gap — judge coverage only over the diff below.`,
        ]
      : [
          `### The file under review — lines ${lo}-${lo + shownTo - 1} of ${range ? `${lo}-${hi}` : of}`,
          `Lines ${lo + shownTo}-${lo + of - 1} were NOT shown to you and are outside what`,
          `you can judge. Do not score them as examined, and do not report them as`,
          `coverage gaps — judge coverage only over the lines below.`,
        ];

  const outlineHeading = range
    ? [
        `### The file under review — lines ${lo}-${hi} of ${totalLines}, STRUCTURE ONLY`,
        `This unit's segment is too large to show whole, so below is every symbol`,
        `it declares with the line it starts on — no bodies. Judge coverage over`,
        `that structure: which declared areas the review never looked at. Lines`,
        `outside ${lo}-${hi} belong to other units and are NOT coverage gaps here.`,
        `Do NOT report a declaration as a gap merely because you cannot see its body.`,
      ]
    : [
        `### The file under review — ${totalLines} lines, STRUCTURE ONLY`,
        `The file is too large to show whole, so below is every symbol it declares`,
        `with the line it starts on — no bodies. Judge coverage over that structure:`,
        `which declared areas the review never looked at. Do NOT report a`,
        `declaration as a gap merely because you cannot see its body.`,
      ];

  const of = diff ? diff.replace(/\n$/, "").split("\n").length : hi - lo + 1;
  // Everything except the outline, measured with the longest heading variant,
  // so what is left over is a budget the assembled prompt cannot exceed.
  const budget = Math.min(
    JUDGE_CHANGE_MAX_BYTES,
    JUDGE_CONTEXT_MAX_BYTES -
      Math.max(
        byteLen(assemble(partialHeading(of, of), "")),
        byteLen(assemble(outlineHeading, ""))
      )
  );
  if (budget <= 0) {
    return contextOverflow(
      `the rules and finding summary for ${result.file} leave no room for the change itself`
    );
  }

  const view = diff
    ? diffOutline(diff, of, budget)
    : coverageOutline(result.file, content, totalLines, budget, lo, hi);
  const heading =
    view.kind === "whole"
      ? wholeHeading
      : view.kind === "outline"
        ? outlineHeading
        : partialHeading(view.shownTo, of);
  const prompt = assemble(heading, view.text);
  if (byteLen(prompt) > JUDGE_CONTEXT_MAX_BYTES) {
    return contextOverflow(`the assembled coverage prompt is ${byteLen(prompt)} bytes`);
  }
  // What the judge did NOT see, recorded so a later reader can tell a salvaged
  // coverage-only PASS from one made over the whole change.
  const truncated: JudgeTruncation | undefined =
    view.kind === "whole"
      ? undefined
      : view.kind === "outline"
        ? { view: "outline", shown: view.declared ?? 0, total: hi - lo + 1 }
        : { view: diff ? "diff" : "lines", shown: view.shownTo, total: of };
  return truncated ? { prompt, truncated } : { prompt };
}

/** The diff as the coverage judge sees it: whole when it fits the byte budget,
 * else its leading lines. The half line a byte cut leaves is dropped, so the
 * reported count matches what is actually there. */
function diffOutline(diff: string, totalDiffLines: number, budget: number): CoverageView {
  if (byteLen(diff) <= budget) return { text: diff, shownTo: totalDiffLines, kind: "whole" };
  const kept = sliceBytes(diff, budget).split("\n");
  const text = kept.length > 1 ? kept.slice(0, -1).join("\n") : kept.join("\n");
  return { text, shownTo: text.split("\n").length, kind: "partial" };
}
