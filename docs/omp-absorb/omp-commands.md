# oh-my-pi 명령/스킬/에이전트 전수조사 — gordian-coder 흡수 후보

- 저장소: `/Users/koscom/workspace/oh-my-pi` (HEAD 745aa29ba5). 두 저장소 모두 수정하지 않음.
- 경로 표기: `CA/` = `packages/coding-agent/src/`
- 이식성: **가능** = 프롬프트 + 커스텀 도구/훅/CLI 호출로 OpenCode·Claude Code·Cline·Pi에서 구현 가능 / **부분** = 아이디어·일부만 / **불가** = 하네스 내부(세션·TUI·provider·네이티브)에 종속 / "—" = 흡수할 가치가 없어 판단 불필요
- 한계: 판정은 소스·프롬프트 읽기 기준. 명령을 실행해 보지는 않았음(예외: §3.2 Maven 파서 정규식). 대형 런타임(annotate, autoresearch, security, ratchet 내부 TS)은 진입점·프롬프트만 읽고 내부 전체는 정독하지 않음. CLI 표의 설명은 `CA/cli/command-help.ts` 기준이며 구현까지 확인한 것은 commit, cleanse, compress 정도.

## 0. 요약: 흡수 우선순위

| 순위 | 후보 | 왜 |
|---|---|---|
| 1 | `/review` 디스패치 + reviewer 에이전트 기준 | f-review 에 바로 적용. 제외 필터, 에이전트 수 산정, cross-boundary 점검, 보고 기준 6조건 |
| 2 | `/cleanse` (진단 수집→파일 단위 병렬 수정→재검증) | gordian 에 없는 "빌드/린트 에러 일괄 수정" 워크플로 |
| 3 | commit 계열 (`omp commit`, `/commit`) | git-workflow 에 커밋 메시지 검증, 분할 커밋, 에이전트 변경분만 커밋 |
| 4 | `/omfg` (불만→룰 생성→과거 출력으로 검증) | 훅 기반 재발 방지 룰. 플러그인에서 차별화 가능 |
| 5 | `/ratchet` (eval 구축 + held-out hillclimb) | f-* 프롬프트 품질 개선에 직접 사용 가능 |
| 6 | security-reviewer / security 스캔 프롬프트 | f-review 보안 렌즈 |
| 7 | `/guided-goal` + goal 감사 프롬프트 | 검증 가능한 완료 조건, 완료 전 증거 감사 |
| 8 | `handoff-document`, plan-mode 프롬프트 | 워크플로 재개, plan 품질(plan-gate) |

## 1. 슬래시 명령 전수

### 1.1 번들 커스텀 명령 / 파일 명령 / 내장 확장 명령

| 명령 | 파일 | 실제 동작 | 이식 |
|---|---|---|---|
| `/review` | `CA/extensibility/custom-commands/bundled/review/{index,diff,prompt,target}.ts`, `CA/prompts/review-request.md`, `review-headless-request.md`, `review-custom-request.md` | 대상(브랜치/미커밋/커밋/PR·MR/커스텀) 선택 → diff 고정 스냅샷 → 노이즈 파일 제외 → 규모별 reviewer N개 병렬 디스패치 프롬프트 생성 | **가능**. 로직 대부분이 순수 TS + 프롬프트 |
| `/annotate` | `CA/extensibility/custom-commands/bundled/annotate/*`, `review/prompts/annotations.md` | diff/파일/직전 답변에 TUI 에서 라인별 주석을 달아 피드백 프롬프트로 전송. reviewer 용이면 "각 주석을 독립 검증" 지시 | 부분. UI 는 불가, 주석→검증 리뷰 템플릿만 |
| `/green` | `.../bundled/ci-green/index.ts`, `CA/prompts/ci-green-request.md` | CI 가 green 될 때까지 watch→로그 분석→최소 수정→push 반복. HEAD 에 태그가 있으면 `--atomic` 동시 push | **가능**. 프롬프트 1개. GitLab CI(`glab`)로 치환 필요 |
| `/init` | `CA/prompts/agents/init.md`, `CA/task/commands.ts:13` | 병렬 조사 에이전트 → `AGENTS.md`("Repository Guidelines") 생성 | **가능** 하지만 각 호스트에 이미 `/init` 있음 |
| `/autoresearch [goal\|off\|clear]` | `CA/autoresearch/{index.ts:130,prompt-setup.md,prompt.md,resume-message.md,command-resume.md,tools/}` | 전용 브랜치에서 `autoresearch.sh`(METRIC 출력) 하네스 구축 → 실험 루프, keep 은 커밋·discard 는 revert, SQLite 기록 | 부분. 도구 4개+상태저장 필요, 업무 적합도 낮음 |
| `/skill:<name>` | `CA/modes/skill-command.ts`, `CA/prompts/skills/{user-invocation,autoload}.md` | 발견된 SKILL.md 본문을 프롬프트로 주입 | — (호스트 기본 기능) |

