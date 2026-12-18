# gordian-coder 0.2.9 기능 인벤토리 (omp-absorb 워크트리)

정적 분석 결과이며 빌드와 테스트는 실행하지 않았습니다. `dist/`가 없어 번들 동작은 확인하지 못했습니다.

경로 기준: `S/` = `/Users/koscom/workspace/gordian-coder/.claude/worktrees/omp-absorb/src/`, `R/` = 그 상위 저장소 루트.

## 1. 슬래시 커맨드와 워크플로 (11개, 모두 OpenCode 전용)

등록 지점은 `S/adapters/opencode/modules.ts`의 factory 배열입니다. 커맨드와 에이전트는 `config` 훅으로 주입하며, 같은 이름의 md 정의가 있으면 그쪽이 우선합니다.

| 커맨드 | 흐름과 기능 | 파일 | 코드상 한계 |
|---|---|---|---|
| `/f-review` | 오케스트레이터가 plan → 파일별 `f-reviewer` 병렬 → (fix/judge) → finalize. `--sequential` 모드 있음 | `S/adapters/opencode/review/{index,prompts}.ts`, `S/core/review/` | run당 대상 100개, 미완료 run 10개, 상태는 인메모리 50세션. 시간·토큰 한도 없음 |
| `/f-log` | 스택트레이스 1건 근본원인 분석: plan → `f-log-analyst` → `f-log-judge`(선택) → finalize | `S/adapters/opencode/log/`, `S/core/log/` | Java/fico 트레이스 전용. 호출자 탐색은 `.method(` grep 근사. 가설 1개 방식 |
| `/f-pb-fixed-online-code` | plan(승인) → execute → verify → report → cleanup. Controller/Service/VO 생성, java-parser 구조 검사 | `S/core/pb-online/{workflow,skeleton-check}.ts` | fico-mcp 스펙 필수. bash 변경은 사후 감지만 함(mtime+size 스냅샷) |
| `/f-pb-daemon-code` | 같은 단계(cleanup 없음). Daemon Service/VO 생성 | `S/core/pb-daemon/` | 신규 파일만 생성, application.yml은 수정하지 않음. 도구명이 `f_pb_fixed_daemon_code_*`로 커맨드명과 다름 |
| `/f-pb-batch-code` | Spring Batch Job/Step/DTO/Partitioner 생성, 케이스 선택과 구조 검사 | `S/core/pb-batch/{workflow,cases,batch-check,mapper-index}.ts` | 업무 로직은 TODO로 남김. plan 제출마다 프로젝트 재스캔 |
| `/f-db-access-mapper-gen` | Mapper 인터페이스/XML, Parameter/Result DTO 생성. 기존 내용 보존 확인 | `S/core/mapper-gen/` | XML은 정규식 검사. oracle/postgresql만 지원 |
| `/f-sql-query-gen` | plan → generate → verify → report. 스키마 조회 확인, 파일 쓰기는 플러그인이 리포트만 함 | `S/core/sql-gen/` | 정규식 검사라 컬럼·타입은 모델 판단. `TRIM`/`SUBSTRING` 안의 FROM은 오판 가능 |
| `/f-unit-test-code` | plan(승인, `plan.md` 직접 편집 가능) → execute → verify(JaCoCo) → report. files/program/git 모드, Mapper는 실DB 테스트 | `S/core/f-unit-test/` | 테스트 검사와 XML 파싱이 정규식 기반. Windows ps1 실행 미검증. 커버리지 3라운드, 수정 5회 |
| `/f-unittest-analysis` | 기존 테스트만 실행(플러그인이 Gradle 직접 실행), 승인 없음, 코드 수정 금지 | `S/core/f-unittest-analysis/{workflow,runner,report}.ts` | 환경 실패 재시도 3회. JaCoCo는 best-effort |
| `/f-pb-utils-guide` | 1단계 Q&A. fico-mcp Util 카탈로그에서 실제 조회한 함수만 인용 허용 | `S/core/utils-guide/workflow.ts` | 리포트를 저장하지 않음. fico-mcp 필수 |
| `/f-git-workflow` | start/commit/sync/cleanup. `.worktree/<branch>` 관리, 충돌 리포트와 승인 후 해결 | `S/core/git-workflow/{workflow,bash-policy,conflict-report}.ts` | 리포트 없음. 충돌 커밋 추적은 내용 일치 방식이라 중복 라인에서 틀릴 수 있음 |

