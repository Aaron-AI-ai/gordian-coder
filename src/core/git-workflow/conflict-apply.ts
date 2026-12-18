/**
 * Settling merge conflicts by number. The conflict report numbers every conflict ("충돌 1-2");
 * once the user approved a resolution, the model names the number and the side to keep and the
 * plugin splices the file, so no code is retyped. Numbers are tied to what each conflict contained
 * when the report was made, so they stay valid after other conflicts of the file are settled.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { parseHunks } from "./conflict-report";

export const SIDES = ["work", "incoming", "both", "text"] as const;
export type Side = (typeof SIDES)[number];

export interface ConflictPick {
  conflict: string;
  use: Side;
  /** use=text: the final code for this conflict. */
  text?: string;
}

/** A conflict as the report showed it. ours = work branch side, theirs = incoming side. */
export interface ConflictRef {
  id: string;
  file: string;
  ours: string[];
  theirs: string[];
}

export function snapshotConflicts(wt: string, files: string[]): ConflictRef[] {
  return files.flatMap((file, fi) => {
    const abs = path.join(wt, file);
    if (!fs.existsSync(abs)) return [];
    return parseHunks(fs.readFileSync(abs, "utf-8")).map((h, hi) => ({ id: `${fi + 1}-${hi + 1}`, file, ours: h.ours, theirs: h.theirs }));
  });
}

const same = (a: string[], b: string[]): boolean => a.length === b.length && a.every((line, i) => line === b[i]);

/** Settles the picks in the worktree. Returns an error text, or the ids still open per file. */
export function applyPicks(wt: string, refs: ConflictRef[], picks: ConflictPick[]): { error: string } | { settled: number; open: string[] } {
  const known = refs.map((r) => r.id);
  for (const pick of picks) {
    if (!known.includes(pick.conflict)) return { error: `no conflict ${pick.conflict}. Numbers from the report: ${known.join(", ")}.` };
    if (pick.use === "text" && pick.text === undefined) return { error: `conflict ${pick.conflict}: use=text needs the final code in \`text\`.` };
  }
  if (new Set(picks.map((p) => p.conflict)).size !== picks.length) return { error: "each conflict may appear once per call." };

  const byFile = new Map<string, ConflictPick[]>();
  for (const pick of picks) {
    const file = refs.find((r) => r.id === pick.conflict)!.file;
    byFile.set(file, [...(byFile.get(file) ?? []), pick]);
  }
  const edits = new Map<string, string>();
  for (const [file, filePicks] of byFile) {
    const content = fs.readFileSync(path.join(wt, file), "utf-8");
    const eol = content.includes("\r\n") ? "\r" : "";
    const lines = content.split("\n");
    const hunks = parseHunks(content).map((h) => ({ ...h, taken: false }));
    const splices: Array<{ start: number; end: number; body: string[] }> = [];
    for (const pick of filePicks) {
      const ref = refs.find((r) => r.id === pick.conflict)!;
      const hunk = hunks.find((h) => !h.taken && same(h.ours, ref.ours) && same(h.theirs, ref.theirs));
      if (!hunk) return { error: `conflict ${pick.conflict} in ${file} is already settled, or its markers were changed by hand.` };
      hunk.taken = true;
      const text = (pick.text ?? "").replace(/\r?\n$/, "").split(/\r?\n/).map((l) => l + eol);
      const body = pick.use === "work" ? hunk.ours : pick.use === "incoming" ? hunk.theirs : pick.use === "both" ? [...hunk.ours, ...hunk.theirs] : text;
      splices.push({ start: hunk.start, end: hunk.end, body });
    }
    // Bottom up, so earlier line numbers stay put.
    for (const s of splices.sort((a, b) => b.start - a.start)) lines.splice(s.start - 1, s.end - s.start + 1, ...s.body);
    edits.set(file, lines.join("\n"));
  }
  for (const [file, content] of edits) fs.writeFileSync(path.join(wt, file), content);

  const open = snapshotConflicts(wt, [...new Set(refs.map((r) => r.file))]);
  const left = refs.filter((r) => open.some((o) => o.file === r.file && same(o.ours, r.ours) && same(o.theirs, r.theirs))).map((r) => r.id);
  return { settled: picks.length, open: left };
}