### 1.2 빌트인: 작업/워크플로 계열

| 명령 | 파일 (`CA/slash-commands/`) | 실제 동작 | 이식 |
|---|---|---|---|
| `/commit [지시]` | `builtin-commit.ts`, `prompts/commit-request.md`, `commit/selective/*` | 편집 저널로 "이 에이전트+서브에이전트가 바꾼 라인"만 선별한 초안을 주고 eval `commit` API 로 커밋. `git add/commit/stash` 금지 | 부분. 저널을 PostToolUse 훅으로 만들면 가능(라인 귀속 로직 약 800줄) |
| `/cleanse [요청] [--all]` | `builtin-lifecycle.ts:758`, `CA/cleanse/*`, `modes/controllers/cleanse-command-controller.ts` | 체커 자동 탐지(또는 discovery 에이전트) → 진단 파싱 → 파일 배타 소유로 병렬 수정 → 재검증 | **가능** |
| `/omfg <불만>` | `builtin-lifecycle.ts:750`, `modes/controllers/omfg-{controller,rule}.ts`, `prompts/system/omfg-user.md` | 반복 실수에 대한 TTSR 룰(정규식/AST/질문) 1개 생성, 과거 출력에 실제 매칭되는지 검증(최대 3회) 후 저장 | 부분. 스트림 중단은 불가, PostToolUse/Stop 훅 검사로 대체 |
| `/ratchet [flow·목표]` | `builtin-modes.ts:616`, `prompts/ratchet-kickoff.md`, `prompts/tools/ratchet.md`, `CA/ratchet/*` | LLM 플로 1개의 eval 구축(승인 3단계) → 라운드당 변경 1개, held-out 에서도 이겨야 유지 | **가능**(부분 재구현). 승인 다이얼로그 외엔 파일+스크립트 |
| `/security plan\|scan\|validate\|compare\|import\|export…` | `builtin-modes.ts:288`, `helpers/security.ts`, `CA/security/*`, `prompts/security/*.md` | 불변 스캔 계획 → security-reviewer 에 파일 분담 → `security_publish` 1회, SARIF 입출력·스캔 간 finding 계보 비교 | 부분. 프롬프트·SARIF 는 이식 가능, 저장소/도구는 재구현 |
| `/plan [prompt]` | `builtin-modes.ts:331`, `prompts/system/plan-mode-*.md`, `CA/plan-mode/*` | 읽기 전용 계획 모드, "설계 결정 0개" 수준의 plan 파일 작성 후 `propose` 승인 | 부분. 모드는 호스트 기능, plan 작성 규칙은 이식 가능 |
| `/plan-review` | 동상 `:350` | 최신 plan 승인 화면 재열기 | 불가(TUI) |
| `/goal set\|show\|pause\|resume\|drop\|budget` | `builtin-modes.ts:388`, `CA/goals/*`, `prompts/goals/goal-*.md` | 목표+토큰 예산을 유지하며 yield 때마다 자동 continuation, 완료 전 증거 감사 | 부분. Stop/idle 훅으로 가능(gordian idle resume 과 유사) |
| `/guided-goal` | `builtin-modes.ts:412`, `goals/guided-interview.ts`, `prompts/goals/guided-goal-interview.md` | 질문 1개씩 ≤6회 인터뷰 → 5개 필드 확정 후 goal 생성 | **가능**(프롬프트) |
| `/loop [N\|기간] [--while\|--until '<cmd>'] [prompt]` | `builtin-modes.ts:420`, `modes/loop-condition.ts:88-131`, `loop-limit.ts` | yield 마다 같은 프롬프트 재제출, 셸 명령 exit code 로 지속 판정 | **가능**(Stop 훅). Claude Code 는 `/loop`·ralph 존재 |
| `/precise [prompt]` | `builtin-modes.ts:373`, `CA/precise/`, `prompts/system/precise-mode-continue.md` | 분류기가 "대충 끝냄"을 예측하면 예상 후속질문을 주입해 자동 계속(시도 상한) | 부분. Stop 훅+별도 LLM 판정 |
| `/vibe` | `builtin-modes.ts:358`, `prompts/system/vibe-mode-active.md`, `prompts/tools/vibe-*.md` | 메인은 읽기 전용 감독, fast/good 상주 워커 세션 지휘 | 불가(상주 세션 관리) |
| `/advisor on\|off\|status\|dump\|configure` | `builtin-collaboration.ts:159`, `prompts/advisor/*`, `CA/advisor/` | 두 번째 모델이 매 턴 검토해 노트 주입 | 부분. Stop 훅 리뷰로 근사 |
| `/tan <work>` | `builtin-lifecycle.ts:742`, `tan-command-controller.ts`, `prompts/system/tan-context-switch.md` | 대화 컨텍스트를 물려받은 백그라운드 에이전트를 별도 업무로 fork | 불가(Claude Code 는 fork 내장) |
| `/btw [question]` | `builtin-lifecycle.ts:734`, `btw-controller.ts`, `prompts/system/btw-user.md` | 본 트랜스크립트를 오염시키지 않는 도구 없는 곁질문, `<inject>` 블록으로 본 세션 조종문 작성 | 불가(세션 API) |
| `/todo …` | `builtin-session.ts:446`, `helpers/todo.ts` | todo 목록 조회/편집(마크다운 import/export) | — |
| `/schedule` | `builtin-session.ts:430` | 지정 시간/한도 리셋 후 프롬프트 전송 | 불가 |
| `/queue <msg>` | `builtin-modes.ts:447` | 턴 종료 후 보낼 메시지 예약 | 불가 |
| `/retry` | `builtin-lifecycle.ts:766` | 마지막 실패 턴 재시도 | 불가 |
| `/force <tool> [prompt]` | `builtin-control.ts:95` | 다음 턴 특정 도구 강제(tool_choice) | 불가 |
| `/memory …`(`mm list/show/refresh/history/seed/delete/reload` 포함) | `builtin-lifecycle.ts:806`, `CA/memory-backend`, `memories`, `hindsight`, `mnemopi` | 장기 메모리 조회·통합·mental model 관리 | 부분(별도 시스템, 범위 밖) |
| `/skills search\|install\|installed\|update\|learned\|forget` | `builtin-skills.ts:104`, `CA/skillshare`, `autolearn/managed-skills.ts` | 레지스트리 스킬 관리 + 자동학습 스킬 검토/삭제 | 부분. auto-learn 아이디어만 |

