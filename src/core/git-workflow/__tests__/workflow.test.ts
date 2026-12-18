import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
  APPLY_TOOL,
  MAX_WAIT_CALLS,
  WORKTREE_DIR,
  checkBranchName,
  applyConflicts,
  checkCommitMessage,
  completeStage,
  endSession,
  gateTool,
  getSession,
  noteUserMessage,
  renderStageGuide,
  startSession,
  takeAbortRequest,
} from "../workflow";

const SID = "git-1";
let repo: string;

function git(cwd: string, ...args: string[]): string {
  const r = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr}`);
  return r.stdout.trim();
}
const put = (dir: string, file: string, content: string) => {
  fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  fs.writeFileSync(path.join(dir, file), content);
};
const wt = (branch: string) => path.join(repo, WORKTREE_DIR, branch);
const done = (input: Parameters<typeof completeStage>[1]) => completeStage(SID, input);
const reply = () => noteUserMessage(SID, Date.now() + 1000);

function approve(inputs: Record<string, string>): string {
  const accepted = done({ stage: "plan", note: "plan", inputs: inputs as never });
  expect(accepted).toMatch(/END YOUR TURN/);
  reply();
  return done({ stage: "plan", user_approved: true });
}

beforeEach(() => {
  repo = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "git-wf-")));
  git(repo, "init", "-q", "-b", "develop");
  git(repo, "config", "user.name", "t");
  git(repo, "config", "user.email", "t@example.com");
  put(repo, "A.java", "class A {\n  int v = 1;\n}\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-qm", "init");
  startSession(SID, "요청", repo);
});

afterEach(() => {
  endSession(SID);
  fs.rmSync(repo, { recursive: true, force: true });
});

/** A worktree made the way start makes it, without going through the workflow. */
function makeWorktree(branch: string): string {
  git(repo, "worktree", "add", "-q", "-b", branch, wt(branch), "develop");
  return wt(branch);
}

describe("formats", () => {
  test("branch names: prefix/summary in lowercase, no issue number required", () => {
    expect(checkBranchName("feature/add-order-paging")).toBeNull();
    expect(checkBranchName("bugfix/fix-null-check")).toBeNull();
    expect(checkBranchName("feature/Add-Order")).toMatch(/lowercase/);
    expect(checkBranchName("order-paging")).toMatch(/prefix/);
    expect(checkBranchName("feature/주문")).toMatch(/lowercase/);
  });

  test("commit messages: type(scope): Korean subject, blank line before the body", () => {
    expect(checkCommitMessage("feat(order): 주문 목록 페이징 추가")).toEqual([]);
    expect(checkCommitMessage("fix: 널 체크 누락 수정\n\n주문 번호가 없을 때 NPE가 발생했다.")).toEqual([]);
    expect(checkCommitMessage("feat!: 구 API 제거\n\nBREAKING CHANGE: v1 제거")).toEqual([]);
    expect(checkCommitMessage("add paging").join()).toMatch(/type/);
    expect(checkCommitMessage("feat: Add paging").join()).toMatch(/Korean/);
    expect(checkCommitMessage("feat: 페이징 추가.").join()).toMatch(/period/);
    expect(checkCommitMessage("feat: 페이징 추가\n본문").join()).toMatch(/blank line/);
    expect(checkCommitMessage(`feat: ${"가".repeat(70)}`).join()).toMatch(/72/);
  });
});

describe("plan gate", () => {
  test("the plan needs a known action and the user's reply before approval", () => {
    expect(done({ stage: "plan", note: "p", inputs: { action: "push" } as never })).toMatch(/^Rejected: action/);
    done({ stage: "plan", note: "p", inputs: { action: "start", branch: "feature/x", base: "develop" } });
    expect(done({ stage: "plan", user_approved: true })).toMatch(/not replied/);
    expect(gateTool(SID, "read", { filePath: "A.java" })).toMatch(/END YOUR TURN/);
    for (let i = 1; i < MAX_WAIT_CALLS; i++) gateTool(SID, "read", {});
    expect(takeAbortRequest(SID)).toBe(true);
  });

  test("approval that repeats the note with partial or reordered inputs does not re-plan", () => {
    done({ stage: "plan", note: "plan", inputs: { action: "start", branch: "feature/x", base: "develop" } });
    reply();
    const res = done({ stage: "plan", note: "plan", inputs: { base: " develop", action: "start" }, user_approved: true });
    expect(res).toMatch(/Created/);
  });

  test("a rejected plan keeps its inputs, and a missing branch names the worktree branches", () => {
    // Live log: sync sent without branch, then the same note again; the model was told inputs are kept.
    makeWorktree("feature/add-order-list-api");
    git(repo, "branch", "main");
    const first = done({ stage: "plan", note: "sync", inputs: { action: "sync", base: "main" } });
    expect(first).toMatch(/`branch` is required/);
    expect(first).toContain("feature/add-order-list-api");
    const second = done({ stage: "plan", note: "sync", inputs: { branch: "feature/add-order-list-api" } });
    expect(second).toMatch(/Plan recorded/);
  });

  test("plan allows read-only git anywhere in the repo, and nothing that writes", () => {
    expect(gateTool(SID, "bash", { command: "git status" })).toBeNull();
    expect(gateTool(SID, "bash", { command: "git commit -m x" })).toMatch(/commit/);
    expect(gateTool(SID, "bash", { command: "git status", workdir: "/" })).toMatch(/outside/);
    expect(gateTool(SID, "edit", { filePath: path.join(repo, "A.java") })).toMatch(/not allowed/);
    expect(gateTool(SID, "task", {})).toMatch(/not allowed/);
  });
});

describe("start", () => {
  test("rejects a bad name, an existing branch and a missing base", () => {
    expect(done({ stage: "plan", note: "p", inputs: { action: "start", branch: "Feature/X", base: "develop" } })).toMatch(/^Rejected/);
    expect(done({ stage: "plan", note: "p", inputs: { action: "start", branch: "feature/x", base: "nope" } })).toMatch(/base nope/);
    git(repo, "branch", "feature/taken");
    expect(done({ stage: "plan", note: "p", inputs: { action: "start", branch: "feature/taken", base: "develop" } })).toMatch(/already exists/);
  });

  test("the plugin creates the worktree under .worktree and excludes it from git status", () => {
    const res = approve({ action: "start", branch: "feature/add-paging", base: "develop" });
    expect(res).toMatch(/Created/);
    expect(git(wt("feature/add-paging"), "branch", "--show-current")).toBe("feature/add-paging");
    expect(git(repo, "status", "--porcelain")).toBe("");
    expect(getSession(SID)!.stage).toBe("verify");
    expect(done({ stage: "verify", note: "ok", result: "pass" })).toMatch(/closed/);
    expect(getSession(SID)).toBeUndefined();
  });
});

describe("commit", () => {
  const MSG = "feat(order): 주문 목록 페이징 추가\n\n목록이 길어 화면이 느려지는 문제를 해결한다.";

  test("only inside a .worktree worktree with changes, and with a formatted message", () => {
    expect(done({ stage: "plan", note: "p", inputs: { action: "commit", branch: "develop", message: MSG } })).toMatch(/\.worktree/);
    const dir = makeWorktree("feature/paging");
    expect(done({ stage: "plan", note: "p", inputs: { action: "commit", branch: "feature/paging", message: MSG } })).toMatch(/nothing to commit/);
    put(dir, "A.java", "class A {\n  int v = 2;\n}\n");
    expect(done({ stage: "plan", note: "p", inputs: { action: "commit", branch: "feature/paging", message: "add paging" } })).toMatch(/type/);
  });

  test("execute runs in the worktree only; verify compares the commit with the approved message", () => {
    const dir = makeWorktree("feature/paging");
    put(dir, "A.java", "class A {\n  int v = 2;\n}\n");
    expect(approve({ action: "commit", branch: "feature/paging", message: MSG })).toMatch(/execute/);

    expect(gateTool(SID, "bash", { command: "git add -A" })).toMatch(/workdir/);
    expect(gateTool(SID, "bash", { command: "git add -A", workdir: dir })).toBeNull();
    expect(gateTool(SID, "bash", { command: "git push", workdir: dir })).toMatch(/push/);
    expect(gateTool(SID, "write", { filePath: path.join(dir, "A.java") })).toMatch(/not allowed/);
    expect(done({ stage: "execute" })).toMatch(/no commit/);

    git(dir, "add", "-A");
    git(dir, "commit", "-qm", "feat(order): 다른 메시지");
    expect(done({ stage: "execute" })).toMatch(/verify/);
    expect(done({ stage: "verify", note: "ok", result: "pass" })).toMatch(/Back to execute[\s\S]*approved message/);

    git(dir, "commit", "-q", "--amend", "-m", "feat(order): 주문 목록 페이징 추가", "-m", "목록이 길어 화면이 느려지는 문제를 해결한다.");
    done({ stage: "execute" });
    expect(done({ stage: "verify", note: "ok", result: "pass" })).toMatch(/closed/);
  });
});

describe("sync", () => {
  function conflict(): string {
    const dir = makeWorktree("feature/v");
    put(dir, "A.java", "class A {\n  int v = 2;\n}\n");
    git(dir, "commit", "-qam", "feat: 값 2");
    put(repo, "A.java", "class A {\n  int v = 3;\n}\n");
    git(repo, "commit", "-qam", "feat: 값 3");
    return dir;
  }

  test("the resolve stage gets a report template with git's facts; blanks left in it are refused", () => {
    const dir = conflict();
    approve({ action: "sync", branch: "feature/v", base: "develop" });
    spawnSync("git", ["merge", "--no-edit", "develop"], { cwd: dir });
    const guide = done({ stage: "execute" });
    // Facts the plugin filled in: file, lines, both sides' code, commit subject and author per side.
    expect(guide).toContain("## 충돌 리포트: develop → feature/v");
    expect(guide).toContain("### 1. A.java");
    expect(guide).toMatch(/#### 충돌 1-1 \(작업본 \d+~\d+행\)/);
    expect(guide).toMatch(/- feature\/v 쪽 코드:\n```\n  int v = 2;\n```\n  - 작성: [0-9a-f]{7} · t · \d{4}-\d\d-\d\d · feat: 값 2/);
    expect(guide).toMatch(/- develop 쪽 코드:\n```\n  int v = 3;\n```\n  - 작성: [0-9a-f]{7} · t · .* · feat: 값 3/);
    expect(guide).toContain("{{충돌 원인");

    const template = getSession(SID)!.conflictReport!;
    expect(done({ stage: "resolve", note: template })).toMatch(/blanks/);
    const filled = template.replace(/\{\{충돌 원인[^}]*\}\}/g, "양쪽이 같은 값을 다르게 바꿈").replace(/\{\{해결안[^}]*\}\}/g, "develop의 3 채택");
    expect(done({ stage: "resolve", note: filled })).toMatch(/END YOUR TURN/);
  });

  /** Two distant conflicts in B.java, so a pick can be applied out of order. */
  function twoConflicts(eol = "\n"): string {
    const body = (a: number, b: number) =>
      ["class B {", "  int a = " + a + ";", ...Array.from({ length: 12 }, (_, i) => "  // keep " + i), "  int b = " + b + ";", "}", ""].join(eol);
    put(repo, "B.java", body(1, 1));
    git(repo, "add", "-A");
    git(repo, "commit", "-qm", "B");
    const dir = makeWorktree("feature/w");
    put(dir, "B.java", body(2, 2));
    git(dir, "commit", "-qam", "work");
    put(repo, "B.java", body(3, 3));
    git(repo, "commit", "-qam", "incoming");
    approve({ action: "sync", branch: "feature/w", base: "develop" });
    spawnSync("git", ["merge", "--no-edit", "develop"], { cwd: dir });
    done({ stage: "execute" });
    done({ stage: "resolve", note: "B.java: 1-1은 작업쪽, 1-2는 develop쪽" });
    reply();
    done({ stage: "resolve", user_approved: true });
    return dir;
  }

  test("a conflict is settled by number: the plugin splices the chosen side, the model retypes nothing", () => {
    const dir = twoConflicts();
    const out = applyConflicts(SID, [{ conflict: "1-1", use: "work" }, { conflict: "1-2", use: "incoming" }]);
    expect(out).toMatch(/2 conflict\(s\) settled/);
    const text = fs.readFileSync(path.join(dir, "B.java"), "utf8");
    expect(text).toContain("int a = 2;");
    expect(text).toContain("int b = 3;");
    expect(text).not.toMatch(/^(<{7}|={7}|>{7})/m);
    git(dir, "add", "B.java");
    git(dir, "commit", "-q", "--no-edit");
    expect(done({ stage: "execute" })).toMatch(/verify/);
  });

  test("numbers stay valid when conflicts are settled in separate calls and out of order", () => {
    const dir = twoConflicts();
    expect(applyConflicts(SID, [{ conflict: "1-2", use: "work" }])).toMatch(/1 conflict\(s\) settled.*1-1/s);
    expect(applyConflicts(SID, [{ conflict: "1-1", use: "incoming" }])).toMatch(/No conflict marker left/);
    const text = fs.readFileSync(path.join(dir, "B.java"), "utf8");
    expect(text).toContain("int a = 3;");
    expect(text).toContain("int b = 2;");
  });

  test("both keeps the work side then the incoming side; text writes the given code", () => {
    const dir = twoConflicts();
    applyConflicts(SID, [{ conflict: "1-1", use: "both" }, { conflict: "1-2", use: "text", text: "  int b = 9;" }]);
    const text = fs.readFileSync(path.join(dir, "B.java"), "utf8");
    expect(text).toMatch(/int a = 2;\n  int a = 3;/);
    expect(text).toContain("  int b = 9;");
    expect(text).not.toContain("int b = 2;");
  });

  test("CRLF files keep their line endings", () => {
    const dir = twoConflicts("\r\n");
    applyConflicts(SID, [{ conflict: "1-1", use: "work" }, { conflict: "1-2", use: "text", text: "  int b = 9;" }]);
    const text = fs.readFileSync(path.join(dir, "B.java"), "utf8");
    expect(text.replace(/\r\n/g, "")).not.toContain("\n");
    expect(text).toContain("  int b = 9;\r\n");
  });

  test("refuses unknown numbers, a missing text, and a number that was already settled", () => {
    twoConflicts();
    expect(applyConflicts(SID, [{ conflict: "9-9", use: "work" }])).toMatch(/Rejected.*9-9.*1-1, 1-2/s);
    expect(applyConflicts(SID, [{ conflict: "1-1", use: "text" }])).toMatch(/Rejected.*text/);
    applyConflicts(SID, [{ conflict: "1-1", use: "work" }]);
    expect(applyConflicts(SID, [{ conflict: "1-1", use: "work" }])).toMatch(/Rejected.*already/);
  });

  test("works only after the user approved the resolution", () => {
    const dir = conflict();
    approve({ action: "sync", branch: "feature/v", base: "develop" });
    spawnSync("git", ["merge", "--no-edit", "develop"], { cwd: dir });
    done({ stage: "execute" });
    expect(applyConflicts(SID, [{ conflict: "1-1", use: "work" }])).toMatch(/Rejected.*approved/);
    expect(gateTool(SID, APPLY_TOOL, {})).toMatch(/not allowed/);
    expect(fs.readFileSync(path.join(dir, "A.java"), "utf8")).toContain("<<<<<<<");
  });

  test("refuses a worktree with uncommitted changes", () => {
    const dir = makeWorktree("feature/v");
    put(dir, "B.java", "x");
    expect(done({ stage: "plan", note: "p", inputs: { action: "sync", branch: "feature/v", base: "develop" } })).toMatch(/uncommitted/);
  });

  test("a conflict goes through a proposal the user approves before any edit", () => {
    const dir = conflict();
    approve({ action: "sync", branch: "feature/v", base: "develop" });
    expect(gateTool(SID, "bash", { command: "git merge --no-edit develop", workdir: dir })).toBeNull();
    spawnSync("git", ["merge", "--no-edit", "develop"], { cwd: dir });

    expect(done({ stage: "execute" })).toMatch(/resolve[\s\S]*A\.java/);
    expect(getSession(SID)!.stage).toBe("resolve");
    expect(gateTool(SID, "edit", { filePath: path.join(dir, "A.java") })).toMatch(/not allowed/);
    expect(done({ stage: "resolve", note: "B.java만 언급" })).toMatch(/A\.java/);
    expect(done({ stage: "resolve", note: "A.java: develop의 3과 작업 브랜치의 2 중 3을 채택" })).toMatch(/END YOUR TURN/);
    expect(gateTool(SID, "read", {})).toMatch(/END YOUR TURN/);
    expect(done({ stage: "resolve", user_approved: true })).toMatch(/not replied/);
    reply();
    expect(done({ stage: "resolve", user_approved: true })).toMatch(/execute/);

    expect(gateTool(SID, "edit", { filePath: path.join(dir, "A.java") })).toBeNull();
    expect(gateTool(SID, "edit", { filePath: path.join(dir, "B.java") })).toMatch(/approved resolution/);
    expect(gateTool(SID, "bash", { command: "./gradlew compileJava", workdir: dir })).toBeNull();
    expect(done({ stage: "execute" })).toMatch(/Rejected/);

    put(dir, "A.java", "class A {\n  int v = 3;\n}\n");
    git(dir, "add", "A.java");
    git(dir, "commit", "-q", "--no-edit");
    expect(done({ stage: "execute" })).toMatch(/verify/);
    expect(done({ stage: "verify", note: "ok", result: "pass" })).toMatch(/closed/);
  });

  test("markers left in a resolved file are refused", () => {
    const dir = conflict();
    approve({ action: "sync", branch: "feature/v", base: "develop" });
    spawnSync("git", ["merge", "--no-edit", "develop"], { cwd: dir });
    done({ stage: "execute" });
    done({ stage: "resolve", note: "A.java: 3 채택" });
    reply();
    done({ stage: "resolve", user_approved: true });
    git(dir, "add", "A.java");
    git(dir, "commit", "-q", "--no-edit");
    expect(done({ stage: "execute" })).toMatch(/conflict markers[\s\S]*A\.java/);
  });

  test("abort lets the plugin undo the merge and closes the workflow", () => {
    const dir = conflict();
    approve({ action: "sync", branch: "feature/v", base: "develop" });
    spawnSync("git", ["merge", "--no-edit", "develop"], { cwd: dir });
    done({ stage: "execute" });
    expect(done({ stage: "resolve", abort: true })).toMatch(/aborted/);
    expect(fs.existsSync(path.join(dir, ".git"))).toBe(true);
    expect(git(dir, "status", "--porcelain")).toBe("");
    expect(getSession(SID)).toBeUndefined();
  });

  test("review fixes: no add/commit before approval, relative paths resolve from the main checkout, abort from execute", () => {
    const dir = conflict();
    approve({ action: "sync", branch: "feature/v", base: "develop" });
    expect(gateTool(SID, "bash", { command: "git merge -X theirs develop", workdir: dir })).toMatch(/-X/);
    spawnSync("git", ["merge", "--no-edit", "develop"], { cwd: dir });
    expect(gateTool(SID, "bash", { command: "git add -A && git commit --no-edit", workdir: dir })).toMatch(/add/);
    done({ stage: "execute" });
    done({ stage: "resolve", note: "A.java: 3 채택" });
    reply();
    done({ stage: "resolve", user_approved: true });
    expect(gateTool(SID, "edit", { filePath: "A.java" })).toMatch(/approved resolution/);
    expect(gateTool(SID, "edit", { filePath: path.join(dir, "A.java") })).toBeNull();
    expect(gateTool(SID, "bash", { command: "git add A.java B.java", workdir: dir })).toMatch(/B\.java/);
    expect(done({ stage: "execute", abort: true })).toMatch(/aborted/);
    expect(git(dir, "status", "--porcelain")).toBe("");
  });

  test("a Korean file name in a conflict is listed as-is", () => {
    const dir = makeWorktree("feature/v");
    put(dir, "주문.java", "a\n");
    git(dir, "add", "-A");
    git(dir, "commit", "-qm", "feat: 주문");
    put(repo, "주문.java", "b\n");
    git(repo, "add", "-A");
    git(repo, "commit", "-qm", "feat: 주문 b");
    approve({ action: "sync", branch: "feature/v", base: "develop" });
    spawnSync("git", ["merge", "--no-edit", "develop"], { cwd: dir });
    expect(done({ stage: "execute" })).toContain("주문.java");
    expect(getSession(SID)!.conflicts).toEqual(["주문.java"]);
  });

  test("a merge without conflicts goes straight to verify", () => {
    const dir = makeWorktree("feature/v");
    put(repo, "B.java", "b");
    git(repo, "add", "B.java");
    git(repo, "commit", "-qm", "feat: B");
    approve({ action: "sync", branch: "feature/v", base: "develop" });
    expect(done({ stage: "execute" })).toMatch(/not merged/);
    git(dir, "merge", "-q", "--no-edit", "develop");
    expect(done({ stage: "execute" })).toMatch(/verify/);
  });
});

describe("a merge left in progress outside the workflow", () => {
  function leftMerge(branch: string): string {
    const w = makeWorktree(branch);
    put(repo, "A.java", "class A {\n  int v = 2;\n}\n");
    git(repo, "commit", "-qam", "base side");
    put(w, "A.java", "class A {\n  int v = 3;\n}\n");
    git(w, "commit", "-qam", "work side");
    spawnSync("git", ["merge", "--no-edit", "develop"], { cwd: w });
    return w;
  }

  test("sync with the same base resumes it: plan, then execute goes to resolve", () => {
    leftMerge("feature/x");
    const approved = approve({ action: "sync", branch: "feature/x", base: "develop" });
    expect(approved).toMatch(/Plan approved/);
    expect(approved).toMatch(/already in progress: do not run git merge again/);
    expect(done({ stage: "execute" })).toMatch(/Merge conflicts in: A.java/);
  });

  test("it can be aborted from the execute stage it lands in", () => {
    const w = leftMerge("feature/x");
    approve({ action: "sync", branch: "feature/x", base: "develop" });
    expect(done({ stage: "execute", abort: true })).toMatch(/Merge aborted/);
    expect(spawnSync("git", ["rev-parse", "--verify", "--quiet", "MERGE_HEAD"], { cwd: w }).status).not.toBe(0);
  });

  test("a different base or a commit are refused with a way out", () => {
    leftMerge("feature/x");
    git(repo, "branch", "other", "develop~1");
    expect(done({ stage: "plan", note: "p", inputs: { action: "sync", branch: "feature/x", base: "other" } })).toMatch(/merging develop|base "develop"|not other/);
    endSession(SID);
    startSession(SID, "요청", repo);
    expect(done({ stage: "plan", note: "p", inputs: { action: "commit", branch: "feature/x", message: "feat: 수정" } })).toMatch(/action "sync"/);
  });
});

describe("cleanup", () => {
  test("refuses uncommitted changes and commits that are neither merged nor pushed", () => {
    const dir = makeWorktree("feature/v");
    put(dir, "B.java", "b");
    expect(done({ stage: "plan", note: "p", inputs: { action: "cleanup", branch: "feature/v", base: "develop" } })).toMatch(/uncommitted/);
    git(dir, "add", "B.java");
    git(dir, "commit", "-qm", "feat: B");
    expect(done({ stage: "plan", note: "p", inputs: { action: "cleanup", branch: "feature/v", base: "develop" } })).toMatch(/not pushed/);
  });

  test("base must be another branch", () => {
    makeWorktree("feature/v");
    expect(done({ stage: "plan", note: "p", inputs: { action: "cleanup", branch: "feature/v", base: "feature/v" } })).toMatch(/another branch/);
    expect(done({ stage: "plan", note: "p", inputs: { action: "cleanup", branch: "feature/v", base: "HEAD~0" } })).toMatch(/as a branch/);
  });

  test("a merged branch: the plugin removes the worktree and the branch", () => {
    const dir = makeWorktree("feature/v");
    put(dir, "B.java", "b");
    git(dir, "add", "B.java");
    git(dir, "commit", "-qm", "feat: B");
    git(repo, "merge", "-q", "--no-edit", "feature/v");
    expect(approve({ action: "cleanup", branch: "feature/v", base: "develop" })).toMatch(/Removed/);
    expect(fs.existsSync(dir)).toBe(false);
    expect(git(repo, "branch", "--list", "feature/v")).toBe("");
    expect(done({ stage: "verify", note: "ok", result: "pass" })).toMatch(/closed/);
  });

  test("pushed but not merged: allowed only after the user sees the risk", () => {
    const remote = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "git-wf-remote-")));
    try {
      git(remote, "init", "-q", "--bare");
      git(repo, "remote", "add", "origin", remote);
      const dir = makeWorktree("feature/v");
      put(dir, "B.java", "b");
      git(dir, "add", "B.java");
      git(dir, "commit", "-qm", "feat: B");
      git(dir, "push", "-q", "origin", "feature/v");
      const accepted = done({ stage: "plan", note: "p", inputs: { action: "cleanup", branch: "feature/v", base: "develop" } });
      expect(accepted).toMatch(/RISK[\s\S]*not merged into develop/);
      reply();
      expect(done({ stage: "plan", user_approved: true })).toMatch(/Removed/);
    } finally {
      fs.rmSync(remote, { recursive: true, force: true });
    }
  });
});

test("every stage guide names the stage tool", () => {
  for (const stage of ["plan", "execute", "resolve", "verify"] as const) expect(renderStageGuide(stage, getSession(SID)!)).toContain("f_git_workflow_stage");
});
