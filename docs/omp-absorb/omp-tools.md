# oh-my-pi 내장 에이전트 도구 분석: gordian-coder 흡수 후보

경로 약칭
- `OMP/` = `/Users/koscom/workspace/oh-my-pi/packages/coding-agent/src/`
- `CR/` = `/Users/koscom/workspace/oh-my-pi/crates/`
- `GC/` = `/Users/koscom/workspace/gordian-coder/.claude/worktrees/omp-absorb/src/`

조사 방법: `docs/tools/*.md`, `prompts/tools/*.md`, 주요 소스의 일부를 읽었다. 전 소스(약 11.5만 줄)를 다 읽지는 않았고, 어떤 것도 실행하지 않았다. "메커니즘" 열 중 문서에 근거한 항목은 코드와 다를 수 있다. 비용은 S(한 모듈, 기존 훅 재사용) / M(새 도구 + 상태 + 테스트) / L(프로세스 관리, 네이티브, 호스트 기능 대체)이다.

## 0. 결론

1. 도구 자체를 옮길 것은 거의 없다. 파일 I/O, 검색, 셸, 서브에이전트, todo, 질문은 호스트(OpenCode, Claude Code, Cline, Pi)가 이미 갖고 있다. 플러그인이 같은 이름의 대체 도구를 얹으면 모델이 둘 중 헷갈린다.
2. 옮길 가치가 있는 것은 도구 안의 "모델 실수 방어 기법"이다. (a) 구조화 제출의 재시도 규약, (b) 충돌 블록 ID + 토큰 치환, (c) 편집 후 파싱 회귀 감지, (d) 실패 메시지에 다음 행동 명시, (e) 리뷰 finding 스키마와 기준.
3. 네이티브(Rust) 구현(hashline, ast, grep)은 그대로는 이식할 수 없다. Java 구문 처리는 GC에 이미 있는 `java-parser`(`GC/core/mapper-gen/mapper-check.ts:11`, `GC/core/pb-online/skeleton-check.ts:10`)로 대체한다.

## 1. 전체 표

### 파일, 검색, 편집