### 1.3 빌트인: 컨텍스트/세션 관리

| 명령 | 파일 | 동작 | 이식 |
|---|---|---|---|
| `/compact [mode]` | `builtin-lifecycle.ts:600` | 수동 압축 | 불가(호스트) |
| `/shake` | `:638` | 무거운 도구 결과를 컨텍스트에서 제거 | 불가 |
| `/handoff [--local\|초점]` | `:663`, `packages/agent/src/compaction/prompts/handoff-document.md` | 인수인계 문서로 압축, `--local` 은 모델 없이 생성 | **부분**(문서 템플릿 가능, 컨텍스트 교체 불가) |
| `/context` | `builtin-session.ts:758` | 컨텍스트 사용량 탐색 | 불가 |
| `/new` `/fresh` `/clear` `/delete` | `builtin-lifecycle.ts:563-596` | 새 세션 / provider 스트림 리셋 / 컨텍스트 비우기 / 세션 삭제 | 불가 |
| `/resume` `/pin` `/unpin` `/rename` | `:672-861` | 세션 재개(타 도구 세션 import 포함)·고정·이름 | 불가 |
| `/session …` | `builtin-session.ts:477` | 세션 정보·삭제·계정 고정 | 불가 |
| `/branch`(`rewind`) `/fork` `/tree` | `builtin-session.ts:813-845` | 대화 트리 분기 | 불가 |
| `/move`(`cd`) `/wt`(`worktree`) | `builtin-lifecycle.ts:861,892` | 세션 이동 / 변경분 포함 새 worktree 로 이동 | 불가(세션 cwd 변경) |
| `/add-dir` `/remove-dir` `/dirs` | `:935-962` | multi-root 관리 | 불가 |
| `/reload`(`refresh`) | `:619` | 룰·스킬·에이전트·MCP 재로드 | 불가 |
| `/restart` `/exit` `/quit`(`q`) `/pause` | lifecycle `:963-970`, control `:163-185` | 종료/재시작/전 에이전트 정지 | 불가 |
| `/export` `/dump` `/share` `/copy` `/open` `/trace` | `builtin-collaboration.ts` | 세션 HTML/클립보드/암호화 링크/링크 열기/트레이스 | 불가(트랜스크립트 접근 필요) |
| `/collab` `/join` `/leave` | `builtin-collaboration.ts:325-458` | relay 실시간 공유 | 불가 |
| `/local` `/git` `/hub`(`subagents`) `/agents` | `builtin-session.ts:781-812` | local:// 파일 편집 / git TUI / 서브에이전트 대시보드 / 에이전트별 모델 | 불가(TUI) |

