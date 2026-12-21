/**
 * Output location resolution + report rendering/writing.
 *
 * Reports and manifests live in separate trees:
 *   report   → --output param > .f-review.json "output" > .fico/report/f-review/
 *   manifest → .fico/f-review/manifest/ (fixed)
 * A directory report target gets its own `report-<date>-<label>/review.md`;
 * every caller's label carries its runId or session id, so one run/session
 * owns one directory and a re-finalize rewrites it in place. A file target is
 * used as-is (and is overwritten). Nothing else in the folder is moved or touched.
 */

import { existsSync, statSync, readdirSync, readFileSync } from "node:fs";
import { join, isAbsolute } from "node:path";
import { loadConfig } from "../config";
import { localFileStamp, localTimestamp } from "../../time";
import { SEVERITIES, dedentCode, findingSource, splitFix, verdict, type Finding, type FindingSource, type Severity } from "../contract";
import { renderHtmlReport, type ReportContext } from "./html";

const DEFAULT_REPORT_DIR = ".fico/report/f-review/";
const DEFAULT_MANIFEST_DIR = ".fico/f-review/manifest/";
// Reports lived here before everything moved under .fico; the baseline still
// reads it until the first report lands in the new default.
const LEGACY_REPORT_DIR = "fcq/report/f-review/";

function isDirSync(p: string): boolean {
  return existsSync(p) && statSync(p).isDirectory();
}

/** Human-readable local timestamp (with offset and zone) recorded in the
 * manifest body and the report's Review Context. */
export function manifestTimestamp(d: Date = new Date()): string {
  return localTimestamp(d);
}

/** Filesystem-safe label used when no commit sha is available:
 * `yyyy-mm-dd_hh-mm-ss`, local. */
export function defaultLabel(d: Date = new Date()): string {
  const s = localFileStamp(d); // yyyymmdd-hhmmss
  return `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}_${s.slice(9, 11)}-${s.slice(11, 13)}-${s.slice(13, 15)}`;
}

/** `report-<id>`, with the local `yyyymmdd` of `d` in front unless `id`
 * already starts with a date (an f-log run id or a no-git label). Shared by
 * f-review and f-log so every run writes into a directory of its own. */
export function reportDirName(id: string, d: Date = new Date()): string {
  return /^\d{4}-?\d{2}-?\d{2}/.test(id) ? `report-${id}` : `report-${localFileStamp(d).slice(0, 8)}-${id}`;
}

/** `d` dates the directory (pass the run's start so a re-finalize lands in
 * the same one); only the day is used, the label already names the run. */
export function resolveOutputPath(
  opt: string | undefined,
  label: string,
  cwd: string = process.cwd(),
  d: Date = new Date()
): string {
  const p = opt ?? loadConfig(cwd).output ?? DEFAULT_REPORT_DIR;
  const full = isAbsolute(p) ? p : join(cwd, p);
  const looksDir = p.endsWith("/") || isDirSync(full);
  return looksDir ? join(p, reportDirName(label, d), "review.md") : p;
}

/** Manifest path — its own fixed tree, independent of the report location. */
export function resolveManifestPath(label: string): string {
  return join(DEFAULT_MANIFEST_DIR, `review-${label}-targets.md`);
}

function counts(all: Finding[]): string {
  const by = (s: string) => all.filter((f) => f.severity === s).length;
  return `blocker ${by("blocker")}, major ${by("major")}, minor ${by("minor")}, nit ${by("nit")}`;
}

/** Per-category tallies for the summary, skipping empty categories. */
function categoryCounts(all: Finding[]): string {
  const by = new Map<string, number>();
  for (const f of all) by.set(f.category, (by.get(f.category) ?? 0) + 1);
  return [...by].map(([c, n]) => `${c} ${n}`).join(", ");
}

interface ReportLabels {
  title: string;
  findings: (n: number) => string;
  noIssues: string;
  header: string;
  existing: string; // marker for findings already present in the baseline report
  seeBelow: string; // table cell standing in for a multi-line suggestion
  detailsTitle: string; // heading of the section holding those suggestions
  asIs: string; // label above the offending code
  toBe: string; // label above the corrected code
  source: Record<FindingSource, string>; // trailing column: who found it
}

/** Source labels are shared across languages — "AI"/"fcq" are names, not prose. */
const SOURCE_LABELS: Record<FindingSource, string> = { ai: "AI", fcq: "fcq", merged: "fcq+AI" };