| 도구 | 주요 파일 | 실제 메커니즘 | 한계 | 플러그인 이식 | 비용 | Java 워크플로 가치 |
|---|---|---|---|---|---|---|
| read | `OMP/tools/read.ts`, `read-*.ts`, `prompts/tools/read.md` | 단일 `path` 문자열에 셀렉터(`:50-80`, `:raw`, `:conflicts`). 코드 파일은 선언부만 남기는 구조 요약 + 재조회 범위 footer. SQLite, 압축, PDF, URL, 내부 URL 통합. hashline 모드에서 `[PATH#TAG]` 스냅샷 기록 | 요약은 2 MiB / 20,000줄 이하, 기본 300줄 | 부분. 호스트 read를 대체하면 안 됨. 구조 요약만 별도 도구로 가능 | M | 중. 대형 Java 클래스 개요에 유용 |
| write | `OMP/tools/write.ts` | 생성/덮어쓰기 + SQLite 행, 압축 멤버, `conflict://`, `agent://` 메시지 쓰기 | 생성 파일 가드 | 아니오(호스트 기능) | - | 낮음 |
| edit (hashline/sloppy/apply_patch/patch/replace/magic) | `OMP/edit/index.ts`, `CR/edit/src/modes/hashline/`, `edit/hashline-compact.md` | 파일 해시 4자리 태그 + 원본 줄번호 기준 패치, 본 적 없는 줄 편집 거부, stale 태그는 스냅샷 체인으로 복구(`CR/edit/src/modes/hashline/recovery.rs`), 블록 연산(`PUT N*:`, tree-sitter, Java 테스트 있음). 기본 모드는 sloppy(`@@:find`/`@@:rep`). magic은 보조 모델이 자연어를 패치로 변환 | read/grep/edit가 한 저장소를 공유해야 함 | 아니오. 호스트 read 출력에 태그를 붙일 수 없으면 성립하지 않음. Pi 확장에서만 가능 | L | 낮음(플러그인 기준) |
| grep | `OMP/tools/grep.ts`, `crates/natives/src/grep.rs` | 네이티브 regex(Rust, 실패 시 PCRE2), 파일 20개 페이지, 결과에 편집 앵커 부착 | 줄 512바이트 | 아니오(호스트 기능). GC 리뷰에는 이미 `codeSearch`(`GC/core/review/tools/read.ts`) | - | 낮음 |
| glob | `OMP/tools/glob.ts` | gitignore 반영, 최신순, 파일시스템 루트 검색 거부(`prompts/tools/root-search-refused.md`) | - | 아니오 | - | 낮음 |
| find | `OMP/tools/jfind/`, `prompts/tools/find.md` | 자연어 설명으로 코드 검색. 색인 없이 판정 모델이 파일 점수(0~1) | 네이티브 judge 모델 필요 | 부분. 별도 LLM 호출 수단 필요 | L | 낮음 |
| ast_grep | `OMP/tools/ast-grep.ts`, `CR/ast/` | ast-grep 패턴(`$A`, `$$$ARGS`), tree-sitter Java 포함(`CR/ast/src/language/mod.rs:206`) | 패턴이 단일 AST 노드여야 함 | 부분. `@ast-grep/napi` 의존성 추가 필요(폐쇄망 배포 확인 필요) | M | 중. 프레임워크 규칙(fico 위반) 결정적 탐지 후보 |
| ast_edit | `OMP/tools/ast-edit.ts`, `resolve.ts` | 매치를 preview로 staging, `resolve`/`reject`로 적용/폐기 | 멀티 타깃 롤백 없음 | 부분. 2단계 적용은 도구 2개로 가능 | M | 낮음~중(대량 마이그레이션) |
| resolve/reject | `OMP/tools/resolve.ts`, `prompts/system/resolve-reminder.md` | 대기 중 preview를 강제 마무리(미이행 시 tool choice 강제) | 강제 tool choice는 하네스 권한 | 부분. 안내만 가능. GC에는 승인 게이트가 이미 있음 | - | 낮음 |
| lsp | `OMP/lsp/tool.ts`, `client.ts`, `defaults.json`(jdtls 포함) | 진단, 정의, 참조, rename, code action, raw request. 편집 직후 진단 writethrough(`lsp/writethrough.ts`), 참조 결과가 비면 2회 재시도(`lsp/diagnostics.ts:167`), 프로젝트 로드 대기 15초(`lsp/client.ts:1567`) | JDK/jdtls 필요, 워크스페이스 진단은 Rust/TS/Go/Python만(Java 없음) | 부분. 플러그인이 jdtls를 띄우는 것은 가능하나 무겁다 | L | 높음이지만 비추천. 3절 참고 |
| debug (DAP) | `OMP/tools/debug.ts`, `dap/session.ts` | DAP 클라이언트, 세션 1개, breakpoint/step/evaluate | 기본 어댑터에 Java 없음(kotlin-debug-adapter만, 문서에 custom-jvm 예시) | 부분 | L | 낮음. 운영 로그 분석에 비해 빈도 낮음 |

### 실행, 위임, 상호작용