### 1.4 빌트인: 설정/관측/기타

| 명령 | 동작 | 이식 |
|---|---|---|
| `/model`(`models`) `/switch` `/modelpreset` `/effort` `/sampling` `/slow` `/extended-context` `/prewalk` (`builtin-modes.ts:460-850`) | 모델·추론강도·샘플링·service tier. `prewalk` 는 첫 edit 시점에 저가 모델로 1회 전환 | 불가 |
| `/skillful` `/computer` `/browser` | 스킬 목록 노출 / computer use / 브라우저 headless 토글 | 불가 |
| `/settings` `/setup`(`providers`) `/login` `/logout` `/forget-approvals` | 설정·인증·승인 기록 삭제 | 불가 |
| `/mcp …` `/ssh …` `/secrets …` `/marketplace` `/plugins` `/extensions`(`status`) | MCP·SSH 호스트·비밀값·플러그인 관리 | 불가(호스트 영역) |
| `/usage` `/stats` `/wrapped` `/perf` `/jobs` `/tools` `/hotkeys` `/changelog` `/debug` | 사용량·대시보드·CPU 샘플·백그라운드 작업·도움말 | 불가 |
| `/record` `/live` | 화면 녹화 / 실시간 음성 | 불가 |

## 2. 키워드, 에이전트, 스킬, 내부 프롬프트 명령, CLI

### 2.1 Magic keywords (`CA/modes/magic-keywords.ts:88-137`)

단독 산문 단어일 때만 숨김 notice 를 주입. 코드블록·인라인 코드·XML·경로·`foo()` 는 제외(`CA/session/magic-keywords.ts:5-42`). 모두 `UserPromptSubmit`/`chat.message` 류 훅으로 **가능**.

| 키워드 | 템플릿 (`CA/prompts/system/`) | 동작 | 이식 |
|---|---|---|---|
| `ultrathink` | `ultrathink-notice.md` | thinking 최대 + "신중히 다단계 추론" 한 줄 | 부분(thinking 조절 불가) |
| `chillax` | `chillax-notice.md` | thinking 최저 + "짧게, 직행" | 부분 |
| `orchestrate` | `orchestrate-notice.md` (requires `task`) | 오케스트레이터 계약: 전체 표면 열거, 최대 병렬, 단계별 검증, 서브에이전트는 gate 금지 | **가능** |
| `workflowz` | `workflow-notice.md` (requires `task`,`eval`) | eval 커널에서 `workpool()/agent()` 결정적 워크플로 | 부분(커널 없음; 패턴만) |
| `jevify` | `jevify-notice.md` (requires `eval`) | 대량 항목: 루브릭 먼저 고정 → 소형 judge 분류 → 불확실분만 직접 확인 | 부분. **f-log 대량 로그 분류에 유용** |

### 2.2 번들 에이전트 (`CA/task/agents.ts:44-70`)

| 이름 | 파일 | 동작 | 이식 |
|---|---|---|---|
| `scout` | `prompts/agents/scout.md` | 읽기 전용 고속 탐색(@smol), 구조화 출력(summary/files/architecture/report) | **가능** |
| `reviewer` | `prompts/agents/reviewer.md` | patch 리뷰(@slow), P0-P3 findings + verdict 스키마 | **가능** |
| `security-reviewer` | `prompts/agents/security-reviewer.md` | source→sink 추적, CWE/evidence 스키마, coverage·deferred 보고 | **가능** |
| `task` | `prompts/agents/task.md` | 범용 워커(@task, spawns *) | — (호스트에 존재) |
| `sonic` | `task.md` + frontmatter(`agents.ts:64`) | 기계적 작업 전용 저가(@smol) | — |

### 2.3 스킬 / 저장소 전용 명령

**제품에 번들된 SKILL.md 는 없음.** (test fixtures 제외, 저장소 `.omp/` 의 3개뿐. `.claude`, `.agents` 디렉터리 없음.) 별도로 번들 TTSR 룰 26개(`CA/discovery/builtin-rules/{go,rs,ts}-*.md`)가 있으며 이번 범위 밖 — 형식만 §3.4 참조.

