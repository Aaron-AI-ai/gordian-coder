/**
 * The describe stage both wiki commands share. What is left is read from the documents, so a
 * cut run, a failed subagent or a new session simply continues. A small rest is done by the
 * main session; a large one is split by XML folder and handed to subagents through the unit tool.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { type Enrichment, RESULT_SHAPES, docBody, docState, describeDoc, enrichDoc, writeAtomic } from "./docs";

export type Mode = "describe" | "enrich";

export const WORKER_AGENT = "f-sql-wiki-worker";
export const UNIT_TOOL = "f_sql_wiki_unit";
export const PARALLEL = 4;
const LIMITS: Record<Mode, { size: number; chars: number }> = {
  describe: { size: 20, chars: 15_000 },
  enrich: { size: 10, chars: 20_000 },
};

export interface Run {
  wiki: string;
  mode: Mode;
  /** Every key this run was approved for. */
  keys: string[];
  progress?: string;
}

export type DocInput = { key: string; description?: string } & Partial<Enrichment>;

/** `task` is open only for the worker: any other subagent could write what the stage blocks. */
export const refusedTask = (tool: string, args: Record<string, unknown>): string | null =>
  tool === "task" && args.subagent_type !== WORKER_AGENT ? `Only the ${WORKER_AGENT} subagent may be started (subagent_type "${WORKER_AGENT}").` : null;

// ponytail: in memory like the workflow sessions; after a restart the command is simply run again.
const runs = new Map<string, Run>();
const runId = (wiki: string, mode: Mode): string => `${mode}\0${path.resolve(wiki)}`;

export function startRun(run: Run): void {
  runs.set(runId(run.wiki, run.mode), run);
}

export function endRun(wiki: string, mode: Mode): void {
  runs.delete(runId(wiki, mode));
}

export function pendingOf(run: Run): string[] {
  return run.keys.filter((key) => {
    const state = docState(run.wiki, key);
    return state !== undefined && !(run.mode === "describe" ? state.described : state.enriched);
  });
}

/** What a model needs of a document: no link targets. */
const readable = (run: Run, key: string): { meta: Record<string, string>; body: string } => {
  const { meta, body } = docBody(run.wiki, key);
  return { meta, body: body.replace(/ \[열기\]\([^)]*\)/g, "").replace(/\]\([^)\s]*\.md\)/g, "]") };
};

const size = (run: Run, key: string): number => readable(run, key).body.length;

/** Keys in order (so an XML's statements sit together), packed up to the mode's limits. */
export function unitsOf(run: Run, keys: string[]): string[][] {
  const limit = LIMITS[run.mode];
  const units: string[][] = [];
  let chars = 0;
  for (const key of keys) {
    const length = size(run, key);
    const unit = units.at(-1);
    if (unit && unit.length < limit.size && chars + length <= limit.chars) {
      unit.push(key);
      chars += length;
    } else {
      units.push([key]);
      chars = length;
    }
  }
  return units;
}

function renderItems(run: Run, keys: string[]): string {
  return keys
    .map((key) => {
      const { meta, body } = readable(run, key);
      return [`### ${key}`, ...(meta.xml_title ? [`title in the XML: ${meta.xml_title}`] : []), `kind: ${meta.query_type}; dbms: ${meta.dbms}; parameter: ${meta.parameter_type || "-"}; result: ${meta.result_type || "-"}`, body].join("\n");
    })
    .join("\n\n");
}

/** What the main session is told to do with the statements still pending. */
export function workText(run: Run, stageTool: string, self = false): string {
  const pending = pendingOf(run);
  const head = `전체 ${run.keys.length}, 완료 ${run.keys.length - pending.length}, 남음 ${pending.length}`;
  const units = unitsOf(run, pending);
  if (units.length <= 1 || self) return `${head}\n\n${renderItems(run, units[0] ?? [])}`;
  return [
    head,
    `Spawn one \`${WORKER_AGENT}\` subagent per unit with the task tool, at most ${PARALLEL} at a time. Give each this prompt with its own keys:`,
    `> mode: ${run.mode}; wiki: ${path.resolve(run.wiki)}; keys: <the keys of the unit>`,
    `When they have all returned, call ${stageTool} with stage "describe" and no docs: it reports what is still left.`,
    `If the task tool is not available, call ${stageTool} with stage "describe" and self=true and do the units yourself, one by one.`,
    "",
    ...units.map((unit, i) => `unit ${i + 1}: ${unit.join(", ")}`),
  ].join("\n");
}

