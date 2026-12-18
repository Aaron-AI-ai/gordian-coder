/**
 * /f-git-workflow harness: the stage graph, its per-session state and the worktree rule.
 *
 * The conventions live in the `f-git-workflow` skill; this file owns the flow. A new branch
 * always gets its own worktree under `.worktree/<branch>`, and the plugin (never the model)
 * runs `git worktree add`, `git worktree remove`, `git branch -D` and `git merge --abort`.
 * No report: the session closes when verify passes.
 *
 *   plan ─start/cleanup (plugin runs it)─────────────→ verify
 *   plan → execute ─commit / merge without conflict──→ verify ─fail→ execute
 *             ↑  └─conflict→ resolve (proposal, user approval)
 *             └─────────────────┘
 */

import { spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { GIT_SKILL_NAME } from "../pb-online/names";
import { MAX_WAIT_CALLS, SessionStore, awaitingReply, noteReply, planStage, takeAbort, type PlanSession } from "../plan-gate";
import { WRITES, targetsOf } from "../pb-online/workflow";
import { BLANK, conflictReport } from "./conflict-report";
import { type ConflictPick, type ConflictRef, applyPicks, snapshotConflicts } from "./conflict-apply";
import { type BashPolicy, checkCommand } from "./bash-policy";

export { GIT_SKILL_NAME as SKILL_NAME, MAX_WAIT_CALLS };

export const COMMAND_NAME = "f-git-workflow";
export const STAGE_TOOL = "f_git_workflow_stage";
export const APPLY_TOOL = "f_git_conflict_apply";
export type { ConflictPick };
export const WORKTREE_DIR = ".worktree";
export const MAX_REWORK = 3;
// ponytail: in-memory like the other stage workflows, so a server restart drops the gate.
const MAX_SESSIONS = 50;
const TAG = `[${COMMAND_NAME}]`;

export type GitStageId = "plan" | "execute" | "resolve" | "verify";
export const ACTIONS = ["start", "commit", "sync", "cleanup"] as const;
export type GitAction = (typeof ACTIONS)[number];
export const BRANCH_PREFIXES = ["feature", "bugfix", "hotfix", "refactor", "docs", "test", "chore"] as const;
export const COMMIT_TYPES = ["feat", "fix", "docs", "style", "refactor", "perf", "test", "chore", "ci"] as const;

export interface GitPlanInputs {
  action: GitAction;
  branch: string;
  base?: string;
  message?: string;
}

export interface GitSession extends PlanSession<GitPlanInputs> {
  stage: GitStageId;
  request: string;
  cwd: string;
  inputs?: GitPlanInputs;
  /** The main checkout (first entry of `git worktree list`). */
  root?: string;
  /** The branch's worktree, absolute. */
  worktree?: string;
  plan?: string;
  planAt?: number;
  userRepliedAt?: number;
  awaitingCalls: number;
  /** cleanup: what the user must accept before the plugin deletes anything. */
  risks: string[];
  headAtApproval?: string;
  /** sync: unmerged files, relative to the worktree. */
  conflicts: string[];
  /** resolve: the report template with git's facts filled in; the model fills its {{...}} blanks. */
  conflictReport?: string;
  /** resolve: the numbered conflicts the report showed, for f_git_conflict_apply. */
  hunks: ConflictRef[];
  proposal?: string;
  proposalAt?: number;
  resolveApproved: boolean;
  rework: number;
}

export interface GitStageInput {
  stage: GitStageId;
  note?: string;
  inputs?: Partial<GitPlanInputs>;
  user_approved?: boolean;
  result?: "pass" | "fail";
  abort?: boolean;
}

const sessions = new SessionStore<GitSession>(MAX_SESSIONS);

export function startSession(sessionId: string, request: string, cwd: string): GitSession {
  return sessions.start(sessionId, { stage: "plan", request, cwd, awaitingCalls: 0, risks: [], conflicts: [], hunks: [], resolveApproved: false, rework: 0 });
}

export const getSession = (sessionId: string): GitSession | undefined => sessions.get(sessionId);
export function endSession(sessionId: string): void {
  sessions.delete(sessionId);
}

export function noteUserMessage(sessionId: string, createdAt: number): void {
  const session = sessions.get(sessionId);
  if (session) noteReply(session, createdAt);
}

export function takeAbortRequest(sessionId: string): boolean {
  const session = sessions.get(sessionId);
  return session ? takeAbort(session) : false;
}

// ---------------------------------------------------------------- git helpers

function git(cwd: string, ...args: string[]): { ok: boolean; out: string; err: string } {
  // quotepath off: Korean file names come back as-is, not as "\355\225..." escapes.
  const r = spawnSync("git", ["-c", "core.quotepath=off", ...args], { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
  return { ok: r.status === 0, out: (r.stdout ?? "").trim(), err: (r.stderr ?? "").trim() || (r.error?.message ?? "") };
}

const real = (p: string): string => (fs.existsSync(p) ? fs.realpathSync(p) : path.resolve(p));
const inside = (child: string, parent: string): boolean => child === parent || child.startsWith(parent + path.sep);

interface WorktreeEntry {
  path: string;
  branch?: string;
}

function worktrees(cwd: string): WorktreeEntry[] {
  const r = git(cwd, "worktree", "list", "--porcelain");
  if (!r.ok) return [];
  return r.out.split(/\n\n+/).map((block) => {
    const p = /^worktree (.+)$/m.exec(block)?.[1];
    const b = /^branch refs\/heads\/(.+)$/m.exec(block)?.[1];
    return { path: real(p ?? ""), branch: b };
  });
}

function rootOf(session: GitSession): string | undefined {
  session.root ??= worktrees(session.cwd)[0]?.path;
  return session.root;
}

const worktreePath = (root: string, branch: string): string => path.join(root, WORKTREE_DIR, ...branch.split("/"));

/** The branch's worktree, only when it lives under `.worktree/`. */
function worktreeOf(root: string, branch: string): string | undefined {
  const dir = real(path.join(root, WORKTREE_DIR));
  return worktrees(root).find((w) => w.branch === branch && inside(w.path, dir))?.path;
}

/** A local or remote-tracking branch; an arbitrary commit would make "merged into base" meaningless. */
const isBranchRef = (cwd: string, ref: string): boolean =>
  git(cwd, "show-ref", "--verify", "--quiet", `refs/heads/${ref}`).ok || git(cwd, "show-ref", "--verify", "--quiet", `refs/remotes/${ref}`).ok;
const branchExists = (cwd: string, branch: string): boolean => git(cwd, "rev-parse", "--verify", "--quiet", `refs/heads/${branch}`).ok;
const isAncestor = (cwd: string, a: string, b: string): boolean => git(cwd, "merge-base", "--is-ancestor", a, b).ok;
const lines = (s: string): string[] => s.split("\n").map((l) => l.trim()).filter(Boolean);
const dirty = (cwd: string): string[] => lines(git(cwd, "status", "--porcelain").out);
const unmerged = (cwd: string): string[] => lines(git(cwd, "diff", "--name-only", "--diff-filter=U").out);
const merging = (cwd: string): boolean => git(cwd, "rev-parse", "--verify", "--quiet", "MERGE_HEAD").ok;
const head = (cwd: string): string => git(cwd, "rev-parse", "HEAD").out;

function withMarkers(cwd: string, files: string[]): string[] {
  return files.filter((f) => {
    const abs = path.join(cwd, f);
    return fs.existsSync(abs) && /^(?:<{7}|>{7})(?: |$)/m.test(fs.readFileSync(abs, "utf-8"));
  });
}

/** `.worktree/` never shows up in the main checkout's status; `.git/info/exclude` stays local. */
function ensureExcluded(root: string): void {
  const common = path.resolve(root, git(root, "rev-parse", "--git-common-dir").out);
  const file = path.join(common, "info", "exclude");
  const current = fs.existsSync(file) ? fs.readFileSync(file, "utf-8") : "";
  if (current.split(/\r?\n/).includes(`/${WORKTREE_DIR}/`)) return;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, `${current === "" || current.endsWith("\n") ? "" : "\n"}/${WORKTREE_DIR}/\n`);
}

// ---------------------------------------------------------------- formats

export function checkBranchName(name: string): string | null {
  const m = /^([^/]+)\/(.+)$/.exec(name);
  if (!m || !(BRANCH_PREFIXES as readonly string[]).includes(m[1]!)) {
    return `branch ${name} must start with a prefix: one of ${BRANCH_PREFIXES.map((p) => `${p}/`).join(", ")}`;
  }
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(m[2]!)) {
    return `branch ${name}: after the prefix write a short English summary in lowercase words joined by hyphens (e.g. feature/add-order-paging)`;
  }
  if (name.length > 50) return `branch ${name} is longer than 50 characters; shorten the summary`;
  return null;
}

const HEADER = new RegExp(`^(${COMMIT_TYPES.join("|")})(\\([a-z0-9][a-z0-9-]*\\))?!?: (.+)$`);

export function checkCommitMessage(message: string): string[] {
  const all = message.replace(/\r\n/g, "\n").trim().split("\n");
  const header = all[0] ?? "";
  const problems: string[] = [];
  const m = HEADER.exec(header);
  if (!m) problems.push(`the first line must be "type(scope): 제목" with type one of ${COMMIT_TYPES.join(", ")} (scope optional)`);
  const subject = m?.[3] ?? header;
  if (!/[가-힣]/.test(subject)) problems.push("the subject must be written in Korean");
  if (/[.。]$/.test(subject)) problems.push("the subject must not end with a period");
  if (header.length > 72) problems.push("the first line must be at most 72 characters");
  if (all.length > 1 && all[1]!.trim() !== "") problems.push("put a blank line between the subject and the body");
  return problems;
}

const normalizeMessage = (s: string): string => s.replace(/\r\n/g, "\n").split("\n").map((l) => l.trimEnd()).join("\n").trim();

// ---------------------------------------------------------------- guides

const PLAN_STEPS = [
  `Load the \`${GIT_SKILL_NAME}\` skill with the skill tool. If it is missing, STOP and tell the user to run \`gdc fico-check\`.`,
  'Pick the action from the request: "start" (new branch in its own worktree), "commit", "sync" (merge the base branch into the work branch) or "cleanup" (remove a finished branch and its worktree). Pushing, merge requests and merging into develop/main are not part of this command: tell the user to do them in GitLab. If the action is unclear, ask the user and END YOUR TURN.',
  `Inspect the repository with read-only git through bash (status, branch, worktree list, log, diff). Nothing else runs in plan. Work branches live in \`${WORKTREE_DIR}/<branch>\`.`,
  'start: `base` = develop if it exists, else main or master (ask when unsure). `branch` = prefix/summary by the skill\'s naming rule: an English summary of the work in lowercase words with hyphens, no issue number (e.g. feature/add-order-paging). The plugin creates the worktree after approval.',
  "commit: if the request does not say what changed and why, ask the user first and END YOUR TURN. Then read `git status` and `git diff` in the worktree and write `message` in Korean in the skill's format (`type(scope): 제목`, blank line, body with what and why). The plugin commits nothing itself; it checks the format.",
  "sync: `base` = the branch to merge in (e.g. develop, or origin/develop to take the remote's latest). The worktree must have no uncommitted changes.",
  "cleanup: `base` = the branch it was merged into. The plugin refuses uncommitted changes and commits that are neither merged nor pushed, and lists any other risk; show every RISK line to the user.",
  `Call ${STAGE_TOOL} with stage "plan", the plan as \`note\`, and \`inputs\` (action, branch, base for start/sync/cleanup, message for commit). Write the plan for the user in your reply before this call; once it is accepted, END YOUR TURN. Any further tool call while the plan waits is refused, and repeated calls stop the turn.`,
  `After the user approves, call ${STAGE_TOOL} with stage "plan" and user_approved=true. If they ask for changes, submit a new \`note\` and \`inputs\` and ask again.`,
];

function executeSteps(session: GitSession): string[] {
  const wt = session.worktree ?? `${WORKTREE_DIR}/<branch>`;
  const base = session.inputs?.base ?? "<base>";
  const run = `Run every bash command with \`workdir\` = ${wt}. Never use cd or git -C.`;
  if (session.inputs?.action === "commit") {
    return [
      run,
      "`git add -A`, then `git commit` with the approved message exactly: the subject as the first `-m`, each body paragraph as another `-m`. Quote each with single quotes ('...'): $ and backticks are refused outside them.",
      `Call ${STAGE_TOOL} with stage "execute".`,
    ];
  }
  if (session.resolveApproved) {
    return [
      run,
      `Settle each conflict exactly as the approved proposal says. For one that keeps the work side, the incoming side, or both, call ${APPLY_TOOL} with its report number (충돌 1-2 is "1-2") and use=work|incoming|both: the plugin splices the file, you retype nothing. Only a conflict that needs new code: use=text with the final code, or \`edit\` by absolute path (${session.conflicts.map((f) => path.join(wt, f)).join(", ")}). Remove every conflict marker. Any other file is refused. A file the proposal deletes: \`git rm <file>\`.`,
      "Compile when the project allows it (e.g. `./gradlew :<module>:compileJava`, `mvn -q compile`) and fix only what the merge broke, inside those files.",
      `\`git add ${session.conflicts.join(" ")}\` then \`git commit --no-edit\`.`,
      `Call ${STAGE_TOOL} with stage "execute". If the approved resolution cannot be carried out, tell the user and, if they want to give up, call it with abort=true (the plugin runs \`git merge --abort\`).`,
    ];
  }
  if (session.worktree && merging(session.worktree)) {
    return [run, `The merge of ${base} is already in progress: do not run git merge again and do not edit anything. Call ${STAGE_TOOL} with stage "execute" now; with conflicts the plugin moves you to resolve. If the user wants to give up the merge, call it with abort=true.`];
  }
  return [
    run,
    `${base.startsWith("origin/") ? "`git fetch origin`, then " : ""}\`git merge --no-edit ${base}\`.`,
    "Only `git fetch [origin]` and exactly that merge are allowed. If the merge stops with conflicts, do NOT edit, add or commit anything: the plugin first needs your resolution proposal and the user's approval.",
    `Call ${STAGE_TOOL} with stage "execute". With conflicts the plugin moves you to resolve.`,
  ];
}

const RESOLVE_STEPS = (session: GitSession): string[] => [
  `Conflicted files: ${session.conflicts.join(", ") || "(see git status)"}. Nothing is edited in this stage; bash is read-only.`,
  "Below is the conflict report template. The plugin filled in what git knows: where each conflict is, both sides' code, and the commits and authors. Keep all of it exactly as given and only replace every {{...}} blank, in Korean. To fill them, read the code around each conflict and both sides (`git show :2:<file>` the work branch, `:3:<file>` the merged-in branch, `git show <commit>`).",
  "충돌 원인: what each side changed and why, from the commits and the code. 해결안: the final code, or exactly how to combine both sides. Where the intent is unclear, write the question for the user instead of choosing.",
  `Call ${STAGE_TOOL} with stage "resolve" and the filled report as \`note\`. Then show the same filled report to the user in your reply, word for word, END YOUR TURN and wait for the user.`,
  ...(session.conflictReport ? [`Conflict report template:\n${session.conflictReport}`] : []),
  `After the user approves, call ${STAGE_TOOL} with stage "resolve" and user_approved=true. If they want changes, submit a new \`note\`. If they want to give up, call it with abort=true: the plugin runs \`git merge --abort\`.`,
];

function verifySteps(session: GitSession): string[] {
  const action = session.inputs?.action;
  const check: Record<GitAction, string> = {
    start: "Confirm with `git worktree list` that the branch has its worktree.",
    commit: "Check `git log -1` and `git status` in the worktree: the approved message and nothing left uncommitted.",
    sync: "Review `git show --stat HEAD` and the resolved files' diff against the approved proposal (read-only).",
    cleanup: "Confirm with `git worktree list` and `git branch` that the worktree and the branch are gone.",
  };
  return [
    action ? check[action] : "Check the result with read-only git.",
    `Call ${STAGE_TOOL} with stage "verify", \`result\` "pass" or "fail" and \`note\` = what you checked. The plugin checks the repository itself as well.`,
  ];
}

const GOALS: Record<GitStageId, string> = {
  plan: "Understand the request and the repository, then get the user's approval. Nothing changes here.",
  execute: "Run the approved git operation inside the branch's worktree.",
  resolve: "Propose how to resolve every merge conflict and get the user's approval before any edit.",
  verify: "Check the result. Read-only.",
};

const TOOLS: Record<GitStageId, string> = {
  plan: "skill, read, grep, glob, bash (read-only git)",
  execute: "bash (git in the worktree), read; edit only after an approved resolution",
  resolve: "read, grep, bash (read-only git)",
  verify: "read, bash (read-only git)",
};

export function renderStageGuide(stageId: GitStageId, session?: GitSession): string {
  const steps =
    stageId === "plan" ? PLAN_STEPS : stageId === "execute" ? executeSteps(session ?? ({} as GitSession)) : stageId === "resolve" ? RESOLVE_STEPS(session ?? ({ conflicts: [] } as unknown as GitSession)) : verifySteps(session ?? ({} as GitSession));
  const action = session?.inputs ? ` — ${session.inputs.action} ${session.inputs.branch}` : "";
  return [
    `${TAG} Current stage: ${stageId}${action} (plan → execute → [resolve] → verify)`,
    `Goal: ${GOALS[stageId]}`,
    `Skill: ${GIT_SKILL_NAME}`,
    "Steps:",
    ...steps.map((step, i) => `${i + 1}. ${step}`),
    `Recommended tools: ${TOOLS[stageId]}`,
    `To finish this stage call ${STAGE_TOOL} with stage "${stageId}".`,
  ].join("\n");
}

// ---------------------------------------------------------------- gate

function waiting(session: GitSession): boolean {
  if (awaitingReply(session)) return true;
  if (session.stage !== "resolve" || session.proposalAt === undefined) return false;
  return session.userRepliedAt === undefined || session.userRepliedAt <= session.proposalAt;
}

function gateBash(session: GitSession, args: Record<string, unknown>): string | null {
  const dir = real(path.resolve(session.cwd, typeof args.workdir === "string" ? args.workdir : "."));
  let policy: BashPolicy = "read";
  if (session.stage === "execute" && session.worktree) {
    if (dir !== real(session.worktree)) return `${COMMAND_NAME}: run git in the branch's worktree: set the bash \`workdir\` to ${session.worktree}.`;
    policy = session.inputs?.action === "commit" ? "commit" : session.resolveApproved ? "resolved" : "sync";
  } else {
    const root = rootOf(session) ?? real(session.cwd);
    if (!inside(dir, root)) return `${COMMAND_NAME}: workdir ${dir} is outside the repository ${root}.`;
  }
  const problem = checkCommand(typeof args.command === "string" ? args.command : "", policy, { base: session.inputs?.base, files: session.conflicts });
  return problem ? `${COMMAND_NAME}: ${problem}` : null;
}

/** Returns a rejection message, or null to allow. Sessions outside the workflow always pass. */
export function gateTool(sessionId: string, tool: string, args: Record<string, unknown>): string | null {
  const session = sessions.get(sessionId);
  if (!session) return null;
  if (tool !== STAGE_TOOL && waiting(session)) {
    session.awaitingCalls += 1;
    return `${COMMAND_NAME}: waiting for the user's reply. Do not call ${tool} or any other tool. END YOUR TURN now.`;
  }
  if (tool === "task") return `${COMMAND_NAME}: task is not allowed; do the work yourself.`;
  if (tool === APPLY_TOOL && (session.stage !== "execute" || !session.resolveApproved || !session.worktree)) {
    return `${COMMAND_NAME}: ${tool} is not allowed in the ${session.stage} stage. Conflicts are settled only after the user approved the resolution.\n\n${renderStageGuide(session.stage, session)}`;
  }
  if (WRITES.includes(tool)) {
    if (session.stage !== "execute" || !session.resolveApproved || !session.worktree) {
      return `${COMMAND_NAME}: ${tool} is not allowed in the ${session.stage} stage. Files change only to resolve merge conflicts, after the user approved the resolution.\n\n${renderStageGuide(session.stage, session)}`;
    }
    if (tool === "apply_patch" && typeof args.patchText === "string" && /^\*\*\* (?:Delete File|Move to):/m.test(args.patchText)) {
      return `${COMMAND_NAME}: apply_patch may not delete or move files.`;
    }
    const allowed = new Set(session.conflicts.map((f) => real(path.join(session.worktree!, f))));
    const targets = targetsOf(tool, args);
    if (targets.length === 0) return `${COMMAND_NAME}: ${tool} without a file path is not allowed here; use edit with the conflicted file's absolute path.`;
    // OpenCode resolves a relative path against the session directory (the main checkout), not the worktree.
    const other = targets.filter((f) => !allowed.has(real(path.resolve(session.cwd, f))));
    if (other.length > 0) return `${COMMAND_NAME}: ${other.join(", ")} is not part of the approved resolution. Edit only, by absolute path: ${session.conflicts.map((f) => path.join(session.worktree!, f)).join(", ")}.`;
    return null;
  }
  if (tool === "bash") return gateBash(session, args);
  return null;
}

// ---------------------------------------------------------------- plan

const reject = (why: string): string => `Rejected: ${why}`;

/** Why cleanup must not run at all (uncommitted changes, unpushed and unmerged commits). */
function cleanupBlockers(root: string, branch: string, base: string, wt: string | undefined): string | null {
  if (wt) {
    const status = git(wt, "status", "--porcelain");
    if (!status.ok) return `git status failed in ${wt} (${status.err}); nothing is deleted.`;
    const changes = lines(status.out);
    if (changes.length > 0) return `${wt} has uncommitted changes (${changes.slice(0, 5).join("; ")}). Commit them (action commit) or let the user decide; nothing is deleted.`;
  }
  const r = git(root, "rev-list", `refs/heads/${branch}`, "--not", base, "--remotes", "--");
  if (!r.ok) return `git rev-list failed (${r.err}); nothing is deleted.`;
  const unpushed = lines(r.out);
  if (unpushed.length > 0) {
    return `${branch} has ${unpushed.length} commit(s) that are not merged into ${base} and not pushed to any remote. Deleting the branch would lose them; nothing is deleted. Tell the user to push or merge them first.`;
  }
  return null;
}

function submitPlan(session: GitSession, input: GitStageInput): string {
  const i = input.inputs ?? {};
  const action = i.action as GitAction;
  if (!(ACTIONS as readonly string[]).includes(action)) {
    return reject(`action must be one of ${ACTIONS.join(", ")}. Push, merge requests and merging into develop/main are done by the user in GitLab.`);
  }
  const root = rootOf(session);
  if (!root) return reject("this directory is not a git repository. Tell the user and END YOUR TURN.");
  const branch = (i.branch ?? "").trim();
  const base = (i.base ?? "").trim();
  const message = i.message === undefined ? undefined : normalizeMessage(i.message);
  if (!branch) {
    const dir = real(path.join(root, WORKTREE_DIR));
    const names = worktrees(root).filter((w) => w.branch && inside(w.path, dir)).map((w) => w.branch);
    const hint = action === "start" ? "the new branch name by the skill's naming rule" : names.length > 0 ? `one of the worktree branches: ${names.join(", ")}` : "the work branch";
    return reject(`\`branch\` is required in \`inputs\`: ${hint}. Send \`inputs.branch\` with the same note.`);
  }
  if (action !== "commit" && !base) return reject(`\`base\` is required for ${action}.`);
  if (base && !isBranchRef(root, base)) return reject(`base ${base} does not exist as a branch. Check \`git branch -a\` and submit again.`);
  if (base && base === branch) return reject("`base` must be another branch than `branch`.");

  let wt: string | undefined;
  const risks: string[] = [];
  switch (action) {
    case "start": {
      const problem = checkBranchName(branch);
      if (problem) return reject(`${problem}.`);
      if (branchExists(root, branch)) return reject(`branch ${branch} already exists. Choose another name, or use commit/sync on its worktree.`);
      wt = worktreePath(root, branch);
      if (fs.existsSync(wt)) return reject(`${wt} already exists. Choose another branch name.`);
      break;
    }
    case "commit":
    case "sync": {
      wt = worktreeOf(root, branch);
      if (!wt) return reject(`${branch} has no worktree under ${WORKTREE_DIR}/. /f-git-workflow works only in the worktrees it creates; start one with action "start".`);
      if (merging(wt)) {
        // A merge left in progress (an earlier session, or git run outside the workflow): sync resumes it.
        const merged = git(wt, "for-each-ref", "--points-at", "MERGE_HEAD", "--format=%(refname:short)", "refs/heads", "refs/remotes");
        const names = merged.ok ? lines(merged.out) : [];
        const way = names.length > 0 ? `action "sync" with base "${names[0]}"` : `action "sync" with the branch being merged as base`;
        if (action === "commit") return reject(`a merge is in progress in ${wt}. Plan ${way} to resolve or abort it first.`);
        const mergeHead = git(wt, "rev-parse", "MERGE_HEAD").out.trim();
        const baseHead = git(wt, "rev-parse", base).out.trim();
        if (mergeHead !== baseHead) return reject(`a merge is in progress in ${wt}, merging ${names.join(", ") || mergeHead.slice(0, 8)}, not ${base}. Plan ${way} to resolve or abort it first.`);
        risks.push(`a merge of ${base} into ${branch} is already in progress (started outside this workflow); it will be continued: conflicts get a proposal for your approval, or you can abort it.`);
        break;
      }
      if (action === "commit") {
        if (!message) return reject("`message` is required for commit: the Korean commit message in the skill's format.");
        const problems = checkCommitMessage(message);
        if (problems.length > 0) return reject(`the commit message breaks the format:\n- ${problems.join("\n- ")}\nRewrite it and submit again.`);
        if (dirty(wt).length === 0) return reject(`nothing to commit in ${wt}. Tell the user and END YOUR TURN.`);
      } else if (dirty(wt).length > 0) {
        return reject(`${wt} has uncommitted changes. Commit them first (action commit), then sync.`);
      }
      break;
    }
    case "cleanup": {
      if (!branchExists(root, branch)) return reject(`branch ${branch} does not exist.`);
      if (worktrees(root)[0]?.branch === branch) return reject(`${branch} is checked out in the main checkout; it cannot be cleaned up here.`);
      wt = worktreeOf(root, branch);
      const blocker = cleanupBlockers(root, branch, base, wt);
      if (blocker) return reject(blocker);
      if (!isAncestor(root, `refs/heads/${branch}`, base)) {
        risks.push(`${branch} is not merged into ${base}: its commits stay only on the remote branch after the local branch is deleted (fine if the merge request was squash-merged).`);
      }
      if (!wt) risks.push(`${branch} has no worktree under ${WORKTREE_DIR}/; only the local branch is deleted.`);
      break;
    }
  }

  Object.assign(session, {
    inputs: { action, branch, base: base || undefined, message },
    worktree: wt,
    risks,
    plan: input.note,
    planAt: Date.now(),
    userRepliedAt: undefined,
    awaitingCalls: 0,
  });
  const riskText = risks.length > 0 ? `\nRISK — show these lines to the user word for word and ask whether to go on:\n${risks.map((r) => `- ${r}`).join("\n")}` : "";
  return `Plan recorded.${riskText}\nShow the plan to the user and END YOUR TURN; do not continue until they reply.`;
}

function advance(session: GitSession, to: GitStageId, lead: string): string {
  session.stage = to;
  return `${lead}\n\n${renderStageGuide(to, session)}`;
}

function close(sessionId: string, text: string): string {
  sessions.delete(sessionId);
  return text;
}

function approvePlan(sessionId: string, session: GitSession): string {
  const { action, branch, base } = session.inputs!;
  const root = rootOf(session)!;
  if (action === "start") {
    const wt = session.worktree!;
    const r = git(root, "worktree", "add", "-b", branch, wt, base!);
    if (!r.ok) return close(sessionId, `git worktree add failed: ${r.err}\nWorkflow closed. Tell the user the error.`);
    ensureExcluded(root);
    session.worktree = real(wt);
    return advance(session, "verify", `Created worktree ${path.relative(root, wt)} on the new branch ${branch} from ${base}.`);
  }
  if (action === "cleanup") {
    // State may have changed while the user read the plan.
    const blocker = cleanupBlockers(root, branch, base!, session.worktree);
    if (blocker) return close(sessionId, `Cleanup stopped: ${blocker}\nWorkflow closed. Tell the user.`);
    if (session.worktree) {
      const r = git(root, "worktree", "remove", session.worktree);
      if (!r.ok) return close(sessionId, `git worktree remove failed: ${r.err}\nNothing else was deleted. Workflow closed. Tell the user the error.`);
    }
    const r = git(root, "branch", "-D", branch);
    if (!r.ok) return close(sessionId, `git branch -D failed: ${r.err}\nWorkflow closed. Tell the user the error.`);
    git(root, "worktree", "prune");
    return advance(session, "verify", `Removed ${session.worktree ? `the worktree ${path.relative(root, session.worktree)} and ` : ""}the branch ${branch}.`);
  }
  session.headAtApproval = head(session.worktree!);
  return advance(session, "execute", "Plan approved.");
}

/** Fields left out (models often repeat only some when approving) keep their recorded value. */
function sameInputs(given: Partial<GitPlanInputs>, recorded: GitPlanInputs | undefined): boolean {
  if (!recorded) return false;
  return (Object.keys(given) as (keyof GitPlanInputs)[]).every((k) => {
    const v = given[k];
    if (typeof v !== "string" || v.trim() === "") return true;
    return (k === "message" ? normalizeMessage(v) : v.trim()) === recorded[k];
  });
}

function completePlan(sessionId: string, session: GitSession, input: GitStageInput): string {
  return planStage(session, input, {
    sameInputs: (given) => sameInputs(given, session.inputs),
    submit: (call) => submitPlan(session, call),
    approve: () => approvePlan(sessionId, session),
  });
}

// ---------------------------------------------------------------- execute / resolve

function completeExecute(session: GitSession): string {
  const wt = session.worktree!;
  const { action, base, branch } = session.inputs!;
  if (action === "commit") {
    if (head(wt) === session.headAtApproval) return reject("no commit has been made yet. Run `git add -A` and `git commit` in the worktree.");
    return advance(session, "verify", `Committed on ${branch}.`);
  }
  const open = unmerged(wt);
  if (open.length > 0) {
    if (session.resolveApproved && open.every((f) => session.conflicts.includes(f))) {
      return reject(`still unmerged: ${open.join(", ")}. Edit them as approved, \`git add\` them and \`git commit --no-edit\`.`);
    }
    const report = conflictReport(wt, branch, base!, open);
    Object.assign(session, { conflicts: open, conflictReport: report, hunks: snapshotConflicts(wt, open), resolveApproved: false, proposal: undefined, proposalAt: undefined });
    return advance(session, "resolve", `Merge conflicts in: ${open.join(", ")}. Do not edit yet.`);
  }
  const problems = syncProblems(session);
  if (problems.length > 0) return reject(problems.join("\n"));
  return advance(session, "verify", `${base} is merged into ${branch}.`);
}

function syncProblems(session: GitSession): string[] {
  const wt = session.worktree!;
  const base = session.inputs!.base!;
  const problems: string[] = [];
  const open = unmerged(wt);
  if (open.length > 0) problems.push(`still unmerged: ${open.join(", ")}`);
  else if (merging(wt)) problems.push("the merge is not committed yet: run `git commit --no-edit`.");
  const marked = withMarkers(wt, session.conflicts);
  if (marked.length > 0) problems.push(`conflict markers remain in ${marked.join(", ")}: resolve them, then \`git add\` and \`git commit --amend --no-edit\`.`);
  if (open.length === 0 && !merging(wt) && !isAncestor(wt, base, "HEAD")) problems.push(`${base} is not merged into ${session.inputs!.branch} yet: run \`git merge --no-edit ${base}\` in the worktree.`);
  return problems;
}

/** Settles conflicts by report number in the approved resolution (see conflict-apply.ts). */
export function applyConflicts(sessionId: string, picks: ConflictPick[]): string {
  const session = sessions.get(sessionId);
  if (!session) return `No /${COMMAND_NAME} workflow is active in this session.`;
  if (session.stage !== "execute" || !session.resolveApproved || !session.worktree) {
    return reject(`conflicts are settled only in the execute stage, after the user approved the resolution (stage is ${session.stage}).`);
  }
  if (picks.length === 0) return reject("no picks given.");
  const result = applyPicks(session.worktree, session.hunks, picks);
  if ("error" in result) return reject(result.error);
  const left = result.open.length > 0 ? `Still open: ${result.open.join(", ")}.` : "No conflict marker left: `git add` the files and `git commit --no-edit`.";
  return `${result.settled} conflict(s) settled. ${left}`;
}

function abortMerge(sessionId: string, session: GitSession): string {
  const r = git(session.worktree!, "merge", "--abort");
  return close(sessionId, r.ok ? `Merge aborted: ${session.inputs!.branch} is back where it was before the sync. Workflow closed. Tell the user.` : `git merge --abort failed: ${r.err}\nWorkflow closed. Tell the user the error.`);
}

function completeResolve(sessionId: string, session: GitSession, input: GitStageInput): string {
  if (input.abort) return abortMerge(sessionId, session);
  const reworded = input.note !== session.proposal && !input.user_approved;
  if (input.note !== undefined && (!session.proposal || reworded)) {
    if (BLANK.test(input.note)) return reject("the report still has {{...}} blanks. Fill every one (충돌 원인, 해결안) and keep the rest of the template as given.");
    const missing = session.conflicts.filter((f) => !input.note!.includes(f));
    if (missing.length > 0) return reject(`the proposal must cover every conflicted file by its path; missing: ${missing.join(", ")}.`);
    Object.assign(session, { proposal: input.note, proposalAt: Date.now(), userRepliedAt: undefined, awaitingCalls: 0 });
    return "Resolution proposal recorded. Show it to the user and END YOUR TURN; do not continue until they reply.";
  }
  if (!session.proposal) return reject("no proposal is recorded yet. Call again with `note` = the proposal for every conflicted file.");
  if (waiting(session)) {
    session.awaitingCalls += 1;
    return reject("the proposal is recorded and the user has not replied yet. Do not call any tool. END YOUR TURN now.");
  }
  if (!input.user_approved) return reject("pass user_approved=true once the user approved, a revised `note`, or abort=true.");
  session.resolveApproved = true;
  return advance(session, "execute", "Resolution approved.");
}

// ---------------------------------------------------------------- verify

function verifyProblems(session: GitSession): string[] {
  const root = rootOf(session)!;
  const { action, branch, message } = session.inputs!;
  const wt = session.worktree;
  switch (action) {
    case "start":
      return worktreeOf(root, branch) ? [] : [`${branch} has no worktree under ${WORKTREE_DIR}/`];
    case "cleanup":
      return [
        ...(wt && fs.existsSync(wt) ? [`${wt} still exists`] : []),
        ...(branchExists(root, branch) ? [`branch ${branch} still exists`] : []),
      ];
    case "commit": {
      const problems: string[] = [];
      if (head(wt!) === session.headAtApproval) problems.push("no new commit");
      const actual = normalizeMessage(git(wt!, "log", "-1", "--format=%B").out);
      if (actual !== message) problems.push(`the last commit's message differs from the approved message. Amend it with \`git commit --amend\` to exactly:\n${message}`);
      const left = dirty(wt!);
      if (left.length > 0) problems.push(`uncommitted changes remain: ${left.join("; ")}`);
      return problems;
    }
    case "sync":
      return syncProblems(session);
  }
}

const DONE: Record<GitAction, (s: GitSession) => string> = {
  start: (s) => `Tell the user the worktree path ${s.worktree} and that the work for ${s.inputs!.branch} happens there (open that folder in the IDE).`,
  commit: (s) => `Tell the user the commit on ${s.inputs!.branch} and its message.`,
  sync: (s) => `Tell the user that ${s.inputs!.base} is merged into ${s.inputs!.branch}${s.conflicts.length > 0 ? ` and how the conflicts in ${s.conflicts.join(", ")} were resolved` : ""}. Pushing and the merge request are up to them.`,
  cleanup: (s) => `Tell the user what was removed for ${s.inputs!.branch}.`,
};

function completeVerify(sessionId: string, session: GitSession, input: GitStageInput): string {
  if (!input.note) return reject("verify needs a `note` with what you checked.");
  const action = session.inputs!.action;
  const problems = input.result === "fail" ? [input.note] : verifyProblems(session);
  if (problems.length === 0) return close(sessionId, `Verification passed. Workflow closed. ${DONE[action](session)}`);
  if (action === "start" || action === "cleanup") {
    return close(sessionId, `Verification failed:\n${problems.join("\n")}\nWorkflow closed. Tell the user exactly this.`);
  }
  session.rework += 1;
  if (session.rework > MAX_REWORK) return close(sessionId, `Rework limit (${MAX_REWORK}) reached. Workflow closed as INCOMPLETE. Tell the user:\n${problems.join("\n")}`);
  return advance(session, "execute", `Back to execute (rework ${session.rework}/${MAX_REWORK}). Fix:\n${problems.join("\n")}`);
}

export function completeStage(sessionId: string, input: GitStageInput): string {
  const session = sessions.get(sessionId);
  if (!session) return `No /${COMMAND_NAME} workflow is active in this session.`;
  if (input.stage !== session.stage) return reject(`the current stage is ${session.stage}, not ${input.stage}.\n\n${renderStageGuide(session.stage, session)}`);
  switch (session.stage) {
    case "plan":
      return completePlan(sessionId, session, input);
    case "execute":
      if (input.abort && session.inputs?.action === "sync" && merging(session.worktree!)) return abortMerge(sessionId, session);
      return completeExecute(session);
    case "resolve":
      return completeResolve(sessionId, session, input);
    case "verify":
      return completeVerify(sessionId, session, input);
  }
}

export const COMMAND_DESCRIPTION = "Git 작업 흐름(작업 브랜치 시작·커밋·develop 동기화와 충돌 해결·정리)을 워크트리 기반으로 진행";

export const STAGE_TOOL_DESCRIPTION =
  "Finish the current stage of the /f-git-workflow workflow (plan, execute, resolve, verify) and get the next stage's guide. Only callable meaningfully while that workflow is active.";

export const COMMAND_TEMPLATE = `Run a git task (start a work branch, commit, sync with the base branch, clean up) by following the stages below. The plugin enforces them: tools and git commands outside the current stage are rejected, and every ${STAGE_TOOL} result tells you the next stage.

${renderStageGuide("plan")}

User request: $ARGUMENTS`;