| 이름 | 파일 | 동작 | 이식 |
|---|---|---|---|
| skill `semantic-compression` | `.omp/skills/semantic-compression/SKILL.md` | 프롬프트 압축(밀도 게이트, 손실 선언, 검증) | **가능** — f-* 프롬프트 다이어트 |
| skill `system-prompts` | `.omp/skills/system-prompts/{SKILL,small-models}.md` | RFC 2119 + 태그 + 배치 규칙 하우스 스타일 | **가능**(개발용 가이드) |
| skill `tool-prompt-optimization` | `.omp/skills/tool-prompt-optimization/` | 스키마만으로 추론 가능한 설명문 probe 후 삭제 후보 선정 | 부분(pi-ai 의존 스크립트) |
| cmd `cleanup` | `.omp/commands/cleanup.md` | 1회 1타깃 동작보존 정리 루프, 없으면 `CLEAN:` | **가능** |
| cmd `fix-issues` | `.omp/commands/fix-issues.md` | 이슈별 병렬: 재현 먼저→worktree→수정→커밋, push 금지 | **가능**(GitLab 치환) |
| cmd `review-prs` | `.omp/commands/review-prs.md` | PR 별 병렬: slop/superseded/worthy 판정→rebase→blocker 만 수정 | **가능** |
| cmd `triage` | `.omp/commands/triage.md` | 신규 이슈 라벨링(taxonomy 고정) | 부분(프로젝트 전용 라벨) |
| cmd `release` | `.omp/commands/release.md` | `scripts/release.ts` 실행 + CI 감시 | 불가(저장소 전용) |
| tool `tui` | `.omp/tools/tui.ts` | TUI 앱 PTY 구동/디버깅 | 불가/불필요 |

### 2.4 내부 프롬프트 기반 명령(서브커맨드가 쓰는 프롬프트)

| 이름 | 파일 | 동작 | 이식 |
|---|---|---|---|
| commit agentic | `CA/commit/agentic/{prompts,tools}` | git 조회 도구만 가진 에이전트가 `propose_commit`/`split_commit` | **가능** |
| commit conventional(map-reduce) | `CA/commit/conventional/prompts/{analysis,fast,map,reduce,summary,summary-rewrite}.md` | 큰 diff 는 파일별 관찰 → 통합 | **가능** |
| changelog | `CA/commit/prompts/changelog-*.md`, `commit/changelog/` | 가장 가까운 CHANGELOG.md 에 Keep a Changelog 항목 | **가능** |
| cleanse | `CA/cleanse/prompts/{assignment,discovery,follow-up}.md` | §3.2 | **가능** |
| compress | `CA/compress/prompts/{system,request,review}.md` | `rewrite`/`approve` 2개 도구만, 원문은 nonce 블록의 inert data | 가능(개발용) |
| agent 생성 | `prompts/system/agent-creation-{architect,user}.md` | 설명→에이전트 JSON | 가능(가치 낮음) |
| recap / autolearn / memories | `prompts/system/{recap-user,autolearn-guidance}.md`, `prompts/memories/*` | 복귀 요약 / 절차를 managed skill 로 축적 | 부분 |

### 2.5 `omp` CLI 서브커맨드 (`CA/cli-commands.ts`, 구현 `CA/commands/*.ts`)

gordian-coder 는 자체 CLI 가 아니므로 대부분 대상 외.

| 명령 | 설명 | 이식 |
|---|---|---|
| `commit` (`--push --dry-run --no-changelog --legacy -c -m`) | 에이전트 커밋 메시지+분할+changelog | **가능**(도구로) |
| `cleanse [request] -n -m -t -a` | 진단 수집·병렬 수정 | **가능** |
| `compress <file>` | 프롬프트 압축 + 손실 목록 | 가능(개발용) |
| `ttsr` | TTSR 룰 조회/테스트 | 부분(룰 채택 시 테스터 필요) |
| `find` | 행동 설명→파일·라인 의미 검색 | 부분(judge 모델 필요) |
| `toks` | 여러 토크나이저 토큰 수 | 부분(개발용) |
| `render-system` | 새 세션이 보낼 시스템 프롬프트 출력 | 불가 — "주입 내용 덤프" 디버그 아이디어는 유용 |
| `launch`(기본), `acp`, `join`, `shell`, `bash`/`zsh`/`sh` | 세션 실행/ACP 서버/협업/셸 | 불가 |
| `auth`, `auth-broker`, `auth-gateway`, `login`, `token`, `dry-balance`, `usage`, `secrets` | 인증·계정·비밀 | 불가 |
| `agents`, `models`, `config`, `setup`, `plugin`(`plugins`), `install`, `skill`(`skills`), `tiny-models` | 구성·설치 관리 | 불가 |
| `bench`, `if-bench`, `wm-bench`, `size-bench` | 모델 벤치마크 | 불가/무관 |
| `git`, `gallery`, `spot`(`spotlight`), `render`, `play`, `clip`, `say`, `predict`, `stream`, `share`, `wrapped`, `stats` | TUI·시각화·음성·공유 | 불가 |
| `read`, `grep`, `search`(`q`,`web-search`) | 내장 도구 테스트 | 불가/불필요 |
| `session`, `mv`, `gc`, `ps`, `ssh`, `worktree`(`wt`), `debug`, `grievances`, `images`, `browser-relay`, `collab`, `anonymize` | 운영·유지보수 | 불가. `anonymize`(공유용 세션 마스킹)는 로그 마스킹 참고감 |
| `update`, `completions`, `__complete` | 업데이트·셸 완성 | 불가 |

