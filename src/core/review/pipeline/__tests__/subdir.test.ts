import { afterEach, describe, expect, it } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buildDiffMap, collectTargets, unreadableTargets } from "../context";
import { finalizeRun, planReview } from "../run";
import { startReview } from "../start";
import { clearState } from "../state";
import { loadRun, RUNS_DIR } from "../artifact";
import { readFileAt } from "../../tools/read";
import { readdirSync } from "node:fs";

const tmps: string[] = [];
afterEach(() => {
  clearState("sub");
  while (tmps.length) rmSync(tmps.pop()!, { recursive: true, force: true });
});

/** git root with a project in `app/`; HEAD changes app/a.ts and the sibling lib.ts. */
function nestedRepo(): { root: string; app: string } {
  const root = mkdtempSync(join(tmpdir(), "f-sub-"));
  tmps.push(root);
  const app = join(root, "app");
  mkdirSync(app);
  const sh = (c: string[]) => Bun.spawnSync(c, { cwd: root });
  sh(["git", "init", "-q"]);
  sh(["git", "config", "user.email", "t@t"]);
  sh(["git", "config", "user.name", "t"]);
  for (const v of ["1", "2"]) {
    writeFileSync(join(app, "a.ts"), `a${v}\n`);
    writeFileSync(join(root, "lib.ts"), `lib${v}\n`);
    sh(["git", "add", "-A"]);
    sh(["git", "commit", "-qm", v]);
  }
  return { root, app };
}

describe("review started below the git root", () => {
  it("targets, diffs and reads are all relative to the project folder", async () => {
    const { app } = nestedRepo();
    const targets = await collectTargets({ commit: "HEAD" }, app);
    expect(targets).toEqual(["a.ts"]);
    expect(buildDiffMap("HEAD~1..HEAD", targets, app)["a.ts"]).toContain("+a2");
    expect(readFileAt(app, "HEAD", "a.ts")).toBe("a2\n");
  });

  it("says how many changed files are outside the folder, in the plan and the report", async () => {
    const { app } = nestedRepo();
    const plan = await planReview({ output: "r.md", judge: false }, app);
    expect(plan).toContain("Not part of this run: 1 changed file(s) outside this folder");
    const runId = readdirSync(join(app, RUNS_DIR)).find((n) => !n.startsWith("."))!;
    expect(loadRun(runId, app)!.outsideCwd).toBe(1);
    await finalizeRun(runId, app);
    expect(readFileSync(join(app, "r.md"), "utf8")).toContain("Outside this folder (not reviewed): 1 changed file(s)");
  });

  it("says it on the single-session path too", async () => {
    const { app } = nestedRepo();
    const msg = await startReview({}, app, "sub");
    expect(msg).toContain("Not part of this run: 1 changed file(s) outside this folder");
  });

  it("explains an empty target set when every change is outside", async () => {
    const { root, app } = nestedRepo();
    writeFileSync(join(root, "lib.ts"), "lib3\n");
    Bun.spawnSync(["git", "commit", "-qam", "lib only"], { cwd: root });
    expect(await planReview({}, app)).toContain("Not part of this run: 1 changed file(s) outside this folder");
  });

  it("flags a target that has neither a diff nor content", () => {
    const { app } = nestedRepo();
    expect(unreadableTargets("HEAD~1..HEAD", ["a.ts", "ghost.ts"], app)).toEqual(["ghost.ts"]);
  });

  it("says nothing when the folder is the git root", async () => {
    const { root } = nestedRepo();
    expect(await planReview({ judge: false }, root)).not.toContain("outside this folder");
  });
});
