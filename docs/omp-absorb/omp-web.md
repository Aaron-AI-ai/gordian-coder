# oh-my-pi(omp) 웹 조사: OpenCode / Claude Code / Cline 플러그인에 무엇을 이식할 것인가

조사일 2026-12-17. 표기: **[확인]** 1차 출처를 직접 읽음 / **[자체주장]** 저자·도구 제작자의 수치이며 독립 재현 없음 / **[미확인]** 검색 스니펫·2차 인용뿐이거나 확인 실패.
주의: 웹페이지 본문 상당수는 요약 모델을 거쳐 읽었으므로, 표의 개별 수치를 인용하기 전에 원문 대조를 권장한다.

## 0. 결론

| 기능 | 판단 | 이유 |
|---|---|---|
| Hashline | **지금 이식하지 말 것** | omp 자신이 2026-12-11에 기본값을 `sloppy`로 바꿨고, 독립 측정은 이득이 불안정하다. 이미 포트도 여럿 있다 |
| TTSR(스트림 규칙) | **1순위 후보** (도구 호출 차단형부터) | 세 플랫폼 모두 네이티브 기능이 확인되지 않았고, 도구 실행 전 차단은 훅만으로 가능하다 |
| Advisor | **OpenCode/Cline만 선택적으로** | Claude Code에는 네이티브 `/advisor`가 있다(단, 매 턴 리뷰가 아니라 모델이 호출) |
| LSP | **이식하지 말 것** | Claude Code·OpenCode에 네이티브가 있다. rename 계열 고급 op만 빈틈 |
| DAP | **직접 구현하지 말 것** | MCP 디버거 서버가 이미 있고 효과 근거가 없다 |

## 1. 프로젝트 개요와 공식 문서

- 저장소: https://github.com/can1357/oh-my-pi . MIT, 별 41,314 / 포크 4,933 / 열린 이슈+PR 1,899 (GitHub API 조회) **[확인]**. pi-mono(https://github.com/badlogic/pi-mono) 포크라는 점은 의뢰 전제이며 이번에 별도 검증하지 않음.
- 문서: https://omp.sh/docs (59개 페이지). 관련 페이지:
  - 편집: https://omp.sh/docs/editing
  - 스트림 규칙: https://omp.sh/docs/ttsr
  - Advisor: https://omp.sh/docs/advisor
  - LSP/DAP: https://omp.sh/docs/code-intelligence
  - 도구: https://omp.sh/docs/tools