const LABELS: Record<string, ReportLabels> = {
  ko: {
    title: "# 코드 리뷰 리포트",
    findings: (n) => `**${n}건 발견**`,
    noIssues: "_이슈 없음._",
    header: "| 심각도 | 분류 | 라인 | 규칙 | 내용 | 제안 | 출처 |",
    source: SOURCE_LABELS,
    existing: "기존",
    seeBelow: "↓ 아래 참조",
    detailsTitle: "제안 상세",
    asIs: "현재 코드 (AS-IS)",
    toBe: "수정 코드 (TO-BE)",
  },
  en: {
    title: "# Code Review Report",
    findings: (n) => `**${n} finding(s)**`,
    noIssues: "_No issues._",
    header: "| severity | category | line | rule | message | suggestion | source |",
    source: SOURCE_LABELS,
    existing: "existing",
    seeBelow: "↓ see below",
    detailsTitle: "Suggestions",
    asIs: "AS-IS",
    toBe: "TO-BE",
  },
  ja: {
    title: "# コードレビューレポート",
    findings: (n) => `**${n}件検出**`,
    noIssues: "_問題なし。_",
    header: "| 深刻度 | 分類 | 行 | ルール | 内容 | 提案 | 出処 |",
    source: SOURCE_LABELS,
    existing: "既存",
    seeBelow: "↓ 下記参照",
    detailsTitle: "提案の詳細",
    asIs: "現状 (AS-IS)",
    toBe: "修正後 (TO-BE)",
  },
};

/** Escape a value for a markdown table cell: pipes and newlines. */
function cell(s: string): string {
  return s.replace(/\|/g, "\\|").replace(/\r?\n/g, "<br>");
}

/** A fix carrying real code (or any multi-line text) cannot live in a table
 * cell: markdown has no cell newline, so cell() flattens it into a wall of
 * `<br>` that is unreadable and unpastable. Those move under the table as
 * their own block; single-line fixes stay inline where they read fine. */
function isBlockSuggestion(s: string | undefined): s is string {
  return !!s && /\r?\n/.test(s);
}

/** Fence a code block, unless the model already fenced it (a double fence
 * renders the backticks as literal text).
 *
 * Every line gets a box, one-liners included: `asIs` and `toBe` now only ever
 * hold code. They briefly held prose too — fcq's rule description stood in as
 * a violation's TO-BE — and one-line values were left bare to avoid styling a
 * requirement as something to paste. That prose lives in `message` now, so the
 * exception is gone and a one-line fix reads like the code it is. */
function fenced(code: string, lang: string): string {
  // A fence the model wrote is unwrapped, not kept: its lines are dropped
  // and the code is re-fenced here so the dedent below applies to every
  // snippet alike and no double fence ever renders as literal backticks.
  // Its language tag, when it gave one, is kept — the model saw the code.
  const tagged = /^\s*```(\w+)/m.exec(code)?.[1];
  const body = dedentCode(
    code
      .split("\n")
      .filter((line) => !/^\s*```/.test(line))
      .join("\n")
  );
  return `\`\`\`${tagged ?? lang}\n${body}\n\`\`\``;
}

/** Language tag for the fence, from the reviewed file's extension. */
function fenceLang(file: string): string {
  const ext = file.slice(file.lastIndexOf(".") + 1).toLowerCase();
  return { java: "java", ts: "ts", tsx: "tsx", js: "js", jsx: "jsx", py: "python",
    kt: "kotlin", go: "go", rb: "ruby", cs: "csharp", sql: "sql", xml: "xml",
    yml: "yaml", yaml: "yaml", json: "json" }[ext] ?? "";
}

/** AS-IS and TO-BE as separate labelled blocks.
 *
 * They used to be one string in one box: unreadable, and the corrected code
 * was the half that got cut when the shared budget ran out. Each is now its
 * own fenced block, so the fix can be read and pasted on its own. */
function fixBlocks(f: Finding, L: ReportLabels): string[] {
  const { asIs, toBe } = splitFix(f);
  const lang = fenceLang(f.file);
  const out: string[] = [];
  if (asIs) out.push(`**${L.asIs}**`, "", fenced(asIs, lang), "");
  if (toBe) out.push(`**${L.toBe}**`, "", fenced(toBe, lang), "");
  return out;
}

// ── baseline (previous-report) support ───────────────────────────

/** Key identifying a finding across reviews: report file heading + rule.
 * `rule` goes through cell() so keys built from raw findings match keys
 * parsed back out of a rendered report. */
export function baselineKey(file: string, rule: string): string {
  return `${file}\u001f${cell(rule).trim()}`;
}