## 3. 이식 가치 높은 항목 상세

### 3.1 `/review` + `reviewer`

**흐름**
1. 인자 해석 `bundled/review/index.ts:180` `resolveReviewRequest` — `[dir] [#N|!N|URL] [지시]`. GitLab MR(`glab`) 지원. 첫 인자만 번호로 해석해 지시문 속 PR 언급을 오인하지 않음.
2. 대상 diff 를 한 번 **고정(snapshot)** — `target.ts`. 주석 UI 와 reviewer 프롬프트가 같은 스냅샷을 읽음.
3. 제외 필터 `diff.ts:20` `EXCLUDED_PATTERNS`(lock, minified, generated, snapshot, build output, vendor, 바이너리). **제외 사실과 이유를 프롬프트에 표로 남김**.
4. 에이전트 수 `diff.ts:151`: `<100줄 또는 ≤2파일→1; <500→min(2,f); <2000→min(4,ceil(f/3)); <5000→min(8,ceil(f/2)); 그 외 min(16,f)`.
5. 큰 diff `prompt.ts:8-9,104-121`: 50,000자 초과 또는 20파일 초과면 diff 미포함, 파일당 `max(5, floor(100/files))`줄 프리뷰만 주고 reviewer 가 직접 `git diff -- <path>`.
6. 디스패치 `prompts/review-request.md:43-60`: 지역성 기준 그룹핑(같은 모듈, 테스트+구현), "담당 파일만", diff 가 인라인이면 "git diff 재실행 금지", PR 리뷰면 "로컬 워크스페이스 파일 읽기 금지"(체크아웃 불일치 방지).

**프롬프트 기법 (`prompts/agents/reviewer.md`)**
- 보고 기준 6조건 AND (`:68-76`): 증명 가능한 영향 / 실행 가능한 수정 / 비의도 / **이번 patch 가 도입** / 가정 없음 / 코드베이스 수준에 비례한 엄격함.
- `<cross-boundary>` (`:78-85`): patch 가 새로 만든 타입·enum 값·이벤트가 경계를 넘으면 **소비 측 dispatch 지점(switch/router/handler registry)을 diff 밖이라도 반드시 읽고** 조용한 누락을 보고. Java 의 enum/MQ 메시지 타입/전략 맵 누락에 그대로 적용됨.
- P0-P3 표(`:87-`), finding 당 confidence, `line_start..line_end ≤10줄 & diff 와 겹침`, 전체 verdict `overall_correctness`.
- finding 을 증분 yield 로 제출(중간에 끊겨도 보존). gordian 의 submit 도구 방식과 대응.
- bash 는 읽기 전용 명령 화이트리스트.
- 주석 리뷰(`review/prompts/annotations.md`): "운영자 메모를 독립 검증 없이 반복 금지".

**gordian 적용**: f-review 에 없으면 (a) cross-boundary 절, (b) 제외 파일 목록 가시화, (c) 6조건, (d) 라인 수 기반 팬아웃. (f-review 현재 구현과의 상세 대조는 이번 조사 범위 밖.)

### 3.2 `/cleanse`

**흐름**
1. 체커 탐지 `cleanse/checkers.ts:106~` — Rust/Go/Python/JS/Ruby/PHP/… + JVM(`:1113`): Gradle `check -x test`, Maven `-q -DskipTests -DskipITs verify`, 래퍼 우선, `-t` 면 test 추가. 자연어 요청이면 discovery 에이전트가 argv+parser id 를 JSON 으로 반환(`prompts/discovery.md`: "각 명령 1회 실행해 확인", "shell 래핑 금지").
2. 파싱 `parsers.ts` 30종 + generic(MSVC/gcc 형식).
3. 가중치 `balance.ts:10`: severity(error 5, warning 3, info 1) + 라인/코드/제안 없으면 가산. 파일 단위 그룹.
4. 루프 `loop.ts:71~`: 체커 출력이 **스트리밍으로 들어오는 대로** 워커 배정. 한 파일은 한 워커만 소유. 실행 중 워커의 파일에 새 진단이 오면 `followUp` 메시지, 실패 시 재큐. 진단은 `seen` 키로 1회만. 끝에 전체 재검증이 `clean` 판정.
5. 워커 프롬프트 `prompts/assignment.md`: write scope + peer 소유 목록, "진단 억제 금지·체커 설정 수정 금지·프로젝트 전체 체크 금지·재위임 금지".