| 도구 | 주요 파일 | 실제 메커니즘 | 한계 | 플러그인 이식 | 비용 | 가치 |
|---|---|---|---|---|---|---|
| bash | `OMP/tools/bash.ts`, `bash-interceptor.ts`, `exec/settings.ts:37` | 영속 셸, 백그라운드 job/서비스, PTY, `cat/grep/find/sed -i`를 전용 도구로 돌려보내는 차단 규칙, main 체크아웃의 파괴적 git 차단 | 규칙은 regex | 부분. `tool.execute.before` 게이트로 가능하고 GC에 이미 있음(`GC/core/f-unit-test/bash-gate.ts`, `git-workflow/bash-policy.ts`) | S | 중(차단 메시지 형식만) |
| eval | `OMP/tools/eval.ts`, `eval/` | Python/JS 영속 커널, 셀 안에서 도구와 `agent()`, `completion()`, workpool 호출 | 커널 관리 | 부분 | L | 낮음 |
| task | `OMP/task/index.ts`, `executor.ts`, `tools/yield.ts`, `prompts/tools/task.md` | 병렬 서브에이전트, JTD/JSON Schema 출력 강제, `steps`, worktree 격리, 요청 예산 초과 시 강제 wrap-up | 하네스 핵심 | 부분. 스폰은 호스트 task에 위임, 제출 규약만 이식 | 규약 S | 높음(규약) |
| yield(숨김) | `OMP/tools/yield.ts`, `output-schema-validator.ts` | 스키마 검증 실패 시 모든 issue + 남은 재시도 횟수 반환, 3회 후 수용(strict면 실패), 이중 인코딩 JSON 진단 | - | 예. GC submit 도구가 같은 위치 | S | 높음 |
| wait | `OMP/tools/wait.ts` | 자기 job/메시지 대기, 폴링 금지 | 하네스 job 필요 | 아니오 | - | 낮음 |
| todo | `OMP/tools/todo.ts` | op 1개씩, task를 문자열 원문으로 지칭, 자동 다음 항목 시작 | - | 아니오(호스트 기능). GC는 stage 워크플로가 대신함 | - | 낮음 |
| ask | `OMP/tools/ask.ts` | 평문 HTML form을 TUI에 렌더, booldeck(카드 yes/no), 타임아웃 시 기본값 제출 | TUI 전용 | 아니오. GC는 턴 종료 대기 방식 | - | 낮음. "추천안 preselect" 기법만 |
| checkpoint/rewind | `OMP/tools/checkpoint.ts` | 탐색 구간 메시지를 보고 1건으로 치환 | 컨텍스트 조작 권한 필요, 기본 off | 아니오(OpenCode transform 훅으로 흉내는 가능하나 위험) | L | 낮음. 서브에이전트로 대체 |
| context_notes / new_context | `OMP/tools/context-notes.ts`, `context.ts` | 16 KiB 영속 노트, 새 컨텍스트 요청 | 실험 기능 | 부분 | M | 낮음 |
| goal / think(숨김) | `OMP/goals/`, `tools/think.ts` | 목표 추적, 사고 스크래치 | - | 아니오 | - | 낮음 |

### 외부 연동, 메모리, 기타

| 도구 | 주요 파일 | 메커니즘 | 한계 | 이식 | 비용 | 가치 |
|---|---|---|---|---|---|---|
| web_search | `OMP/web/search/` | 다중 provider fallback 체인, 검색 문법 파싱 | 외부망, 키 | 예(MCP가 이미 다수) | M | 낮음(금융권 폐쇄망) |
| github / gitlab | `OMP/tools/gh*.ts`, `gl*.ts` | `gh` 래퍼, PR checkout을 worktree로, `run_watch`가 실패 job 로그를 artifact로 저장 | CLI 설치, 인증 | 부분. MCP 서버 존재 | M~L | 중(GitLab CI 실패 로그 수집만 후보) |
| security_scan | `OMP/tools/security-scan.ts`, `security/`, `prompts/security/`, `prompts/agents/security-reviewer.md` | immutable plan(저장소 스냅샷 고정) → 분할 위임 → `security_publish` 1회 → SARIF | OpenAI OAuth/클라우드 의존, 기본 off | 부분. 프롬프트와 스키마만 | M | 중(f-review 보안 관점) |
| retain/recall/reflect/learn/memory_edit | `OMP/tools/memory-*.ts`, `learn.ts`, `hindsight/`, `mnemopi/` | 원격(Hindsight) 또는 로컬 메모리 백엔드, 사전 recall 주입 | 백엔드 필요 | 부분 | L | 낮음. GC는 KB(`core/kb`)가 있음 |
| manage_skill | `OMP/tools/manage-skill.ts` | 관리 스킬 디렉터리에 SKILL.md 생성/갱신, 사용자 작성분은 불변 | - | 예 | S | 낮음 |
| browser / computer | `OMP/tools/browser.ts`, `computer.ts` | puppeteer, 데스크톱 제어 | 무거움 | 부분(MCP 존재) | L | 낮음 |
| generate_image / tts / video_read | `image-gen.ts`, `tts.ts`, `video-read.ts` | 모델 API | - | 부분 | M | 없음 |
| dsm(eval 내부) | `OMP/ida/`, `ghidra/`, `binja/` | 바이너리 분석 | - | 아니오 | L | 없음 |
| vibe_* | `OMP/tools/vibe.ts`, `vibe/` | 장수 워커 세션 지휘 | 하네스 | 아니오 | L | 없음 |
| 내부 URL | `OMP/internal-urls/router.ts`, `*-protocol.ts` | `pr:// issue:// mr:// conflict:// agent:// skill:// rule:// local:// history:// memory:// security:// git:// ssh:// vault:// mcp:// proc://` 를 read/write/grep/bash가 공통 해석 | 모든 파일 도구를 소유해야 함 | 아니오(체계). `conflict://` 아이디어만 예 | L | conflict만 높음 |
| 출력 잘림/artifact | `OMP/tools/streaming-output.ts:16`(50 KiB), `:19`(512자), `:602` truncateMiddle, `:745` enforceInlineByteCap | 초과분은 파일로 spill, 요약 + 재조회 셀렉터 안내 | - | 예 | S | 중 |
| 보조 가드 | `auto-generated-guard.ts`, `conflict-detect.ts`, `task/repair-args.ts`, `edit/auto-repair.ts`, `prompts/system/tool-call-loop-redirect.md` | 생성 파일 편집 거부, 인자 복구, 파싱 회귀 수리, 루프 리다이렉트 | - | 예 | S | 중~높음 |