## 2. 도구

**f-review** (`S/adapters/opencode/review/index.ts`, `S/core/review/tools/`)
- 흐름: `f_review_plan`, `f_review_context`, `f_review_submit`, `f_review_finalize`
- judge/fix: `f_review_judge_context`, `f_review_judge`, `f_review_fix_context`, `f_review_fix_submit`
- 탐색: `file_read`, `file_read_diff`, `file_find`, `code_search`, `related_code`(의존·호출자·테스트·co-change), `git_history`, `kb_search`
- 한계: `file_read`는 500줄/16k자, grep과 find는 100건. 탐색 도구는 리뷰 세션이 있어야만 응답합니다.

**f-log** (`S/core/log/tools.ts`)
- `f_log_plan|context|submit|judge_context|judge|finalize`
- `f_log_read|find|search|related|history|callers|blame`

**워크플로**
- 단계 도구: `f_pb_fixed_online_code_stage`, `f_pb_fixed_daemon_code_stage`, `f_pb_batch_code_stage`, `f_db_access_mapper_gen_stage`, `f_sql_query_gen_stage`, `f_unit_test_stage`, `f_unittest_analysis_stage`, `f_pb_utils_guide_stage`, `f_git_workflow_stage`
- KB 검색 도구(4개): online, daemon, batch, mapper 각각의 `*_kb_search`
- 플러그인 도구는 전 세션에 노출됩니다. 워크플로가 없으면 "No active workflow"를 반환합니다.

**MCP 서버 도구** (`S/adapters/mcp/{index,review}.ts`)
- `f_review_context`, 탐색 7종, `f_review_submit`의 9개뿐입니다.

**외부 MCP(소비 측)**
- `fico-mcp` 0.2.0 wheel(`R/assets/fico-mcp/`). `fico://program-detail`, `all-programs`, `databases`, `utils` 리소스를 사용합니다.

## 3. CLI, 스킬, 스크립트

- **`gdc`** (`S/adapters/cline/cli.ts`): `--init/--deinit`(Cline 훅), `--init-opencode/--deinit-opencode`, `kb-sync [--check|--dry-run|--force]`, `fico-init`, `fico-check`
- **설치 로직**: `S/adapters/opencode/{init,fico-setup}.ts`. 스킬 복사, 격리 venv(uv, Python 3.13), 설정 백업 후 수정. 주석 있는 설정 파일은 파싱 실패로 거부합니다.
- **스킬 9개**: `R/assets/fico-ai/{skills,rules}/`. 규칙은 전역 `instructions`가 아니라 각 스킬 안에 복사합니다.
- **평가와 배포**: `R/scripts/{freview-eval,flog-eval}.ts`, `R/scripts/offline/*`. 평가 러너에는 실행별 타임아웃이 없습니다.

## 4. 훅

**OpenCode** (`S/adapters/opencode/index.ts`, `workflow-module.ts`)

| 훅 | 용도 |
|---|---|
| `config` | 에이전트와 커맨드 주입 |
| `tool` | 도구 등록 |
| `command.execute.before` | 워크플로 시작/종료, `--output` 보관, f-log 선계획 |
| `experimental.chat.system.transform` | 단계 가이드와 리뷰 프롬프트 주입 후 system 병합(Claude 계열은 병합 제외, `system-merge.ts`) |
| `event` | `message.updated`, `session.error`, `session.idle` |
| `tool.execute.before` | 반복 기록, 예산 검사, 단계 게이트 |
| `tool.execute.after` | 출력 억제, 거부 루프 감지, MCP 조회와 bash 변경 기록 |

- SDK 호출: `session.abort`, `session.promptAsync`, `session.messages`
- 고정된 SDK 타입에 `command.execute.before`와 `args`가 없어 캐스팅으로 우회합니다.
- compaction, permission, chat.message 계열 훅은 쓰지 않습니다.

**Claude Code**: 훅 사용 없음. MCP로만 연결합니다.

**Cline** (`S/adapters/cline/`): 8종 `TaskStart/Resume/Cancel/Complete`, `PreToolUse`, `PostToolUse`, `UserPromptSubmit`, `PreCompact`

## 5. 공유 메커니즘