**주의(이식 시 함정, 확인함)**: `discoverJvm` 은 parser `generic` 을 쓰는데 `parseGeneric`(`parsers.ts:979-1012`) 정규식은 Maven 컴파일 에러 `[ERROR] /a/Foo.java:[12,5] cannot find symbol` 를 매칭하지 못함(node 로 정규식 확인: false). javac 형식 `Foo.java:12: error:` 은 매칭. Java 로 가져오려면 Maven 전용 파서를 직접 작성해야 함.

**gordian 형태**: `f-build-fix` — 코어가 `mvn/gradle` 실행+파싱+파일별 분배를 결정적으로 하고, LLM 은 수정만. 스트리밍 follow-up 은 생략해도 핵심 가치 유지.

### 3.3 commit 계열

- `omp commit` 에이전트 `commit/agentic/prompts/system.md`: `git_overview` 먼저, `git_file_diff` 최대 2회(컨텍스트 절약), 큰 diff 는 `analyze_files`(sonic 병렬), 종료는 `propose_commit`|`split_commit` 중 하나.
- **도구 측 검증** `commit/agentic/validation.ts:7-34,66~`: 72자, 과거형 동사 강제(error), filler/meta 표현(warning), detail ≤6 이며 초과 시 security>breaking>perf>fix 점수로 절삭.
- 분할 커밋: 파일 중복 없음·staged 전부 커버, `topo-sort.ts` 로 의존 순서+순환 검출, `lock-files.ts:58` lock 파일을 manifest 커밋에 자동 배정, `trivial.ts` 는 LLM 없이 처리.
- 큰 diff `conventional/map-reduce.ts:10-32`(파일 50k 토큰 초과 시 map→reduce), `diff.ts:160,245,255`(긴 blob 라인 접기, 스마트 절삭).
- scope 규칙(`conventional/prompts/analysis.md`): 한 컴포넌트가 변경 60% 이상일 때만, `src/lib/app/misc` 금지, 불확실하면 생략.
- `/commit`(`prompts/commit-request.md` + `commit/selective/journal.ts`,`attribution.ts`,`draft.ts`): 편집 도구 호출을 `changes.jsonl` 에 저널링 → 라인 단위 귀속 → 에이전트 것만 선택, 애매한 건 `?` 로 사람/모델이 `take/drop`. "다른 에이전트·사용자가 동시에 같은 worktree 를 편집한다"를 전제. 플러그인에서는 PostToolUse 저널 + **파일 단위** 귀속이 1차 버전으로 충분.
- gordian 적용: git-workflow 에 커밋 메시지 생성/검증 단계(사내 커밋 규약을 Zod 검증으로).

### 3.4 `/omfg` (룰 자동 생성)

- `prompts/system/omfg-user.md`: 트리거 3종(`condition` 정규식 / `astCondition` ast-grep / `question` 분류기). "exact·free 한 것 우선, question 은 마지막", scope 는 `tool:edit(*.ts)` 처럼 최소화, **"이 대화에서 실제로 문제였던 출력에 매칭되어야 함"**, 출력은 JSON 1개.
- `omfg-controller.ts:37,156-190`: 최대 3회. 파싱 실패/과거 출력 미매칭 시 이유와 직전 후보를 `feedback` 으로 재주입. `omfg-rule.ts:290` `validateParsedRuleAgainstAssistantHistory`.
- 저장 위치 선택(프로젝트 `.omp/rules` / 전역), "Amend with feedback".
- 룰 파일 형식 예 `discovery/builtin-rules/ts-bare-catch.md`: frontmatter(`description, condition, scope, interruptMode`) + Bad/Good 본문.
- gordian 적용: `/f-rule-add` — 생성·검증은 코어, 적용은 PostToolUse 훅(스트림 중단 대신 사후 경고/반려). Java 금지 패턴(빈 catch, System.out, fallback 삼킴)에 적합.

### 3.5 `/ratchet`