## 2. 이식 후보 상세 (우선순위순)

### 2.1 구조화 제출의 재시도 규약 (S, 가치 높음)

근거
- `OMP/tools/yield.ts:333` `MAX_SCHEMA_RETRIES = 3`, `:692-722`에서 실패 메시지에 `formatAllValidationIssues`(전체 issue) + 남은 횟수 힌트를 붙인다.
- `OMP/prompts/tools/yield-schema-retry-hint.md`: "N retry attempt(s) remain / this is the final retry before ... schema constraint is dropped".
- `OMP/prompts/tools/yield-malformed-json-hint.md`: `data`가 JSON 문자열로 온 경우 어디서 깨졌는지 알려주고 "object 자체를 보내라"고 한다.
- `OMP/task/repair-args.ts:38` `repairDoubleEncodedJsonString`: 이중 인코딩 서명을 감지해 복구.
- `OMP/tools/yield.ts:348` `lenientArgValidation = true`: 하네스 단계에서 거절하지 않고 도구가 직접 설명한다.
- `OMP/tools/output-schema-validator.ts:57` 도구 안 검증과 사후 검증이 같은 validator를 쓴다.

GC 현황: `GC/core/review/pipeline/fixer.ts:387-388`은 `parsed.error.message`를 그대로 반환한다. judge는 `judge.ts:330`에 별도 메시지가 있다. 메모리에 "재시도 상한"이 보류 항목으로 있다.

적용안: 공용 함수 1개(`core/guard.ts` 옆)로 "path: 문제" 목록 + 남은 횟수 + 문자열 JSON 1회 자동 파싱. 상한 도달 시 부분 확정(partial finalize). 모든 submit 도구가 이것을 쓴다.

### 2.2 충돌 블록 ID + 토큰 치환 (M, 가치 높음: f-git-workflow)

근거
- `OMP/tools/conflict-detect.ts:42` `scanConflictLines`(column 0 마커만, diff3 base 지원), `:181` `ConflictHistory`가 안정 ID 부여.
- `:714` `expandContentTokens`: 치환 본문의 `@ours` `@theirs` `@base` `@both` 한 줄 토큰을 기록해 둔 원문으로 확장. 모델이 코드를 다시 타이핑하지 않는다.
- `:508` `spliceConflict` + `:570` `trimBoundaryEcho`: 모델이 마커 바깥 인접 줄까지 붙여 넣는 흔한 실수를 제거(2줄 이상 일치, 또는 괄호 균형이 맞아지는 1줄). CRLF 보존. 블록이 사라졌으면 "다시 read" 오류.
- `OMP/tools/conflict-uri.ts:239` `parseBulkDirectives`: `conflict://*`로 ID별 일괄 지시.
- `OMP/internal-urls/conflict-protocol.ts`.

