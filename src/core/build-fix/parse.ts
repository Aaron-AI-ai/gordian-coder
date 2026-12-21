/**
 * Compile errors out of build output.
 *
 * Two shapes cover Java builds: javac as Gradle prints it
 * (`/abs/Foo.java:12: error: cannot find symbol`, then the source line, a caret
 * line and `symbol:`/`location:` lines) and Maven's
 * (`[ERROR] /abs/Foo.java:[12,5] cannot find symbol`, details also `[ERROR]`-prefixed).
 * omp's generic parser reads the first but not the second; this one reads both.
 */

export interface Diagnostic {
  file: string;
  line: number;
  message: string;
  /** `symbol: …`, `location: …`, `required: …` — what javac says about the error. */
  detail: string[];
  /** The offending source line when the output carries it (javac/Gradle). */
  source?: string;
}

const JAVAC = /^(.+?\.java):(\d+): (error|warning): (.*)$/;
const MAVEN = /^\[ERROR\] (.+?\.java):\[(\d+),(\d+)\] (.*)$/;
const ENDS = /^(\d+ errors?|BUILD|FAILURE|\* |> |Note:)/;
const DETAIL = /^\s*(symbol|location|required|found|reason):/;

export function parseBuildOutput(text: string): Diagnostic[] {
  const out: Diagnostic[] = [];
  const seen = new Set<string>();
  let cur: Diagnostic | null = null;
  let gotSource = false;

  const finish = () => {
    if (!cur) return;
    const key = `${cur.file}\0${cur.line}\0${cur.message}\0${cur.detail.join("|")}`;
    if (!seen.has(key)) {
      seen.add(key);
      out.push(cur);
    }
    cur = null;
  };

  for (const raw of text.split(/\r?\n/)) {
    const j = JAVAC.exec(raw);
    const m = MAVEN.exec(raw);
    if (j || m) {
      finish();
      if (j && j[3] !== "error") continue; // a warning's details must not attach to the previous error
      cur = j
        ? { file: j[1], line: Number(j[2]), message: j[4], detail: [] }
        : { file: m![1], line: Number(m![2]), message: m![4], detail: [] };
      gotSource = false;
      continue;
    }
    if (!cur) continue;
    const body = raw.replace(/^\[(ERROR|WARNING|INFO)\] ?/, "");
    if (DETAIL.test(body)) cur.detail.push(body.trim());
    else if (/^\s*\^\s*$/.test(body)) continue; // the caret line under the source
    else if (!raw.startsWith("[") && !gotSource && body.trim() && !ENDS.test(body)) {
      cur.source = body.trim();
      gotSource = true;
    } else if (!body.trim() || raw.startsWith("[") || ENDS.test(body)) finish();
  }
  finish();
  return out;
}
