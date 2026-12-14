---
name: f-git-workflow
description: 'Runs everyday git work through the stage-gated /f-git-workflow command (plan, execute, resolve, verify): start a work branch in its own worktree under .worktree/, commit with a Korean Conventional Commits message, merge the base branch into the work branch with AI-proposed and user-approved conflict resolution, and clean up a finished branch. TRIGGER when: user asks to start a branch, commit, sync with develop, resolve merge conflicts, or clean up a branch/worktree, in Korean or English (e.g. "브랜치 만들어줘", "작업 시작할게", "커밋해줘", "develop 최신 받아줘", "충돌 해결해줘", "브랜치 정리해줘"). DO NOT TRIGGER for push or merge requests: the user does those in GitLab.'
---

# f-git-workflow

Everyday git work for a team that is new to git. The user says what they want; the plugin and this skill handle branches, worktrees and commands.
The `/f-git-workflow` command runs the stages below and the plugin enforces them: tools and git commands outside the current stage are rejected, and every stage tool result names the next stage.

## Critical Rules

1. **Every new branch gets its own worktree** in `.worktree/<branch>` inside the project. The plugin creates and removes worktrees; never run `git worktree add/remove`, `git checkout -b` or `git switch` yourself.
2. **Work only in the branch's worktree.** Run git with the bash `workdir` parameter set to the worktree, never `cd` or `git -C`.
3. **No push, no merge into develop/main/master.** Pushing and merge requests are the user's, in GitLab.
4. **No squash, no rebase, no reset, no force.** Merge the base branch into the work branch with a merge commit.
5. **Conflicts are resolved only after the user approves the proposal.**
6. **Nothing is deleted while it could be lost**: cleanup is refused with uncommitted changes or with commits that are neither merged nor pushed.

## Actions

| Action | Example request | What happens |
|--------|-----------------|--------------|
| `start` | "주문 페이징 작업 시작할게" | Propose the branch name; after approval the plugin creates `.worktree/<branch>` from the base branch |
| `commit` | "지금까지 작업 커밋해줘" | Ask what changed and why, write the Korean message in the format; after approval commit in the worktree |
| `sync` | "develop 최신 내용 받아줘" | Merge the base branch into the work branch; on conflicts propose a resolution, wait for approval, then resolve |
| `cleanup` | "머지됐어, 브랜치 정리해줘" | The plugin checks for risk, shows it, and after approval removes the worktree and the branch |

## Stage 1: plan (needs user approval)

1. Pick the action. If unclear, ask the user and END YOUR TURN.
2. Inspect with read-only git only: `git status`, `git branch -a`, `git worktree list`, `git log --oneline -10`, `git diff`.
3. Fill `inputs`:
   - `start`: `branch` (see Branch Naming), `base` (develop if it exists, else main/master).
   - `commit`: `branch` (the worktree's branch), `message` (see Commit Message). **Ask the user what changed and why first** unless the request already says it.
   - `sync`: `branch`, `base` (`develop`, or `origin/develop` to take the remote's latest; it is fetched in execute).
   - `cleanup`: `branch`, `base` (the branch it was merged into).
4. Submit `note` = the plan and `inputs`. Show the plan (and every RISK line the plugin returns) and END YOUR TURN.
5. After the user approves, submit `user_approved=true`.

## Stage 2: execute (commit, sync)

- `commit`: `git add -A`, then `git commit -m "<subject>" -m "<body paragraph>" ...` with the approved message exactly, each part in single quotes ('...').
- `sync`: `git fetch origin` when the base is `origin/...`, then `git merge --no-edit <base>`. If it stops with conflicts, **do not edit**: finish execute and the plugin moves to resolve.
- After an approved resolution: edit only the conflicted files as approved, remove every marker, compile when possible (`./gradlew :<module>:compileJava`), `git add <files>`, `git commit --no-edit`.

`start` and `cleanup` have no execute: the plugin runs them at approval.

## Stage 2b: resolve (sync with conflicts, needs user approval)

1. The plugin gives a **conflict report template** (충돌 리포트): per file and per conflict it already holds the line range, both sides' code, and the commits and authors (hash · author · date · subject). Keep all of that exactly as given.
2. Fill only the `{{...}}` blanks, in Korean. Read the code around each conflict and both sides (`git show :2:<file>` the work branch, `:3:<file>` the merged-in branch, `git show <commit>`):
   - 충돌 원인: what each side changed and why, and why git could not combine them,
   - 해결안: the resolved code, or exactly how the two are combined; where the intent is unclear (both sides changed the same logic differently), write the question for the user instead of choosing.
3. Submit `note` = the filled report (the plugin refuses it while a blank is left or a conflicted file is missing), show the same report to the user and END YOUR TURN.
4. Approved: `user_approved=true` → back to execute. Changes asked: submit a new `note`. The user gives up: `abort=true` (the plugin runs `git merge --abort`).

## Stage 3: verify (read-only)

Check the result with read-only git and submit `result` and `note`. The plugin checks the repository itself:
- `start`: the worktree exists on the branch.
- `commit`: a new commit with exactly the approved message, nothing left uncommitted.
- `sync`: no unmerged files, no conflict markers, the merge committed, the base contained in the branch.
- `cleanup`: the worktree and the branch are gone.

When verify passes the workflow closes; no report file is written. Tell the user the result.

## Branch Naming

```
prefix/short-summary
```

Example: `feature/add-order-paging`

- **Prefix** by purpose:

  | Prefix | Purpose |
  |--------|---------|
  | `feature/` | New feature |
  | `bugfix/` | Bug fix |
  | `hotfix/` | Emergency fix for production |
  | `refactor/` | Structure change without behavior change |
  | `docs/` | Documentation |
  | `test/` | Tests |
  | `chore/` | Build, configuration, other tasks |

- **Summary**: what the work is, in a few English words, lowercase, joined by hyphens (`add-order-paging`, `fix-null-order-no`). No issue number. At most 50 characters in total.
- Build it from the user's request: the verb (add, fix, change, remove) and the object.

## Commit Message

Always ask the user what changed and why first; then turn their words into the format below, **in Korean**.

```
type(scope): 제목

본문 (무엇을, 왜)

footer (선택)
```

| Type | Meaning |
|------|---------|
| `feat` | 새 기능 |
| `fix` | 버그 수정 |
| `docs` | 문서 |
| `style` | 포맷만 변경 (동작 변화 없음) |
| `refactor` | 동작 변화 없는 구조 개선 |
| `perf` | 성능 개선 |
| `test` | 테스트 추가·수정 |
| `chore` | 빌드·설정·기타 |
| `ci` | CI 설정 |

Rules (the plugin checks the first four):
1. `type` from the table; `scope` optional, lowercase English (module or feature: `order`, `online`).
2. The subject is Korean, a short statement of the change (`주문 목록 페이징 추가`), no period at the end.
3. The first line is at most 72 characters.
4. A blank line between the subject and the body.
5. The body says **what** and **why** in Korean; the code shows how. Wrap long lines.
6. Breaking change: `feat!:` or a `BREAKING CHANGE: <설명>` footer.

Example:

```
feat(order): 주문 목록 조회에 페이징 추가

주문이 많은 계정에서 목록 화면 응답이 느려 한 번에 20건씩 조회하도록 변경한다.
```

## Reference Files

Load on demand:

| Reference | Content |
|-----------|---------|
| `references/commit-conventions.md` | Commit message examples, scopes, semantic versioning |
| `references/branching-strategies.md` | Trunk-based development, short-lived branches |
| `references/advanced-git.md` | Cherry-pick, stash, bisect, reflog, worktrees, recovery (background only; the workflow's rules above win) |