### Plan 게이트 (`S/core/plan-gate.ts`)
- `planStage`는 승인에 실제 사용자 응답을 요구합니다.
- 부분 입력은 덮어쓰기로 병합하고, 거부된 입력과 note도 보존합니다.
- 대기 중 도구 호출 3회면 턴을 abort합니다.
- 계획 파일의 최상위 디렉터리가 없으면 거부합니다.
- `plan.md` 문서화(`plan-doc.ts`)는 f-unit-test-code만 사용합니다.

### 단계 워크플로 (`workflow-module.ts`와 각 `workflow.ts`)
- 구성은 단계별 goal/steps/blocked, 도구 게이트, 계획 파일 외 쓰기 거부, rework 3회, `.fico/report/<cmd>/`입니다.
- **차단 목록 방식**이라 목록에 없는 쓰기 가능 도구(다른 플러그인이나 MCP)는 통과합니다.
- 세션이 인메모리라 서버 재시작 시 게이트가 사라집니다.
- 엄격한 bash 허용 목록은 git-workflow, unit-test, analysis에만 있습니다. PB, mapper의 execute 단계 bash는 자유이고 사후 감지만 합니다.

### Idle 자동 재개

| 대상 | 동작 |
|---|---|
| 단계 워크플로 | 단계 또는 사용자 메시지당 3회. ESC, 승인 대기, `END YOUR TURN`, 진전 없음이면 중단. 텍스트로 출력된 도구 호출은 감지해 재개(`abort.ts`) |
| f-review | 3회 후 부분 리포트(`pipeline/loop.ts`) |
| f-log | 감시 후 partial 제출 저장 |

### 루프와 degeneration 방어

| 계층 | 내용 | 파일 (`S/`) |
|---|---|---|
| 탐색 가드 | 라운드 20회, 동일 호출 2회, 연속 miss 4회, seal | `core/guard.ts` |
| 반복 호출 | 3회면 출력 억제, 6회면 제출 강제. A-B-A-B 감지 | `adapters/opencode/repeat-guard.ts` |
| 세션 예산 | `maxToolCalls` 기본 10, 제출용 2칸 예약, grace 3회 후 abort | 같은 파일 |
| 거부 루프 | 동일 거부 3회 또는 같은 도구 거부 5회면 abort, 1회 복구 | `workflow-module.ts` |
| 제출 품질 | 거부 5회면 강제 진행, stale 토큰, 반복 텍스트 폐기, 언어 혼입 검사, fallback catch를 throw로 바꾸는 수정 1회 반려 | `core/review/pipeline/loop.ts`, `contract.ts`, `core/report-language.ts` |
| join 실패 | 3회면 reviewer abort | `review/index.ts` |

- 반복 가드 모듈은 f-review와 f-log만 등록합니다. 단계 워크플로에는 예산 상한이 없습니다.
- 동일 명령을 정당하게 폴링해도 3회면 억제됩니다.

### KB와 규칙 주입
- **KB** (`core/kb/framework-kb.ts`): import 접두사 매핑(`frameworkKb`, 파일당 6문서, 문서당 6k자), 단서 사전검색(최대 3개), `kb_search`(keyword 또는 bm25). 어휘 일치만 보며, import 단서가 없는 규칙(AOP 등)은 놓칩니다(`R/docs/todo/f-review-kb-retrieval.md`).
- **wiki 동기화** (`core/kb/kb-sync.ts`): git wiki를 `.fico/kb/`로 미러링합니다.
- **f-review 규칙** (`core/review/evidence/rubric.ts`): `.aidlc-rule-details`의 체크리스트, 번들 rules, `.fico/rules/*.md`(globs, `mode: reference`, 20k자 상한).
- **evidence dossier** (`evidence/dossier.ts`, `imports.ts`): 연관 코드, git 이력, import 소스, KB를 30k자 이내로 주입합니다.
- **f-log 규칙** (`core/log/rules/*.md` 13개): 예외 타입으로 매칭하고, 컨텍스트 예산은 40k자입니다.
- **설정** (`core/review/config.ts`): `.fico/config/fico_ai.json`이 우선이며 `.f-review.json`도 읽습니다. 잘못된 필드는 조용히 unset이 됩니다.

