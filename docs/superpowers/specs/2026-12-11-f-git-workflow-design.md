# /f-git-workflow 설계

2026-12-11. 기존 `git-workflow` 스킬(가이드 문서)을 `f-git-workflow`로 옮기고, 다른 f-* 명령과 같은 stage 워크플로로 감쌌다.

## 사용자 결정

- 조직이 git에 익숙하지 않다. 사용자는 하고 싶은 일만 말하고, 브랜치·워크트리·명령은 플러그인과 모델이 처리한다.
- **새 브랜치는 항상 워크트리**: 프로젝트 안 `.worktree/<branch>`. 플러그인이 만들고 지운다(`.git/info/exclude`에 등록).
- 브랜치 이름: `prefix/영문-요약`(소문자·하이픈), 이슈 번호 없음.
- 커밋 메시지: 사용자에게 먼저 변경 내용과 이유를 받고, `type(scope): 한글 제목` + 빈 줄 + 한글 본문으로 일괄 작성.
- 충돌 해결: AI가 항상 파일별 제안을 먼저 하고, 사용자 승인 후에만 수정.
- cleanup: 커밋하지 않은 변경, 머지도 push도 되지 않은 커밋이 있으면 거부. 그 밖의 위험(머지 안 된 채 원격에만 있음 등)은 사용자에게 보여 주고 승인을 받는다.
- push·MR·develop/main 로컬 머지(finish)는 이번 범위에서 제외. 리포트 단계 없음.

## 흐름

```
plan ─start/cleanup (승인 시 플러그인이 실행)──────────→ verify
plan → execute ─commit / 충돌 없는 merge─────────────→ verify ─fail→ execute (최대 3회)
          ↑  └─충돌→ resolve (제안 → 사용자 승인, 또는 abort)
          └────────────────┘
```

| action | plan 검사 | 실행 주체 | verify 검사(플러그인) |
|---|---|---|---|
| start | 이름 형식, 브랜치·경로 없음, base 존재 | 플러그인 `worktree add -b` | 워크트리가 그 브랜치 |
| commit | `.worktree/` 워크트리, 메시지 형식, 변경 있음, merge 중 아님 | 모델 `add`/`commit` | 새 커밋, 승인 메시지와 일치, 남은 변경 없음 |
| sync | 워크트리, 변경 없음, base 존재 | 모델 `fetch`/`merge`, 충돌 시 resolve | unmerged 없음, 마커 없음, merge 커밋됨, base 포함 |
| cleanup | 변경 없음, 미push·미머지 커밋 없음, 위험 목록 | 플러그인 `worktree remove` + `branch -D` | 워크트리·브랜치 삭제됨 |

## 플러그인 강제

- bash는 허용 목록(`bash-policy.ts`): plan/resolve/verify는 읽기 전용 git, execute는 commit(add, commit) 또는 sync(fetch, merge, add, commit, gradlew/mvnw). `cd`, `git -C`, 리다이렉트, 명령 치환, push/rebase/reset/checkout/switch/stash/branch 생성·삭제는 거부.
- execute의 bash는 `workdir`가 승인된 워크트리여야 한다.
- 파일 쓰기는 승인된 충돌 해결 후 충돌 파일에만 허용. `task`(서브에이전트) 차단.
- 반복 방지: 승인 대기 중 도구 호출 거부와 3회 후 턴 중단(plan-gate), 같은 거부 3연속 시 턴 중단과 idle 자동 재개(workflow-module).
- pb-online/pb-daemon 세션은 /f-git-workflow 시작 시 종료된다(그 게이트가 git을 막지 않도록).

## 알려진 한계

- GitLab에서 squash merge한 뒤 원격 브랜치까지 지운 브랜치는 "미push·미머지 커밋"으로 보여 cleanup이 거부된다. 이 경우 사용자가 직접 지운다.
- 다른 생성 워크플로(/f-pb-fixed-online-code 등)는 프로젝트 루트에 파일을 쓴다. 워크트리에서 생성하려면 OpenCode를 그 워크트리 폴더에서 열어야 한다.