- README 표기 규모: 내장 도구 31개, LSP op 14개, DAP op 28개, 60+ 프로바이더 (https://github.com/can1357/oh-my-pi) **[확인: 표기가 있다는 것만]**. 같은 README 안에서 내장 셸 유틸 수가 46/58/67로 서로 다르게 적혀 있다.

## 2. "The harness problem" (Can Bölük, 2026-02-12)

원문: https://blog.can.ac/2026/02/12/the-harness-problem/ → https://stencil.so/blog/the-harness-problem 로 302.

**방법**: React 코드베이스 파일에 기계적 변이(연산자 교체, off-by-one 등)를 넣고 복구시키는 과제 180개, 모델 16개, 각 3회. 비교 형식은 apply_patch / str_replace / hashline. 도구는 read/edit/write 등 4개. 비용 약 $300. **[확인]**

**주장 [자체주장]**
- Grok Code Fast 1: patch 6.7% → hashline 68.3%. 이 "10배"는 **str_replace가 아니라 apply_patch 대비**다.
- patch 대비 평균 +15pt. str_replace 대비는 평균 약 +3.4pt 수준이며 Haiku 4.5·Gemini 3 Flash +11.3, DeepSeek V3.2 -8.3, Grok 4 Fast -0.4, Qwen Turbo -1.7, GPT-5.2 Codex -0.4.
- 출력 토큰: Grok 4 Fast -61%(최선 사례). GPT-5.2 Codex +26%, DeepSeek V3.2 +20%.
- Claude Sonnet 4.5: replace 대비 +3.3, 토큰 -24%.

**한계**: 합성 과제, 단일 언어 생태계, 저자 자체 벤치, 입력 토큰·총비용 비교가 핵심 지표가 아님. 페이지 내부 수치 불일치(모델 수 "14/16", Grok의 +64.6 vs 61.6 차)가 있다고 요약 모델이 보고함 **[미확인: 원문 대조 필요]**.

그 밖에 글은 벤치 중 Google 계정이 비활성화된 사건과 Anthropic의 OpenCode 구독 차단을 언급한다(저자 진술).

## 3. 독립 검증과 반박

### Hashline
| 출처 | 내용 |
|---|---|
| https://aaroncql.com/writings/harness-problem (2026-06-09) | 12과제, 5모델, 모델·도구당 72회. `replace`가 전 모델 거의 100% 통과. hashline은 전체 벤치에서 **replace보다 싼 적이 없음(1.08~1.38배)**. 앵커 때문에 입력 토큰 증가. 편집 밀도가 높은 과제에서 GPT 5.5·Opus 4.8만 유리. 한계: 과제 12개, 저자 자체 하네스(Pim) |
| https://geometricagi.github.io/2026/04/02/ast-edits.html | Python 29과제, 4모델. S/R→hashline S/R: Haiku 4.5 62.1→65.5, o4-mini 75.9→75.9, GPT-5.4 96.6→**86.2**, Opus 4.6 100→**93.1**. "일관된 개선 없음". 해시를 잘못 베끼는 실패가 Opus 포함 전 모델에서 발생. 표본 작음 |
| https://news.ycombinator.com/item?id=46988596 | woah: 과장이며 실질 이득은 작음. Bolwin: 16개 중 8개에서 replace보다 못함. matheist: apply_patch에 제약 샘플링을 안 써 Codex에 불공정. ramraj07: 해시 접두가 모델 주의를 분산시킬 수 있음. jbellis(Brokk): 비슷한 실험에서 반대 결론. (스레드 뒷부분 67k자는 못 읽음) |
| https://github.com/izzzzzi/opencode-hashline/blob/main/README.en.md | 60 fixture: hashline 60/60, str_replace 58/60, apply_patch 60/60. 주석 오버헤드 **약 +40%**. 포트 제작자 자체 측정 |
| https://dev.to/alexchen31337/the-harness-problem-is-real-and-the-edit-tool-is-where-it-starts-nff | 검색 요약은 "언어별 재현 결과"가 있다고 했으나, 본문 확인 결과 **그런 수치 없음**. 재현 근거로 쓰지 말 것 |

### omp 이슈에서 본 실패 사례
- 약한 모델의 hashline 실패: https://github.com/can1357/oh-my-pi/issues/3772 , https://github.com/can1357/oh-my-pi/issues/9717 (스니펫) **[미확인]**
- https://github.com/can1357/oh-my-pi/issues/6671 : 편집 실패 후 셸로 우회해 파일 손상. 메인테이너 측은 셸 fallback이 원인이라 분석했으나 "reduced hashline failures for weak models" 커밋으로 종료 **[확인]**
- 다중 섹션 호출 중 하나가 거부되면 전체가 폐기되는데 응답은 그 섹션만 언급: https://github.com/can1357/oh-my-pi/issues/22968 **[미확인: 스니펫]**

### TTSR / Advisor / LSP / DAP
- TTSR: 효과를 측정한 독립 벤치를 **찾지 못함**. 정성 평가만 있다(HN pornel: advisor와 TTSR이 "work great", https://news.ycombinator.com/item?id=49926247 ).
- Advisor(매 턴 리뷰형): 독립 벤치 **찾지 못함**. 검색된 비용/성능 수치는 Anthropic의 온디맨드 advisor 패턴에 대한 2차 블로그라 대응되지 않는다.
- LSP: 진단/LSP의 효과를 직접 측정한 ablation **찾지 못함**. HN에 "성능 향상을 못 느꼈다", "Pyright 진단이 작업을 방해했다"는 의견(https://news.ycombinator.com/item?id=48978669 ) **[미확인: 스니펫]**
- DAP: 디버깅이 에이전트 성과를 높인다는 연구 **찾지 못함**. 비교 하네스를 둔 저장소는 있음(https://glama.ai/mcp/servers/SLP-DEV1/qwen-dap-mcp) **[미확인: 결과 안 봄]**

## 4. 최근 변경 이력 (중요)

출처: https://raw.githubusercontent.com/can1357/oh-my-pi/main/packages/coding-agent/CHANGELOG.md (최신 19.7.1, 2026-12-17) **[확인]**

| 버전(날짜) | 내용 |
|---|---|
| 19.7.0 (12-15) | `sloppy`의 알 수 없는 `@@:` 헤더 거부, 퍼지 매칭 강화(부분 적용은 오류), LSP 루트를 linked worktree에 맞춤 |
| 19.6.0 (12-12) | TTSR 재시도 지연 중 abort 플래그 버그 수정, `read`의 `rev` 제거 |
| **19.5.0 (12-11)** | **기본 편집 모드가 `sloppy`로 변경** (`@@:open path`, `@@:find` + `@@:rep`/`@@:repn`) |
| 19.5.1 (12-11) | hashline 오류에 재시도용 주변 줄 표시, 비인터럽트 규칙이 재시도 호출에도 발동 |
| 19.4.x (12-01~09) | advisor 컨텍스트 창 유지, TTSR이 배치 편집의 치환 텍스트를 검사, TTSR 스트리밍 중 TUI 멈춤 수정, stale hashline 안내 개선 |

- https://omp.sh/docs/editing 은 아직 `hashline`이 기본이라고 적혀 있어 **낡았다**. 저장소의 https://github.com/can1357/oh-my-pi/blob/main/docs/tools/edit.md 는 `sloppy`가 기본.
- `hashline`을 설정해도 Kimi/MiMo/MiniMax/DeepSeek/StepFun/Codex Spark/GLM 5.3 Flash/Qwen 3.8은 `replace`로 자동 전환한다: https://github.com/can1357/oh-my-pi/blob/main/packages/coding-agent/src/utils/edit-mode.ts **[확인]**
- 현행 hashline은 블로그의 "줄마다 2~3자 해시"가 아니라 `[PATH#TAG]`(파일 스냅샷 4자리 태그) + 줄 번호 방식이다(위 edit.md) **[확인]**. 블로그 수치는 현행 구현에 그대로 적용되지 않는다. `sloppy`의 공개 벤치는 찾지 못함.

## 5. 기능 동작 요약 (이식 명세용)

**TTSR** (https://omp.sh/docs/ttsr) **[확인]**
- 트리거 3종: `condition`(스트림 중 정규식, 인터럽트 가능), `astCondition`(완료된 edit/write를 실행 전에 ast-grep 검사, 차단), `question`(출력 후 judge 모델, 인터럽트 없음).
- `scope`: text / thinking / tool / tool:<name>(<glob>). `interruptMode`: always(기본)/prose-only/tool-only/never. `repeatMode`: once(기본)/after-gap/always.
- 인터럽트된 부분 출력은 기본 폐기(`contextMode: discard`).

**Advisor** (https://omp.sh/docs/advisor) **[확인]**
- 기본 off. 두 번째 모델이 매 스텝 리뷰. 심각도 nit/concern/blocker, `immuneTurns` 3, 리뷰당 노트 최대 4, `WATCHDOG.md`로 우선순위 지정, 기본 읽기 전용. 별도 과금이며 다른 벤더면 코드가 두 곳에 전송된다.

**LSP/DAP** (https://omp.sh/docs/code-intelligence) **[확인]**
- 서버/어댑터를 설치해 주지 않는다. write 후 진단은 기본 on, edit 후 진단은 기본 off라고 문서에 적혀 있다. 디버그 세션은 동시 1개.

## 6. 사용자 평가와 비판

- HN "So, how are people actually using Pi?" https://news.ycombinator.com/item?id=49926247 **[확인]**
  - 긍정: winfred-zz, CharlesW(설치 즉시 사용), rpdillon("pi가 Emacs라면 omp는 VSCode"), pornel(advisor·TTSR이 잔소리 부담을 자동화).
  - 부정: mcast("Pi보다 토큰을 훨씬 많이 소모"), razster("시작만 해도 토큰 6%").
- https://news.ycombinator.com/item?id=47143754 : "20만 줄 넘는 추가 코드는 Pi 철학에 반한다" **[미확인: 스니펫]**
- https://akitaonrails.com/en/2026/05/25/first-impressions-using-oh-my-pi-and-opencode/ **[확인]**: 통합 read, AST 도구, 강한 도구 라우팅은 장점. 기본이 너무 장황하고 설정이 많으며 도구를 과하게 쓴다. 작은 수정에 영어 본문 전체를 재번역한 사례(1건 일화).
- https://composio.dev/content/pi-vs-omp **[확인, 벤더 벤치]**: DeepSeek V4 Flash 30과제에서 Pi 20/30 vs omp 17/30, 작업당 토큰 55.9만 vs 74.2만, 총비용 $0.56 vs $1.75. 다만 omp는 8개 하네스 중 2위(Claude Code·OpenCode보다 위). Pi와 omp의 API 프로바이더·추론 강도가 달라 비용 비교는 조건부.
- Reddit 스레드는 검색으로 찾지 못함 **[미확인]**.

## 7. 기존 포트

별 수·마지막 push는 GitHub API 조회(2026-12-17).

| 대상 | 저장소 | 내용 |
|---|---|---|
| OpenCode | https://github.com/code-yeongyu/oh-my-openagent (구 oh-my-opencode, 별 71.6k) | `hashline_edit`는 **기본 off**, LSP는 내장 MCP, `.claude/rules` 주입(https://github.com/code-yeongyu/oh-my-openagent/blob/dev/docs/reference/features.md). **라이선스 Sustainable Use License**: 코드 복사 전 확인 필수. 포매터 미동작 이슈 https://github.com/code-yeongyu/oh-my-openagent/issues/2117 (수정 여부 미확인, "기본 on"이라는 검색 요약은 현 문서와 다름) |
| OpenCode | https://github.com/izzzzzi/opencode-hashline (39, 07-12) | 훅 4개 + `hashline_edit` 도구 |
| OpenCode | https://github.com/debugtalk/opencode-hashline (1, 06-29) | omp hashline 엔진 어댑터, 내장 edit 대체 |
| OpenCode | https://github.com/mrmm-labs/opencode-omp (0, 11-21) | hashline + snapcompact |
| OpenCode | https://github.com/tianhuil/opencode-hashlines (2, 02-19) | 사실상 방치 |
| Claude Code 등 MCP | https://github.com/quangdang46/hashline (41, 12-11) | 해시 앵커 편집 MCP, OpenCode 플러그인 포함 |
| Claude Code TTSR | https://github.com/chrisvaillancourt/claude-stream-rules (0, 10-27) | mod API로 도구 호출 거부 + 답변 중단 후 교정 턴. 롤백 불가, AST 미지원, 보안 경계 아님 |
| Claude Code TTSR | https://github.com/kzarzycki/claude-mods/tree/main/plugins/ttsr-rules (2, 12-17) | 규칙 위반 도구 호출 거부, question 규칙은 턴 후 판정 |
| Claude Code TTSR+advisor | https://github.com/dgsantana/claude-mods (0, 10-31) | Edit/Write 검사(산문·thinking scope 불가) |
| OpenCode advisor | https://github.com/yuk1ty/oc-advisor (6, 07-13) | `/advisor` 제공. 매 턴 자동 리뷰인지 **미확인** |
| pi advisor | https://pi.dev/packages/pi-omplike-advisor | 공개 확장 API만으로 만든 omp advisor 포트(설계 참고) |
| DAP MCP | https://github.com/debugmcp/mcp-debugger , https://github.com/Govinda-Fichtner/debugger-mcp | 플랫폼 무관 |

OpenCode 전용 TTSR 플러그인은 **찾지 못함**(없다는 증명은 아님). Maestro 앱의 PR은 앱 내 통합이다: https://github.com/RunMaestro/Maestro/pull/1273 .

## 8. 네이티브 기능과의 중복

### Claude Code
- **LSP: 중복.** 공식 code intelligence 플러그인이 편집 후 진단 + 읽기 전용 `LSP` 탐색 도구를 제공(13개 언어). 클라우드 세션에서는 동작 안 함. https://code.claude.com/docs/en/plugins/code-intelligence . 자체 `.lsp.json`도 가능: https://code.claude.com/docs/en/plugins-reference
- **Advisor: 대부분 중복.** `/advisor`(실험적), Claude가 호출 시점을 결정, 전체 트랜스크립트 전달, Bedrock 등 미지원. https://code.claude.com/docs/en/advisor . omp처럼 상시 리뷰·심각도 인터럽트는 아니다.
- **TTSR: 네이티브 없음.** 기능 요청 https://github.com/anthropics/claude-code/issues/115225 (backlog). PreToolUse 훅으로 도구 호출 차단은 가능, 일반 훅으로 생성 중 중단은 불가(이슈 주장). mod API로 턴 취소는 포트가 구현함.
- **편집:** str_replace 계열(블로그 서술).
- **DAP:** 네이티브 디버거는 문서에서 확인 못 함 **[미확인]**.

### OpenCode
- **LSP: 대체로 중복.** 현행 문서상 **기본 비활성**(https://opencode.ai/docs/lsp/), 켜면 진단을 피드백으로 사용. 탐색 `lsp` 도구는 v1 문서에서 실험적(`OPENCODE_EXPERIMENTAL_LSP_TOOL=true`, rename 없음): https://opencode.ai/v1/docs/tools/
- **편집:** `edit`(정확 일치 치환) + GPT 계열용 `patch`: https://opencode.ai/docs/tools/
- **플러그인 능력** (https://opencode.ai/docs/build/plugins/server): 같은 이름 등록으로 도구 덮어쓰기, `execute.before/after` 훅, 이벤트 구독, `ctx.session.interrupt`. **스트리밍 델타 이벤트는 문서에 없음** → 스트림 중 TTSR 가능 여부는 **[미확인, 스파이크 필요]**.
- **API 버전 주의:** 위는 신형 `ctx.*` API 문서다. `@opencode-ai/plugin` v1 훅(`tool.execute.before` 등)과 형태가 다르므로 대상 버전을 먼저 확정해야 한다.

### Cline
- SDK 플러그인: `beforeTool`에서 `{skip:true, reason}` 차단, 입력/결과 교체, `onEvent`. 스트리밍은 문서에 없음: https://docs.cline.bot/sdk/plugins.md
- 규칙 파일(`.clinerules`): https://docs.cline.bot/core-workflows/using-commands
- LSP/advisor 네이티브 여부는 확인 못 함 **[미확인]**.

## 9. 권장 순서

1. **규칙 엔진(도구 호출 전 검사)**: 정규식(+필요 시 ast-grep) 조건, `tool:<name>(<glob>)` scope, repeat once/after-gap. 세 플랫폼 모두의 차단 훅으로 구현 가능하고 순수 코어 로직을 공유할 수 있다. 스트림 중단은 플랫폼별 스파이크 후 결정.
2. **Advisor (OpenCode/Cline 한정)**: 턴 종료 시 1회 리뷰부터. 매 스텝 리뷰는 비용 근거가 생긴 뒤.
3. **Hashline 보류**: 필요하다는 증거는 대상 모델에서의 편집 실패율이다. 먼저 실패율을 측정하고, 높으면 기존 포트를 A/B 테스트.
4. **LSP/DAP**: 구현하지 말고 네이티브 설정과 기존 MCP 서버 안내.

## 10. 확인하지 못한 것
- Reddit 평가, OpenCode/Cline의 스트리밍 델타 훅, `sloppy` 벤치마크, 블로그 표의 열 대응과 내부 불일치, HN 긴 스레드의 뒷부분, 이슈 #3772/#9717/#22968 본문.
- HN 댓글 날짜는 상대 표기("75일 전")만 제공되어 절대 날짜 불명.
