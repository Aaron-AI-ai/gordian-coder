/**
 * The conflict report template for the resolve stage. Everything git knows (where each
 * conflict is, both sides' code, which commit and author wrote it) is filled in here;
 * the model only fills the {{...}} blanks, and the plugin refuses a proposal that leaves one.
 */

import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";

export const BLANK = /\{\{[^}]*\}\}/;
const CAUSE = "{{충돌 원인: 양쪽이 각각 무엇을 왜 바꿨는지, 왜 자동으로 합쳐지지 않았는지}}";
const FIX = "{{해결안: 최종 코드, 또는 두 쪽을 어떻게 합칠지. 의도가 불분명하면 사용자에게 묻는 질문}}";
const MAX_LINES = 30;
const MAX_HUNKS = 10;

interface Hunk {
  start: number;
  end: number;
  ours: string[];
  theirs: string[];
}

interface Blamed {
  text: string;
  commit: string;
}

const run = (cwd: string, ...args: string[]): string => {
  const r = spawnSync("git", ["-c", "core.quotepath=off", ...args], { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  return r.status === 0 ? r.stdout : "";
};

/** Conflict blocks of a file in the work tree (merge or diff3 style). */
export function parseHunks(content: string): Hunk[] {
  const hunks: Hunk[] = [];
  let cur: Hunk | undefined;
  let side: "ours" | "base" | "theirs" = "ours";
  content.split("\n").forEach((line, i) => {
    if (line.startsWith("<<<<<<<")) {
      cur = { start: i + 1, end: i + 1, ours: [], theirs: [] };
      side = "ours";
    } else if (!cur) {
      return;
    } else if (line.startsWith("|||||||")) {
      side = "base";
    } else if (line.startsWith("=======")) {
      side = "theirs";
    } else if (line.startsWith(">>>>>>>")) {
      cur.end = i + 1;
      hunks.push(cur);
      cur = undefined;
    } else if (side !== "base") {
      cur[side].push(line);
    }
  });
  return hunks;
}

/** `git blame` of a file at a revision: each line's text and "hash · author · date · subject". */
function blame(cwd: string, rev: string, file: string): Blamed[] {
  const out = run(cwd, "blame", "--line-porcelain", rev, "--", file);
  const info = new Map<string, { author?: string; time?: string; summary?: string }>();
  const result: Blamed[] = [];
  let sha = "";
  for (const line of out.split("\n")) {
    const header = /^([0-9a-f]{40}) \d+ \d+/.exec(line);
    if (header) {
      sha = header[1]!;
      if (!info.has(sha)) info.set(sha, {});
    } else if (line.startsWith("author ")) info.get(sha)!.author = line.slice(7);
    else if (line.startsWith("author-time ")) info.get(sha)!.time = new Date(Number(line.slice(12)) * 1000).toISOString().slice(0, 10);
    else if (line.startsWith("summary ")) info.get(sha)!.summary = line.slice(8);
    else if (line.startsWith("\t")) {
      const i = info.get(sha)!;
      result.push({ text: line.slice(1), commit: `${sha.slice(0, 7)} · ${i.author ?? "?"} · ${i.time ?? "?"} · ${i.summary ?? ""}` });
    }
  }
  return result;
}

/**
 * Commits that wrote a side's lines, matched by content.
 * ponytail: content match, so a line repeated elsewhere in the file may name that copy's commit; `git log -L` per hunk if that matters.
 */
function authors(lines: string[], blamed: Blamed[]): string[] {
  const commits = new Set<string>();
  for (const l of lines) {
    if (l.trim() === "") continue;
    const hit = blamed.find((b) => b.text === l);
    if (hit) commits.add(hit.commit);
  }
  return [...commits];
}

function code(lines: string[]): string {
  const shown = lines.slice(0, MAX_LINES);
  const more = lines.length > MAX_LINES ? `\n… (${lines.length - MAX_LINES}줄 생략)` : "";
  return "```\n" + (shown.length > 0 ? shown.join("\n") : "(이 쪽에서는 삭제됨)") + more + "\n```";
}

const log = (cwd: string, range: string, file: string): string[] =>
  run(cwd, "log", "--format=%h · %an · %ad · %s", "--date=short", range, "--", file).split("\n").filter(Boolean);

export function conflictReport(wt: string, branch: string, base: string, files: string[]): string {
  const mb = run(wt, "merge-base", "HEAD", "MERGE_HEAD").trim();
  const mbLine = mb ? run(wt, "log", "-1", "--format=%h %s", mb).trim() : "(없음)";
  const out: string[] = [`## 충돌 리포트: ${base} → ${branch}`, `공통 조상: ${mbLine}`, `충돌 파일 ${files.length}개`];
  files.forEach((file, fi) => {
    out.push("", `### ${fi + 1}. ${file}`);
    if (mb) {
      const sides: Array<[string, string]> = [[branch, `${mb}..HEAD`], [base, `${mb}..MERGE_HEAD`]];
      for (const [name, range] of sides) {
        const commits = log(wt, range, file);
        out.push(`- ${name} 쪽에서 이 파일을 바꾼 커밋:${commits.length > 0 ? "" : " (없음)"}`, ...commits.map((c) => `  - ${c}`));
      }
    }
    const abs = path.join(wt, file);
    const hunks = fs.existsSync(abs) ? parseHunks(fs.readFileSync(abs, "utf-8")) : [];
    if (hunks.length === 0) {
      out.push("- 충돌 표식 없음: 한쪽 삭제·이름 변경 또는 바이너리 충돌입니다. `git status`로 확인하세요.", `- 충돌 원인: ${CAUSE}`, `- 해결안: ${FIX}`);
      return;
    }
    const oursBlame = blame(wt, "HEAD", file);
    const theirsBlame = blame(wt, "MERGE_HEAD", file);
    hunks.slice(0, MAX_HUNKS).forEach((h, hi) => {
      const who = (lines: string[], b: Blamed[]) => authors(lines, b).map((c) => `  - 작성: ${c}`);
      out.push(
        "",
        `#### 충돌 ${fi + 1}-${hi + 1} (작업본 ${h.start}~${h.end}행)`,
        `- ${branch} 쪽 코드:`,
        code(h.ours),
        ...who(h.ours, oursBlame),
        `- ${base} 쪽 코드:`,
        code(h.theirs),
        ...who(h.theirs, theirsBlame),
        `- 충돌 원인: ${CAUSE}`,
        `- 해결안: ${FIX}`,
      );
    });
    if (hunks.length > MAX_HUNKS) out.push("", `(나머지 충돌 ${hunks.length - MAX_HUNKS}개는 생략: 파일을 직접 읽고 해결안에 포함하세요.)`);
  });
  return out.join("\n");
}