### 리뷰 분류와 리포트 형식
- **severity**: `blocker|major|minor|nit`
- **category** (6개 모두 `assessed` 필수): `correctness|security|performance|maintainability|tests|framework`
- **finding**: category, severity, file, line, rule, message, asIs, toBe, source(ai/fcq/merged)
- **게이트**: `failOn`으로 PASS/FAIL. 제출당 finding 50개, 긴 텍스트는 잘라냅니다.
- **리포트** (`report/{output,html}.ts`): `.fico/report/f-review/report-<날짜>-<label>/review.md`와 `.html`. 파일별 표(심각도·분류·라인·규칙·내용·제안·출처), AS-IS/TO-BE 블록, 이전 리포트 대비 기존 지적 표시, coverage/quality 부록. manifest는 `.fico/f-review/manifest/`.
- **중복 제거**: 라인이 다르면 같은 지적도 두 건으로 남습니다.
- **f-log 리포트**: `log.md`와 `log.html`. 배지는 `PASS|TERMINAL|FORCED|PARTIAL|JUDGE SKIPPED|UNJUDGED`입니다.
- 중지 사유는 구조화해 남기지 않습니다(`R/docs/todo/run-stop-conditions.md`).

### Subagent fan-out
- **에이전트**: `f-reviewer`, `f-judge`, `f-fixer`, `f-log-analyst`, `f-log-judge`. 와일드카드 deny 권한과 step 상한이 있습니다.
- **배치**: 동시 5개(최대 20). 1000줄 초과 파일은 500줄씩 60줄 겹쳐 분할합니다. judge와 fix는 part 단위로 새 세션을 씁니다.
- **judge**: 기본 임계 70, 재작업 2회. **fcq** 정적분석 통합과 fix pass는 `evidence/fcq.ts`, `pipeline/fixer.ts`에 있습니다.
- fan-out 실행은 모델이 템플릿 지시를 따르는 방식이며, 플러그인이 직접 spawn하지 않습니다.
- 워크플로는 `task`를 차단합니다. utils-guide도 `WRITES`를 공유합니다.

### Memory
- 세션 간 장기 기억 기능은 없습니다.
- 상태는 인메모리입니다(review/log는 LRU 50, 워크플로는 50).
- 디스크에는 `.fico/f-review/runs`(종료 run 10개 보관), `.fico/f-log/runs`, `.fico/f-unittest/runs`, `.fico/report`만 남습니다.
- 유사한 것은 이전 리포트 baseline과 judge 피드백/기각 가설 재주입뿐입니다.
- 탐색 도구는 리포트와 eval 경로를 기본 차단합니다(`DEFAULT_EXPLORE_DENY`).

## 6. 어댑터별 차이

| 항목 | OpenCode | MCP | Claude Code | Cline |
|---|---|---|---|---|
| 커맨드 | 11개 | 없음 | 없음(MCP 경유) | 없음 |
| f-review | 전체 | 순차 1세션만 | MCP와 동일 | MCP 도구만, 훅과 연동 없음 |
| f-log, 워크플로 | 있음 | 없음 | 없음 | 없음 |
| 프롬프트 주입 | system transform | 도구 결과에 덧붙임 | MCP와 동일 | `contextModification` |
| 게이트 | before/after 훅 | core 가드만 | 없음 | 없음(항상 `cancel:false`) |
| idle 재개, subagent, judge, fcq | 있음 | 없음 | 없음 | 없음 |

**MCP 추가 한계**
- 세션 ID가 `"mcp"` 하나로 고정입니다.
- `maxToolCalls`가 적용되지 않습니다. `toolCalls` 증가 코드가 `repeat-guard.ts:282`에만 있는데, 프롬프트의 예산 문구는 그대로 나갑니다.
- 배열 인자 스키마가 `unknown[]`라 findings 구조가 모델에 전달되지 않습니다.
- `runId`, `judge`, `fcq` 인자가 없습니다.

**Cline 추가 한계**
- 기본 핸들러는 stderr 로깅만 합니다(`cli.ts`).
- `UserPromptSubmit`은 사용자 프롬프트를 그대로 `contextModification`에 되돌려 중복 주입됩니다.

**패키징 (코드로 추론, 빌드 미확인)**
- `R/package.json`의 `exports`는 `./mcp`, `./cline`, `./core`의 `dist/.../index.js`를 가리키지만, build 스크립트의 entry에 이 파일들이 없습니다.
- `adapters/mcp/index.ts`의 `isMainModule` 자동 시작이 `server.js` 번들에 인라인되면 `server.ts`의 호출과 겹쳐 MCP 서버가 두 번 시작될 수 있습니다. 빌드 후 확인이 필요합니다.
- `R/CLAUDE.md`와 패키지 설명은 Claude Code/Cline 지원을 내세우지만, 실제 기능은 거의 OpenCode에만 있습니다.