/**
 * A call without docs is a status check. Asking again when nothing changed is a model looping,
 * and only a `Rejected` result is counted by the loop guard.
 */
export function statusAgain(seen: { left?: string }, run: Run, self: boolean, stageTool: string): string | null {
  const now = `${pendingOf(run).length}:${self}`;
  const same = seen.left === now;
  seen.left = now;
  if (!same) return null;
  const first = unitsOf(run, pendingOf(run))[0] ?? [];
  return `Rejected: no \`docs\` were sent and nothing changed since the last result. Send ${stageTool} with stage "describe" and \`docs\` for these keys (or start the subagents named above):\n${first.join("\n")}`;
}

const DETAIL = ["domain", "category", "category_name", "purpose", "search_when"] as const;

/** Writes what is complete; reports the rest. */
export function saveDocs(run: Run, docs: DocInput[]): { saved: number; problems: string[] } {
  const problems: string[] = [];
  let saved = 0;
  const allowed = new Set(run.keys);
  for (const { key, ...d } of docs) {
    if (!allowed.has(key) || !docState(run.wiki, key)) {
      problems.push(`- ${key}: not part of this run`);
      continue;
    }
    if (run.mode === "describe") {
      if (!d.description?.trim()) {
        problems.push(`- ${key}: description`);
        continue;
      }
      describeDoc(run.wiki, key, d.description);
    } else {
      const empty: string[] = DETAIL.filter((f) => typeof d[f] !== "string" || !d[f]!.trim());
      if (!d.result_shape || !RESULT_SHAPES.includes(d.result_shape)) empty.push(`result_shape (${RESULT_SHAPES.join("|")})`);
      if (empty.length) {
        problems.push(`- ${key}: ${empty.join(", ")}`);
        continue;
      }
      const { description: _, ...detail } = d;
      enrichDoc(run.wiki, key, detail as Enrichment);
    }
    saved++;
  }
  if (saved && run.progress) {
    const left = pendingOf(run);
    writeAtomic(run.progress, [`# ${run.mode} 진행`, "", `- wiki: ${run.wiki}`, `- 전체 ${run.keys.length}, 완료 ${run.keys.length - left.length}, 남음 ${left.length}`, "", ...left.map((k) => `- [ ] ${k}`), ""].join("\n"));
  }
  return { saved, problems };
}

/** The subagents' tool: without `docs` the statements to do, with them the save. Only an approved run's keys. */
export function unitCall(input: { mode: Mode; wiki: string; keys?: string[]; docs?: DocInput[] }): string {
  const run = runs.get(runId(input.wiki, input.mode));
  if (!run) return `Rejected: no approved ${input.mode} run for ${input.wiki}. Stop.`;
  if (input.docs?.length) {
    const { saved, problems } = saveDocs(run, input.docs);
    const tail = problems.length ? `\nFix and send these again:\n${problems.join("\n")}` : "\nYour unit is saved. Answer with one short line and stop.";
    return `${saved ? "Saved" : "Rejected: saved"} ${saved}.${tail}`;
  }
  if (!input.keys?.length) return "Rejected: send `keys` (the keys of your unit) to read its statements, or `docs` to save them. Without either there is nothing to do. Stop.";
  const keys = input.keys.filter((key) => run.keys.includes(key) && fs.existsSync(path.join(run.wiki, `${key}.md`)));
  if (keys.length === 0) return "Rejected: none of these keys is part of the run. Stop.";
  return renderItems(run, keys);
}

export const UNIT_REJECT_LIMIT = 3;
// ponytail: in memory per worker session; an entry lives until that session's next accepted call.
const rejectStreaks = new Map<string, number>();

/** True once a worker session got `UNIT_REJECT_LIMIT` `Rejected` results in a row: it ignores them, so the caller aborts it. */
export function unitLooping(sessionID: string, result: string): boolean {
  if (!result.startsWith("Rejected")) {
    rejectStreaks.delete(sessionID);
    return false;
  }
  const streak = (rejectStreaks.get(sessionID) ?? 0) + 1;
  if (streak < UNIT_REJECT_LIMIT) rejectStreaks.set(sessionID, streak);
  else rejectStreaks.delete(sessionID);
  return streak >= UNIT_REJECT_LIMIT;
}
