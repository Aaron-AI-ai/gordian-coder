import { describe, expect, test } from "bun:test";
import { checkCommand } from "../bash-policy";

type P = Parameters<typeof checkCommand>;
const ok = (command: string, policy: P[1], opts?: P[2]) => expect(checkCommand(command, policy, opts)).toBeNull();
const no = (command: string, policy: P[1], why: RegExp, opts?: P[2]) => expect(checkCommand(command, policy, opts)).toMatch(why);

describe("read-only policy", () => {
  test("allows inspection commands and read-only filters", () => {
    for (const c of [
      "git status",
      "git status --porcelain",
      "git --no-pager log --oneline -5 | head -3",
      "git diff HEAD~1 -- a.java",
      "git branch",
      "git branch -a -v",
      "git branch --show-current",
      "git branch --merged develop",
      "git worktree list",
      "git remote -v",
      "git show :2:src/A.java",
      "git rev-parse --verify develop",
      "git stash list",
      "git config --get user.name",
    ])
      ok(c, "read");
  });

  test("refuses writes, other programs, cd, -C, redirects and substitutions", () => {
    no("git commit -m x", "read", /commit/);
    no("git branch feature/x", "read", /branch/);
    no("git branch -D feature/x", "read", /branch/);
    no("git worktree add .worktree/x", "read", /worktree/);
    no("git stash", "read", /stash/);
    no("git config user.name x", "read", /config/);
    no("rm -rf src", "read", /rm/);
    no("cd src && git status", "read", /workdir/);
    no("git -C ../other status", "read", /-C/);
    no("git status > out.txt", "read", /redirect/);
    no("git log $(echo x)", "read", /substitution/);
    no("git status\ngit push", "read", /push/);
  });

  test("refuses the bypasses: background &, variables, output-writing and command-running options", () => {
    no("git status & rm -rf src", "read", /&/);
    no("git status&rm -rf src", "read", /&/);
    no("git log $HOME", "read", /expansion/);
    no('git log "${IFS}"', "read", /expansion/);
    no("git diff --output=x.txt", "read", /--output/);
    no("git log --output x.txt", "read", /--output/);
    no("git diff --ext-diff", "read", /--ext-diff/);
    no("git fetch --upload-pack=evil origin", "sync", /--upload-pack/, { base: "origin" });
    no("git status | sort -o x.txt", "read", /sort/);
    no("git status | uniq a b", "read", /uniq/);
    no("git status \\; rm x", "read", /backslash/);
    ok("git log --oneline | grep feat | head -3", "read");
    ok("git commit -m 'feat: 가격 $ 표기 수정'", "commit");
  });
});

describe("shell parsing matches the shell", () => {
  test("a comment cannot hide the next line", () => {
    no('git status #"\nrm -rf src\n"', "read", /#/);
    no("git status # comment", "read", /#/);
    ok("git log --grep=fix#1", "read");
  });
  test("quotes do not hide options: checks run on the unquoted word", () => {
    no('git diff "--output=x.txt"', "read", /--output/);
    no('git diff --out"put"=x.txt', "read", /--output/);
    no("git fetch '--upload-pack=evil' origin", "sync", /upload-pack/, { base: "develop" });
    no('git merge "-Xtheirs" develop', "sync", /-Xtheirs/, { base: "develop" });
    no('"rm" -rf src', "read", /rm/);
    ok('git merge --no-edit "develop"', "sync", { base: "develop" });
  });
  test("no backslash inside double quotes, no ( ) { } outside quotes", () => {
    no('git commit -m "feat: a\\nb"', "commit", /backslash/);
    no("git() { rm -rf src; }; git status", "read", /\(/);
    no("git status && (rm -rf src)", "read", /\(/);
    no("{ rm -rf src; }", "read", /\{/);
    ok("git commit -m 'feat(order): 주문 {목록} (페이징) 추가'", "commit");
  });
  test("only --no-pager before the subcommand; unterminated quotes are refused", () => {
    ok("git --no-pager log -3", "read");
    no("git --exec-path=/tmp status", "read", /--exec-path/);
    no("git --namespace=x log", "read", /--namespace/);
    no("git log 'oops", "read", /quote/);
    no('git status "$(rm x)"', "read", /expansion/);
  });
});

describe("commit policy", () => {
  test("allows add and commit, quoted Korean text with operators inside", () => {
    ok('git add -A && git commit -m "feat(order): 주문 조회 && 페이징 추가" -m "본문; 설명"', "commit");
    ok("git commit --amend -m 'fix: 메시지 수정'", "commit");
  });
  test("refuses push, merge, reset and build tools", () => {
    no("git push origin feature/x", "commit", /push/);
    no("git merge develop", "commit", /merge/);
    no("git reset --hard", "commit", /reset/);
    no("./gradlew build", "commit", /gradlew/);
  });
});

describe("sync policy", () => {
  const base = { base: "origin/develop" };
  const resolved = { base: "origin/develop", files: ["src/A.java"] };
  test("before resolution: plain fetch and a plain merge of the base only", () => {
    ok("git fetch origin && git merge --no-edit origin/develop", "sync", base);
    ok("git fetch", "sync", base);
    no("git fetch origin +refs/heads/*:refs/heads/*", "sync", /fetch/, base);
    no("git fetch --prune origin", "sync", /fetch/, base);
    no("git merge --no-edit feature/other", "sync", /origin\/develop/, base);
    no("git merge -X theirs origin/develop", "sync", /-X/, base);
    no("git merge -s ours origin/develop", "sync", /-s/, base);
    no("git merge --sq origin/develop", "sync", /--sq/, base);
    no("git merge --abort", "sync", /--abort/, base);
    no("git add -A && git commit --no-edit", "sync", /add/, base);
    no("./gradlew compileJava", "sync", /gradlew/, base);
  });
  test("after an approved resolution: add/rm the conflicted files, commit, compile", () => {
    ok("git add src/A.java && git commit --no-edit", "resolved", resolved);
    ok("git rm src/A.java", "resolved", resolved);
    no("git add -A", "resolved", /-A/, resolved);
    no("git add src/B.java", "resolved", /src\/B\.java/, resolved);
    ok("./gradlew :m-online:compileJava", "resolved", resolved);
    ok("./gradlew -q --offline :m-online:compileJava :m-online:compileTestJava", "resolved", resolved);
    ok("mvn -q compile", "resolved", resolved);
    no("./gradlew -I evil.gradle compileJava", "resolved", /-I/);
    no("./gradlew spotlessApply", "resolved", /spotlessApply/);
    no("mvn exec:exec", "resolved", /exec:exec/);
  });
  test("refuses rebase, checkout and push", () => {
    no("git rebase develop", "resolved", /rebase/);
    no("git checkout --theirs a.java", "resolved", /checkout/);
    no("git push", "resolved", /push/);
  });
});