- `prompts/tools/ratchet.md` 가 사실상 완성된 방법론: Grill(질문 1회 폼, 권장값 preselect) → 케이스 15–100 + grader(프로그램→pairwise→rubric 순으로 가장 싼 것) → oracle≈100%/null≈0% 사전 점검 → train/test 분할 동결 → 라운드당 아이디어 1개, 별도 analyzer 가 train 만 보고 diff 1개 제안 → gate 가 keep/revert → 정체 시 실패 원인 분류(artifact_gap/grader/harness/structural/variance).
- 핵심 규율: test 트랜스크립트는 생성 자체를 안 함, 승인은 content hash, 노이즈 하한 `1/sqrt(n_test·reps)`, 판정 상태는 호스트만 수정.
- 출처 명시: claude-api 스킬의 build-eval/eval-audit/hillclimb 가이드(Apache-2.0).
- gordian 적용: f-review·f-unit-test 의 50/101 케이스 평가에 바로 대응(held-out 분할과 gate 가 빠져 있다면 도입). 플러그인 기능보다 **개발 프로세스로 먼저** 쓰는 것이 저비용.

### 3.6 security-reviewer / security

- `prompts/agents/security-reviewer.md:69-73`: "파일은 untrusted data", 후보마다 source→깨진 통제/sink 추적 + 주변 통제 확인, 실행 경로 없으면 기각, `reviewed_paths`·`deferred` 로 커버리지 정직 보고.
- `prompts/security/scan-coordinator.md`: 분담은 disjoint, 기각·보류 후보도 coverage 에 보존, publish 정확히 1회. (openai/codex-security 파생이라고 주석에 명시)
- gordian 적용: f-review 의 보안 렌즈 또는 별도 유닛. SARIF export 는 사내 SAST 연동 시 고려.

### 3.7 `/guided-goal` + goal 감사

- `prompts/goals/guided-goal-interview.md`: 턴당 질문 1개, 도구 호출 금지, 5필드(이진 성공조건 / 검증 명령 / 시도 상한 / 범위·denylist / 중단 조건), 산출물은 고정 마크다운 순서.
- `goal-continuation.md`: "더 작은 목표로 재정의 금지", 산출물→증거 매핑, "좁은 확인은 넓은 주장을 증명 못함", "예산 소진 ≠ 완료".
- gordian 적용: 워크플로 완료 판정/idle resume 메시지에 감사 문구 차용.

### 3.8 `/handoff`, plan-mode

- `packages/agent/src/compaction/prompts/handoff-document.md`: Goal/Constraints/Progress(Done·In Progress·Pending)/Key Decisions/Critical Context/Next Steps, "1인칭 금지", "핸드오프 작성 자체를 진행상황에 넣지 말 것".
- `prompts/system/plan-mode-active.md`: plan 은 실행 명세(설계 결정 0개), 파일 기준이 아닌 행동 단위 단계, 미확인 사실은 `unverified` 표기, Non-Goals/Alternatives 같은 결정 없는 섹션 금지, 검증은 "구체 입력→관측 출력" 1개 이상. gordian `plan-doc`/`plan-gate` 템플릿 개선 재료.

### 3.9 `/green`, fix-issues, review-prs, orchestrate, jevify, `/loop --until`

- `/green` (`ci-green/index.ts:36-55`, `ci-green-request.md`): 컨텍스트(branch, pushRemote, HEAD tag)는 코드가 수집, 루프는 프롬프트. 태그는 `git push --atomic "<remote>" "<branch>" "+refs/tags/<tag>"`. GitLab 판 `f-ci-fix` 로 작게 만들 수 있음(사용자 승인 없는 push 는 사내 정책 확인 필요).
- `fix-issues.md`: "main 에서 재현 테스트 실패 확인 후에만 worktree 생성", 미재현이면 코드 변경 없이 보고.
- `orchestrate-notice.md`: "모든 task 는 자기완결, ≤3–5 대상 파일, 서브에이전트는 lint/검증 금지, 오케스트레이터가 마지막에 1회". f-pb-* 팬아웃 프롬프트에 차용.
- `jevify-notice.md`: 루브릭을 데이터 보기 전에 고정, 저확신(<0.7)만 직접 확인, 제외·절삭·에러 건수 보고. f-log 대량 로그에 적용 가능(소형 모델 judge 호출 수단 필요).
- `/loop --until '<cmd>'`: 완료 판정을 모델이 아닌 exit code 로. 워크플로 게이트에 동일 원칙 적용 가능.

## 4. 흡수하지 않는 것

세션 트리/압축/모델 전환/TUI/협업/음성/인증/벤치/플러그인 관리, `/vibe`·`/btw`·`/tan`·`/pause` 등 상주 세션 기능, `scout/task/sonic`(호스트에 대응물 있음), `/init`, `/autoresearch`(업무 적합도 낮고 상태 관리 큼).