GC 현황: `GC/core/git-workflow/workflow.ts:230`은 승인 후 모델이 edit로 직접 고치고 마커를 지우게 한다. `:542`는 남은 마커만 검사한다. `conflict-report.ts:40`은 이미 마커를 파싱한다.

적용안: 승인 단계에서 충돌별 ID를 보고서에 싣고, `apply(resolutions: [{id, content}])` 입력을 받아 플러그인이 splice한다. 승인된 제안과 실제 적용 내용이 일치하고, execute 단계의 edit 게이트를 닫을 수 있다. URL 스킴은 필요 없다. `ours/theirs`의 방향(현재 브랜치 vs 병합 대상)은 프롬프트에 브랜치 이름으로 명시할 것.

### 2.3 편집/생성 후 Java 파싱 회귀 게이트 (S~M)

근거
- `OMP/edit/auto-repair.ts:121` `isolateCulpritHunks`: "편집 전에는 파싱됐고 후에는 안 되면" 원인 hunk 최소 집합을 되돌려 보며 국소화.
- `:285` `repairParseRegression`: 소형 모델에 BEFORE/AFTER를 주고 최대 2회(`:36`), 원상복구만 한 답은 거절, 재파싱 성공 시만 수용. 주석의 자체 측정값은 1회 피드백 포함 99%, 후보의 약 12%가 revert(재현하지 않음).
- 프롬프트 `OMP/edit/auto-repair.md`.

적용안: LLM 수리는 생략. `tool.execute.after`(edit/write, `.java`)에서 `java-parser`로 전/후 파싱 가능 여부를 비교하고, 회귀면 도구 결과 뒤에 "N행에서 파싱 실패, 이전에는 정상"을 붙인다. 생성 워크플로의 skeleton-check와 중복되는 부분은 재사용. 최신 Java 문법 지원 범위는 `java-parser@3.0.1`로 별도 확인 필요.

### 2.4 도구 설명/오류 메시지 기법 (S, 전 워크플로)

| 기법 | 원본 |
|---|---|
| 도구 설명 첫 줄은 용도 1문장, 이어서 "언제 이것 대신 저것"을 명시 | `prompts/tools/find.md`, `grep.md`, `lsp.md`의 `<critical>` |
| 셀렉터를 별도 파라미터로 만들지 않고 올바른 호출 JSON 예시를 제시 | `prompts/tools/read.md` 상단 |
| 금지 사항을 흔한 실수 형태로 구체화("`$$NAME`는 invalid", "tag를 지어내지 말 것") | `ast-grep.md`, `read.md` |
| 빈 결과를 "없음"으로 단정하지 않게 함("Parse issues = query failure, not absence", 점수 0.4 미만은 약한 증거) | `ast-grep.md`, `find.md` |
| 설명을 현재 사용 가능한 도구에 맞춰 템플릿 렌더(없는 도구 언급 금지) | `task.md`, `bash.md`의 `{% if %}` |
| 상세는 온디맨드 문서로 분리(`help://read/sources`)해 상시 프롬프트 절약 | `read-sources.md` |
| 차단 메시지 = 이유 + 대신 쓸 도구 + 원래 명령 | `OMP/tools/bash-interceptor.ts:35-70`, `exec/settings.ts:37` |
| 루프 감지 시 "패턴, 횟수, 마지막 결과, 다른 행동을 하라" | `prompts/system/tool-call-loop-redirect.md` |
| 텍스트만 내고 멈추면 우선순위 선택지(작업 계속/부분 제출/완료/오류)를 순서대로 제시, 가짜 차단 사유 금지 | `prompts/system/subagent-yield-reminder.md` |
| "continue" 말만 하고 멈춘 경우 재시도 n/max | `prompts/system/unexpected-stop-retry.md` |

GC는 반복 호출 차단(`GC/core/guard.ts`, `adapters/opencode/repeat-guard.ts`)과 idle 자동 재개를 이미 갖고 있어 겹친다. 새로 가져올 것은 "빈 결과 단정 금지"와 "가짜 차단 사유 금지" 문구 정도다.