/** Parse (file, rule) keys out of a rendered report's tables. */
export function parseReportKeys(md: string): Set<string> {
  const keys = new Set<string>();
  let file = "";
  let inFence = false;
  for (const line of md.split("\n")) {
    // Suggestion blocks hold model-written code. A fenced line starting with
    // "## " or "|" is source, not report structure — parsing it would file the
    // next findings under a bogus heading and poison the next run's baseline.
    if (line.startsWith("```")) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const h = /^## (.+)$/.exec(line);
    if (h) {
      file = h[1].trim();
      continue;
    }
    if (!file || !line.startsWith("|")) continue;
    const parts = line.split(/(?<!\\)\|/); // split on unescaped pipes only
    // Data rows start with a severity value — this skips header/separator rows.
    if (!(SEVERITIES as readonly string[]).includes(parts[1]?.trim() ?? "")) continue;
    const rule = parts[4]?.trim();
    if (rule) keys.add(`${file}\u001f${rule}`);
  }
  return keys;
}

/**
 * Load the baseline: finding keys from the most recent prior report at the
 * output location (same resolution as resolveOutputPath): `report-<id>/review.md`
 * or a legacy flat `review-*.md`. Missing dir/file → empty set. Target
 * manifests (`*-targets.md`) are ignored.
 */
export function loadBaseline(
  opt: string | undefined,
  cwd: string = process.cwd()
): Set<string> {
  const p = opt ?? loadConfig(cwd).output;
  const report = p
    ? latestReport(isAbsolute(p) ? p : join(cwd, p), p.endsWith("/"))
    : latestReport(join(cwd, DEFAULT_REPORT_DIR), true) ?? latestReport(join(cwd, LEGACY_REPORT_DIR), true);
  if (!report) return new Set();
  try {
    return parseReportKeys(readFileSync(report, "utf8"));
  } catch {
    return new Set();
  }
}

/** Newest `report-<id>/review.md` or legacy flat `review-*.md` in a report
 * directory; a file target is itself. null when there is none. */
function latestReport(full: string, dirOnly: boolean): string | null {
  if (isDirSync(full)) {
    return readdirSync(full)
      .flatMap((f) =>
        /^report-/.test(f) ? [join(full, f, "review.md")]
        : /^review-.*\.md$/.test(f) && !f.endsWith("-targets.md") ? [join(full, f)]
        : [])
      .filter((f) => existsSync(f))
      .sort((a, b) => statSync(b).mtimeMs - statSync(a).mtimeMs)[0] ?? null;
  }
  return !dirOnly && existsSync(full) ? full : null;
}

const SKIPPED_LIST_CAP = 200;
/** Names of files left out of the review, one per entry; a huge list (a committed
 * node_modules) is cut with a count of what is not shown. */
export function skippedList(files: string[], total: number = files.length): string[] {
  const shown = files.slice(0, SKIPPED_LIST_CAP);
  return total > shown.length ? [...shown, `… and ${total - shown.length} more`] : shown;
}

export function renderReport(
  findings: Record<string, Finding[]>,
  label: string = "",
  language: string = "en",
  failOn?: Severity,
  baseline?: Set<string>,
  notReviewed: string[] = []
): string {
  const L = LABELS[language] ?? LABELS.en;
  const files = Object.keys(findings).sort();
  const all = files.flatMap((f) => findings[f]);
  const lines: string[] = [L.title, ""];
  if (label) lines.push(`> ${label}`, "");
  lines.push(`${L.findings(all.length)} — ${counts(all)}`, "");
  if (all.length) lines.push(categoryCounts(all), "");
  if (failOn) {
    const v = verdict(all, failOn);
    lines.push(
      v.pass
        ? `**Verdict: PASS** — no findings at or above \`${failOn}\``
        : `**Verdict: FAIL** — ${v.failing} finding(s) at or above \`${failOn}\``,
      ""
    );
    // The verdict covers only what was reviewed; name what it does not cover.
    if (notReviewed.length) {
      lines.push(
        `⚠️ ${notReviewed.length} file(s) were not reviewed (generated) — the verdict does not cover them:`,
        ...skippedList(notReviewed).map((f) => `- ${f}`),
        ""
      );
    }
  }

  for (const file of files) {
    lines.push(`## ${file}`, "");
    const fs = findings[file];
    if (!fs.length) {
      lines.push(L.noIssues, "");
      continue;
    }
    lines.push(L.header);
    // The source column is LAST on purpose: parseReportKeys reads the rule
    // from the fifth cell of every report ever written, old or new.
    lines.push("| --- | --- | --- | --- | --- | --- | --- |");
    const blocks: Finding[] = [];
    for (const x of fs) {
      const old = baseline?.has(baselineKey(file, x.rule)) ? `**[${L.existing}]** ` : "";
      const fix = splitFix(x);
      // Every fix is code, so every fix gets a fenced block below rather than
      // a flattened table cell that cannot be pasted.
      if (fix.asIs || fix.toBe) blocks.push(x);
      const suggestion = fix.asIs || fix.toBe ? L.seeBelow : "-";
      lines.push(
        `| ${x.severity} | ${x.category} | ${x.line ?? "-"} | ${cell(x.rule)} | ${old}${cell(x.message)} | ${suggestion} | ${L.source[findingSource(x)]} |`
      );
    }
    lines.push("");
    // Kept verbatim inside the fences: the point of moving them here is that
    // they stay pastable.
    if (blocks.length) {
      lines.push(`### ${L.detailsTitle}`, "");
      for (const x of blocks) {
        lines.push(`#### ${x.rule}${x.line ? ` (L${x.line})` : ""}`, "", ...fixBlocks(x, L));
      }
    }
  }
  return lines.join("\n");
}