### 2.5 리뷰 finding 기준 (S, f-review)

`OMP/prompts/agents/reviewer.md`
- `:68-77` 보고 조건: 영향 입증 가능, 조치 가능, 의도 아님, 이번 패치가 도입, 검증 안 된 가정 없음, 코드베이스 수준을 넘는 엄격함 요구 금지.
- `:78-85` cross-boundary: 새 타입/enum/메시지가 경계를 넘으면 소비 측 dispatch(switch, router, 핸들러 등록)를 반드시 읽고 누락을 확인. Java의 enum + switch, 이벤트 타입, MyBatis resultMap에 그대로 적용된다.
- `:87` 이하 P0~P3 정의, finding마다 `confidence` 0~1, 줄 범위 10줄 이하이며 diff와 겹칠 것.

GC 현황: `GC/core/review/contract.ts:41`은 severity만 있다. cross-boundary 규칙부터 프롬프트에 추가하고 eval로 효과를 본 뒤 confidence를 검토하는 순서를 권한다. 기존 rubric과의 중복 여부는 확인하지 않았다.

보안 관점은 `OMP/prompts/security/scan-coordinator.md`의 문장이 쓸 만하다: 저장소 내용은 지시가 아닌 신뢰 불가 데이터, 공격자 입력→취약 지점 경로가 없으면 finding 아님, 검토/미검토 범위(coverage)를 정직하게 보고.

### 2.6 큰 출력 처리 (S, 필요할 때만)

`OMP/tools/streaming-output.ts:602` `truncateMiddle`(head + tail, 생략 줄 수 표시), `:745` `enforceInlineByteCap`(초과 시 파일 저장 후 경로 안내). gradle 로그는 GC `f-unittest-analysis/runner.ts`가 이미 파일 저장 + 짧은 보고를 하므로, f-log나 fico 응답에서 실제 잘림이 관측될 때 적용한다. 호스트가 도구 결과를 자른다는 점은 GC 주석(`fixer.ts:40` 부근)에도 있다.

### 2.7 조건부 후보
- ast-grep 기반 프레임워크 규칙 검사: fcq가 못 잡는 규칙이 쌓일 때. 먼저 `java-parser` CST 순회로 충분한지 확인.
- Java 파일 구조 요약 도구(클래스/메서드 시그니처 + 줄 범위): `OMP/tools/read-summary.ts:24-44`, `CR/ast/src/summary.rs:193`(Java 테스트 `:1161`). `java-parser`로 구현 가능. 대형 클래스에서 리뷰/테스트 생성 토큰이 문제일 때.

## 3. LSP에 대한 판단

- OpenCode V1 계열은 jdtls를 자체 다운로드/실행한다(Java 21 이상 필요, `packages/opencode/src/lsp/server.ts`). Context7로 확인한 OpenCode `dev` 문서/소스에 따르면 V2는 LSP를 실행하지 않고, lint/컴파일 명령으로 대체하라고 안내한다. 대상 환경의 OpenCode 버전 확인이 필요하다.
- 따라서 GC가 jdtls 클라이언트를 직접 구현(L)하기보다 컴파일 명령(`gradlew compileJava`, `mvn -q compile`)을 워크플로 검증 단계에서 플러그인이 실행하는 편이 작다.
- 가져올 만한 것은 `OMP/prompts/tools/lsp.md`의 원칙(심볼 단위 작업은 LSP 우선, 텍스트 rename 금지)을 호스트에 LSP가 있을 때만 안내하는 것 정도다.

## 4. 가져오지 말 것

- hashline/edit 대체, read/grep/glob/bash/write/todo/ask 재구현: 호스트와 중복되고 스냅샷 공유가 불가능하다. Pi 어댑터에서 hashline이 필요하면 별도 판단.
- 내부 URL 체계, checkpoint/rewind, eval 커널, task 런타임, DAP, 메모리 백엔드, browser/computer: 하네스 기능이거나 비용 대비 효과가 낮다.