/** Swap a report path's extension for `.html`. A target without `.md` (an
 * explicit `--output report.txt`) gets the suffix appended, so the html file
 * can never collide with the markdown one it accompanies. */
export function htmlReportPath(path: string): string {
  return path.endsWith(".md") ? `${path.slice(0, -3)}.html` : `${path}.html`;
}

/** Write the report; Bun.write creates parent directories. Returns the
 * markdown path — the machine-readable artifact loadBaseline reads back.
 * An HTML view of the same data is written beside it (see html.ts).
 * `appendix` (optional) is extra markdown appended after the body — used by
 * parallel runs to attach their coverage/quality summary. */
export async function writeReport(
  path: string,
  findings: Record<string, Finding[]>,
  label: string = "",
  cwd: string = process.cwd(),
  language: string = "en",
  failOn?: Severity,
  baseline?: Set<string>,
  now: Date = new Date(),
  appendix?: string,
  context?: ReportContext
): Promise<string> {
  const abs = isAbsolute(path) ? path : join(cwd, path);
  const body = renderReport(findings, label, language, failOn, baseline, context?.notReviewed);
  await Bun.write(abs, appendix ? `${body}\n${appendix}` : body);
  await Bun.write(
    htmlReportPath(abs),
    renderHtmlReport(findings, label, language, failOn, baseline, now, appendix, baselineKey, context)
  );
  return path;
}

export interface ManifestMeta {
  mode: string;
  range: string | null;
  excludes: string[];
  outsideCwd?: number; // changed files above the review folder, not reviewed
  generatedSkipped?: number; // lock/minified/vendor/build-generated files left out
  generatedFiles?: string[]; // their names (listed in the report)
  rubricSources?: Record<string, string>; // category → rule file | "built-in defaults"
  generatedAt?: string; // UTC timestamp recorded in the body (filename stays date-free)
}

/** The parameter/criteria bullet list shared by the manifest and the report's
 * Review Context appendix. `filesHeading` differs because the manifest is an
 * H1 document while the appendix nests under the report. */
function contextLines(targets: string[], meta: ManifestMeta, filesHeading: string): string[] {
  return [
    ...(meta.generatedAt ? [`- Generated: ${meta.generatedAt}`] : []),
    `- Mode: ${meta.mode}`,
    `- Range: ${meta.range ?? "— (working tree)"}`,
    `- Excludes: ${meta.excludes.length ? meta.excludes.join(", ") : "none"}`,
    ...(meta.outsideCwd ? [`- Outside this folder (not reviewed): ${meta.outsideCwd} changed file(s)`] : []),
    ...(meta.generatedSkipped ? [`- Skipped as generated: ${meta.generatedSkipped} file(s)`] : []),
    ...(meta.generatedFiles?.length ? skippedList(meta.generatedFiles, meta.generatedSkipped).map((f) => `  - ${f}`) : []),
    ...(meta.rubricSources
      ? [
          `- Rubric: ${Object.entries(meta.rubricSources)
            .map(([c, s]) => `${c} ← ${s}`)
            .join(", ")}`,
        ]
      : []),
    `- Total: ${targets.length} file(s)`,
    "",
    filesHeading,
    ...targets.map((t) => `- ${t}`),
    "",
  ];
}

/** Render the collected target list (written at review start). */
export function renderManifest(
  targets: string[],
  meta: ManifestMeta,
  label: string = ""
): string {
  const lines = ["# Code Review Targets", ""];
  if (label) lines.push(`> ${label}`, "");
  lines.push(...contextLines(targets, meta, "## Files"));
  return lines.join("\n");
}

/** "## Review Context" report appendix: the run's input parameters and
 * criteria sources (same data as the manifest), so the report alone tells the
 * reader what was reviewed and against which rules. */
export function renderReviewContext(targets: string[], meta: ManifestMeta): string {
  return ["## Review Context", "", ...contextLines(targets, meta, "### Files")].join("\n");
}

/** Write the target manifest; returns the path. */
export async function writeManifest(
  path: string,
  targets: string[],
  meta: ManifestMeta,
  label: string = "",
  cwd: string = process.cwd()
): Promise<string> {
  await Bun.write(isAbsolute(path) ? path : join(cwd, path), renderManifest(targets, meta, label));
  return path;
}
