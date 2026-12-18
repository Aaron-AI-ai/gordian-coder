# oh-my-pi 하네스 동작 분석: gordian-coder에 흡수할 것

- 대상: /Users/koscom/workspace/oh-my-pi (HEAD 745aa29ba5). 수정 없음.
- 경로 표기: `CA/` = packages/coding-agent/src, `AG/` = packages/agent/src, `AI/` = packages/ai/src. 비교 대상 gordian 경로는 `.claude/worktrees/omp-absorb/src/`.
- 플랫폼 표기: OC = OpenCode 플러그인 훅(SDK 타입 `Hooks` 확인), CC = Claude Code 훅(문서 확인), CL = Cline 훅.
- 비용: S = 반나절 이내(수십 줄), M = 1~3일, L = 1주 이상 또는 플러그인으로 불가. 가치는 DeepSeek 류 모델 기준.
- 확인 수준: 핵심 로직은 구현을 직접 읽음. mnemopi/hindsight 내부, autoresearch 실험 도구, advisor runtime, isolation 병합 본문은 구조와 상수만 확인. gordian의 Pi 어댑터는 이 워크트리에 없어 비교하지 않음. 훅 동작의 실환경 검증은 하지 않음.

## 0. 전제: gordian의 현재 상태

| 영역 | gordian에 이미 있는 것 |
|---|---|
| 반복 호출 | `adapters/opencode/repeat-guard.ts`: 동일 호출 3회 출력 억제, 6회 탐색 봉인, A-B-A-B 감지. `core/guard.ts`: 중복 2회, 연속 miss 4회, 탐색 예산 |
| 중단 복구 | `adapters/opencode/workflow-module.ts:160-240`: idle 자동 재개(3회), 동일 거절 반복 시 abort 후 1회 재주입. review idle watchdog(`review/index.ts:462`) |
| 텍스트로 출력된 도구 호출 | `adapters/opencode/abort.ts:13` 정규식 감지 |
| 계획 승인/쓰기 차단 | `core/plan-gate.ts` |
| 컨텍스트 압축 | `experimental.session.compacting`, `experimental.chat.messages.transform` 사용 없음 |
| CC | MCP 서버만 있음(저장소에 hooks.json/plugin.json 없음). CC 훅 기능은 플러그인 패키징부터 필요 |

### 플랫폼별 훅 능력

| 필요 능력 | OC | CC | CL |
|---|---|---|---|
| 도구 실행 전 차단 | `tool.execute.before` throw | PreToolUse `permissionDecision: deny` | PreToolUse `cancel` |
| 인자 수정 | `output.args` 변경(제자리 변경 권장, 실검증 필요) | PreToolUse `updatedInput` | 확인 안 함(gordian 출력 타입엔 없음) |
| 결과 수정/덧붙이기 | `tool.execute.after` | PostToolUse `updatedToolOutput` / `additionalContext` | `contextModification` |
| 턴 종료 후 이어가기 | `event: session.idle` + `session.promptAsync` | Stop `decision: block` + `reason` (`stop_hook_active`, `last_assistant_message`) | TaskComplete 훅만. 강제 지속은 확인 안 됨 |
| 히스토리 재작성 | `experimental.chat.messages.transform` | 없음 | 없음 |
| 압축 개입 | `experimental.session.compacting` | PreCompact, SessionStart(compact) `additionalContext` | PreCompact |
| 스트림 중간 개입 | **없음** (`experimental.text.complete`는 완료 후) | **없음** (MessageDisplay는 표시 전용) | 없음 |

결론: 스트림 단위 기능(TTSR 중단, thinking 루프 가드, 입력 루프 감지)은 플러그인으로 못 옮긴다. 도구 경계와 턴 경계 기능은 거의 다 옮길 수 있다.

---

## 1. TTSR(스트림 규칙)과 rulebook/context file

**파일**
- `CA/capability/rule.ts:51` `Rule`, `:266` `parseRuleConditionAndScope`, `:370` `compileRuleCondition`
- `CA/capability/rule-buckets.ts:54` `bucketRules`
- `CA/export/ttsr.ts:570` `TtsrManager`, `:597` `#canTrigger`, `:1050` `#matchBuffer`
- `CA/session/ttsr-coordinator.ts:183` `checkMessageUpdate`, `:238` `beforeToolCall`, `:373` `afterToolCall`, `:798` `#handleMatches`

**메커니즘**
- frontmatter: `condition`(정규식), `astCondition`(AST 패턴), `question`(판정 모델), `scope`(`tool:write(*.java)` 등), `interruptMode`, `repeatMode`(once/after-gap/always), `agents`.
- 분류 순서: disabled 제거 → agents 필터 → 조건 있으면 TTSR → `alwaysApply`는 본문 전체 주입 → `description`만 있으면 rulebook(목록만 노출, 필요 시 읽음).
- 텍스트/thinking/도구 인자 델타를 버퍼에 쌓아 매칭. 매칭되면 생성 abort, 부분 출력 폐기(`contextMode: discard`), 규칙 본문을 `<system-interrupt>`로 주입하고 재시도.
- 비차단 모드: 도구는 실행하고 그 도구 결과에 `<system-reminder>`를 붙임(`afterToolCall`).
- 기본값: interrupt always, repeat once, gap 10.

**이식**
- 스트림 중단은 불가. 도구 인자 매칭은 가능: OC `tool.execute.before`에서 write/edit 내용에 조건 검사 → 첫 위반은 규칙 본문을 담아 throw, 같은 규칙은 다시 막지 않음(repeat once). 또는 after에서 리마인더만 덧붙임. CC는 PreToolUse deny, CL은 cancel. 세 플랫폼 모두 가능.
- 텍스트 규칙은 턴 종료 후 검사로만 근사(가치 낮음).
- 비용 S~M (조건 로더 + scope glob + 1회 차단 상태). **가치 높음.** "모델이 규칙을 안 읽는다"를 "어기는 순간 그 규칙만 준다"로 바꾼다. 시스템 프롬프트 토큰도 늘지 않는다. fico 프레임워크 KB(`core/kb/framework-kb.ts`)의 문서에 `condition` frontmatter를 더하면 재사용 가능. import 없는 위반(기존 미탐 케이스)은 정규식 조건으로 잡을 수 있다.
- 한계: 정규식은 주석/문자열도 잡는다. 첫 위반만 차단하면 오탐 비용이 1턴으로 제한된다.

**context file**: `CA/capability/context-file.ts:41` depth당 1개 dedup, `CA/system-prompt.ts:344` `dedupeContainedContextFiles`, `:375` `loadProjectContextFiles`(@import 확장). 호스트가 이미 처리하므로 흡수하지 않는다.

---

## 2. Advisor / Watchdog

**파일**: `CA/advisor/watchdog.ts:66,140`, `advise-tool.ts:16,118`, `emission-guard.ts:52,164,279`, `loop-guard.ts`, `runtime.ts`(2056줄)

**메커니즘**
- 두 번째 모델이 턴 단위 델타를 읽고 `advise(note, severity: nit|concern|blocker)`만 호출. nit은 다음 경계에 끼워 넣고, concern/blocker는 진행 중 턴을 steer.
- 방출 가드: 잡음 문구("lgtm", "no issues", "continue" 등) 제거, 정규화 텍스트 dedup, 업데이트당 4개 예산(blocker 무제한), 심각도 상승만 재방출.
- WATCHDOG.md를 상위 디렉터리까지 모아 advisor 프롬프트에만 주입. 자체 루프 가드(1회 교정 후 abort).

**이식**: OC에서 `session.idle`/`tool.execute.after`를 받아 별도 세션을 띄우고 `promptAsync`로 조언 주입은 가능. 진행 중 steer와 프롬프트 캐시 공유는 불가. CC는 Stop 훅에 `type: prompt/agent` 훅을 걸어 근사할 수 있으나 이번에 문서 확인은 안 함.
비용 M~L. **가치 낮음~중.** 모델 비용이 두 배이고, 약한 모델이 조언자면 잡음이 된다. gordian의 f-review judge가 같은 역할을 이미 한다. 가져올 것은 방출 가드(잡음 문구, dedup, 예산)뿐이며 judge/리뷰 finding 후처리에 S 비용으로 적용 가능.

---

## 3. 서브에이전트 오케스트레이션

**파일**: `CA/task/yield-driver.ts:14,17,70`, `CA/tools/yield.ts:112,182,333,341,343,674`, `CA/tools/output-schema-validator.ts`, `CA/task/executor.ts:238,279,857,895`, `CA/task/isolation-runner.ts:122,154,502,820`

**메커니즘**
- 구조화 출력은 `yield` 도구로만 제출. JTD/JSON Schema 검증 실패는 **전체 이슈 목록 + 남은 재시도 횟수**를 에러로 반환. 3회 후 permissive는 경고를 붙여 수용, strict는 `schema_violation` 실패.
- 약한 모델 보정: `data`가 JSON 문자열이면 파싱 후 재검증(`yield.ts:674`), `error: "none"/"n/a"/"unused"` 같은 채움값 무시(`:182`), 빈 제출 3회면 실패, 잘못된 root 필드는 이름을 열거해 거절, 깨진 JSON은 위치 힌트 제공.
- yield 없이 멈추면 리마인더 최대 3회. 마지막 회차는 `toolChoice`를 yield로 고정. 거절된 yield 6회 연속이면 중단.
- 요청 예산: scout 100 / 기본 200. 초과 시 마무리 안내, 1.5배에서 중단 후 강제 yield, 추가 5회 내 미제출이면 kill. 취소 시 마지막 텍스트 salvage.
- 진행률 probe(2,5,10,30,60분), `task.maxRuntimeMs`(기본 0=끔).
- 격리: worktree/CoW 복제 후 patch 또는 branch 병합, 실패 시 커밋 있는 브랜치 보존(`rescueTaskBranch`). 기본 off.

**이식**
- 제출 도구 보정(문자열 JSON 수용, 채움값 무시, 전체 이슈 + 남은 횟수, 상한 후 부분 수용): **gordian 자체 도구라서 세 플랫폼 모두 100% 가능. S. 가치 높음.** 메모리 색인의 보류 항목 "f-log observations 문자열", "재시도 상한"과 겹치는 것으로 보임. 단, gordian 제출 도구의 현재 보정 수준은 이번에 확인하지 않았으므로 착수 전 대조 필요.
- 리마인더 사다리: gordian idle 재개가 이미 근사. `toolChoice` 강제는 불가(훅에 없음).
- 서브에이전트 요청 예산/salvage: 호스트 `steps`와 gordian 탐색 예산이 있음. 추가 가치 낮음.
- 격리: git worktree 명령을 워크플로에 넣는 정도는 가능하나 호스트 서브에이전트의 cwd를 강제할 수 없음. 흡수하지 않음.

---

## 4. Plan mode / Approval mode

**파일**: `CA/tools/plan-mode-guard.ts:68`, `CA/plan-mode/approved-plan.ts`, `plan-protection.ts:26`, `CA/prompts/system/plan-mode-active.md`, `CA/tools/approval.ts:57,185,414`, `bash-approval-policy.ts`

**메커니즘**: 계획 모드는 작업 트리 쓰기를 도구 수준에서 거부(symlink/realpath까지 정규화, `local://` 샌드박스만 허용). 승인된 계획 파일의 read 결과는 압축에서 보호. 계획 프롬프트는 "구현자가 결정을 하나도 안 해도 되는 수준"을 요구. 승인 모드는 read/write/exec 3등급(always-ask, write, yolo). bash는 AST로 분해해 정책 적용.

**이식**: 쓰기 차단은 gordian `plan-gate`에 이미 있음. 남은 것:
- symlink/realpath 정규화: plan 경로 검사에 필요하면 S. 가치 낮음.
- 승인된 계획의 압축 보호: OC `session.compacting`의 `context`에 계획 파일 경로와 현재 단계를 추가. S. 가치 중.
- 승인 등급/bash AST 정책: 호스트 permission 기능과 중복. 흡수하지 않음.

---

## 5. Compaction / Handoff / Pruning

**파일**: `AG/compaction/compaction.ts:206,365,395`, `pruning.ts:118,121,292,452,537,679`, `shake.ts`, `tool-protection.ts`, `prompts/{compaction-summary,handoff-document}.md`, `CA/session/session-maintenance.ts`, `CA/session/compaction/registry.ts:116`

**메커니즘**
- 방식 순서: remote → snapcompact → handoff → spotlight → shake → smolscan → soft. 예약분 max(15%, 16384), 최근 20000 토큰 유지.
- LLM 호출 없는 정리: 같은 파일을 다시 읽으면 이전 read 결과를 `[Superseded by a newer read of this file]`로, 도구가 `useless`로 표시한 결과(매치 0건 등)는 `[Uneventful result elided]`로 치환. 50토큰 미만은 건너뜀. 프롬프트 캐시를 고려. 스킬 read, 계획 read, spill 복구 read는 보호.
- handoff 문서 고정 양식: Goal / Constraints / Progress(Done, In Progress, Pending) / Key Decisions / Critical Context / Next Steps. 후임에게 명령형으로 작성, handoff 자체는 진행 항목에 넣지 않음.

**이식**
- superseded read / 빈 결과 제거: OC `experimental.chat.messages.transform`에서 가능. CC/CL 불가. M. **가치 중~높음**(로컬/소형 컨텍스트 모델, f-log처럼 반복 읽기가 많은 흐름). 위험: experimental API, 캐시 무효화, 잘못 지우면 재읽기 루프. 워크플로 활성 세션에만 적용할 것.
- 압축 시 워크플로 상태 보존: OC `session.compacting`, CC SessionStart(compact). S. 가치 중. OC는 system.transform이 매 호출마다 stage guide를 다시 넣으므로 급하지 않고, 사용자 결정/제약 보존용으로 handoff 양식 항목을 `context`에 추가하면 충분.

---

## 6. Memory / learn / managed skills / autolearn

**파일**: `CA/memories/index.ts:352,435,578`, `CA/memory-backend/{types,redact}.ts`, `CA/hindsight/config.ts`, `CA/mnemopi/config.ts`, `CA/autolearn/controller.ts:49,90`, `managed-skills.ts:34,62`

**메커니즘**
- local: 2단계 파이프라인. 1단계는 세션 rollout별 JSON 추출, 2단계는 lease/heartbeat 아래 `MEMORY.md`, 요약, 스킬로 통합. 읽기 규칙: "메모리는 휴리스틱, 현재 저장소가 사실".
- mnemopi(로컬 임베딩 DB), hindsight(외부 서버): N턴마다 retain, 첫 턴 recall 주입.
- 저장 전 토큰/키 마스킹(`redact.ts`).
- autolearn: 턴의 도구 호출이 임계 이상이면(옵션) 별도 캡처 턴으로 `learn`/`manage_skill`만 허용. abort/계획/goal 턴 제외. 스킬명 정규식, 설명의 태그/백틱 제거(저장형 프롬프트 주입 방지).

**이식**: OC/CC 모두 `session.idle`/Stop + 커스텀 도구로 재현 가능. M~L. **가치 낮음.** CC에는 자체 메모리와 skills가 있고, 약한 모델이 자동 작성한 스킬은 오염원이 된다. 가져올 것은 "저장 전 비밀 마스킹"(gordian이 로그 분석 산출물을 디스크에 남기므로 S, 가치 중)과 "메모리 vs 저장소" 우선순위 문구.

---

## 7. Hooks / Extensions

**파일**: `CA/extensibility/extensions/types.ts:1299`(registerTool), `:2233-2304`(이벤트 약 50종), `CA/capability/hook.ts`

gordian에 영향 있는 것: `tool_call`, `context`, `before_provider_request`, `session_stop`(결과로 지속 가능), `message_update`, `assistant_message`, `session.compacting`, `before_subagent_spawn`. 흡수할 기능이 아니라 Pi 어댑터가 omp를 대상으로 삼을 경우의 확장 지점이다. upstream pi와의 호환 여부는 확인하지 않음.

## 8. Autoresearch

**파일**: `CA/autoresearch/index.ts:126,248,282`, `storage.ts`, `git.ts`

`autoresearch/*` 브랜치에서 init/run/log 실험 도구, SQLite에 지표 기록, keep/discard, 범위 이탈 표시, `agent_end`에서 미기록 run이 있으면 자동 재개. 플러그인으로 가능(M)하나 gordian 워크플로와 무관. **흡수하지 않음.** 다만 "결과를 기록하기 전에는 끝낼 수 없음" 패턴은 idle 재개에 이미 있다. f-unit-test의 PIT 점수 반복 개선에 나중에 참고할 수 있다.

---

## 9. 루프 / 정지 / 빈 응답 복구

### 9.1 빈 응답, 예고 후 정지, 깨진 함수 호출, 스트림 끊김
**파일**: `CA/session/turn-recovery.ts:136,896,957,1375,1473`, `unexpected-stop-classifier.ts`, `prompts/system/{empty-stop-retry,unexpected-stop-retry,malformed-function-call-retry}.md`, `CA/prompts/judge/unexpected-stop.json`, `AI/utils/empty-completion-retry.ts`(2회)

- 빈 stop: 해당 턴을 히스토리에서 **삭제**하고 developer 리마인더 + continue, 3회.
- unexpected stop: 기본 `mechanical`(thinking만 있고 끝난 턴을 재시도). `smart`는 판정 모델이 "지금 하겠다고 말하고 끝냈나"를 yes/no. 3회. 넛지 뒤의 텍스트 응답은 최종 답으로 인정(무한 넛지 방지).
- malformed function call 3회, 본문 출력 후 끊김은 "이어서" 주입 3회.

**이식**: OC `session.idle`에서 마지막 assistant parts 검사(빈 응답 / thinking만 / 예고 문장) → `promptAsync`. CC는 Stop `decision: block`. 히스토리 삭제는 OC transform으로만 근사. S~M. **가치 높음**: 현재 gordian은 stage workflow와 review에서만 재개한다. f-git-workflow 밖의 일반 세션까지 넓힐지는 선택 사항이고, 우선은 워크플로 안에서 "빈 응답이면 진행 없음 판정을 면제"하는 것이 안전하다(현재 `st.resumes > 0 && !st.progressed`면 빈 응답 1회에 포기). ESC 판정과 상한은 기존 것 재사용.

### 9.2 DeepSeek 도구 마크업 누출 (작고 확실)
**파일**: `AI/utils/dsml-leak.ts:107,120,153`, `stream-markup-healing.ts`, `AG/agent-loop.ts:3221`
- 본문에 새어 나온 DSML과 V3 template 토큰(`<｜tool▁calls▁begin｜>`)을 코드 인용은 보존하고 제거, 모델에게 호출 실패를 알림. 정상 파싱 호출의 **문자열 인자 끝에 붙은** `</｜DSML｜parameter>...`는 잘라냄(뒤에 따옴표가 없을 때만).

**이식**
- 인자 절단: OC `tool.execute.before` / CC `updatedInput`. S(약 15줄). **가치 높음**(bash 명령, 파일 경로, Java 소스에 쓰레기가 섞이는 것을 막음).
- 감지 정규식 확장: `abort.ts`의 `PRINTED_TOOL_CALL`은 `<｜DSML｜`만 봄. V3 토큰, `<｜｜DSML`/공백 변형이 빠짐. S(1줄).

### 9.3 도구 호출 루프(doom loop)
**파일**: `AI/utils/tool-call-loop-guard.ts:130,160`, `CA/session/tool-call-loop-redirect.ts`, `stream-guards.ts`, `prompts/system/{,unresolved-}tool-call-loop-redirect.md`
- 연속 턴의 호출 집합 해시(키 정렬, intent 필드 제외) 5회 → 리다이렉트 주입(도구명, 인자 요약, 마지막 결과 200자 포함). assistant 텍스트까지 같으면 숫자만 다른 호출도 반복으로 봄(경로/offset/page 키는 예외). 존재하지 않는 도구만 부른 턴의 연속도 별도 감지.

**이식**: gordian이 읽기 전용 도구는 이미 더 강함(3회, 교차 루프). 빈 곳은 **bash/edit의 동일 실패 반복**: 억제하지 말고 after에서 리다이렉트 문구만 덧붙인다. 리다이렉트에 "마지막 결과 요약"을 넣는 것도 가져올 만함. S. 가치 중. 없는 도구 호출은 OC 훅이 발화하지 않을 수 있어 idle에서만 확인 가능(미검증).

### 9.4 Thinking 루프 / 입력 루프 / 스트림 정지
**파일**: `AI/utils/thinking-loop.ts:211,543`, `tool-input-loop.ts:37`, `idle-iterator.ts:5-6`(idle/첫 이벤트 900초)
- 바이트 반복, 문단 trigram Jaccard 0.8, 저신규어휘 8문단 연속. DeepSeek/Gemini/Grok은 semantic 적용. 중단 후 루프 전 내용을 살려 이어 요청. CJK는 문자 bigram.
- **플러그인 불가**(스트림 개입 없음). OC에서 `message.part.updated` 이벤트로 감시 후 `session.abort` + 재주입은 이론상 가능하나 검증 필요, M, 가치 중. 호스트/프록시 몫으로 두는 것을 권장. 샘플링 조정은 OC `chat.params`로 가능(S, 효과 미검증).

---

## 10. 기타 신뢰성 기능

| 기능 | 파일 | 메커니즘 | 이식 | 비용/가치 |
|---|---|---|---|---|
| bash 인터셉터 | `CA/tools/bash-interceptor.ts:37,71`, `CA/exec/settings.ts:37` | `cat/grep/sed` 류를 차단하고 전용 도구를 안내. 파이프 stdin 단계는 제외 | 세 플랫폼 before 훅 | S / **높음**: 현재 repeat-guard는 bash를 탐색 예산에서 제외하므로 review/f-log 중 bash가 예산 우회 통로. 활성 워크플로 세션에만 적용 |
| 도구 인자 coercion | `AI/utils/validation.ts:152,362,449,708`, `AG/tool-arguments.ts` | 문자열→숫자/불리언/배열, 깨진 JSON 치유, 선택 필드 null 제거, lenient 도구 | gordian 자체 zod 도구에 `z.preprocess` (호스트 내장 도구는 호스트 몫) | S / **높음** |
| Todo 완료 리마인더 | `CA/session/todo-tracker.ts:24,258` | 미완료 todo 있는데 정지하면 최대 3회 상기. 진전 없으면 침묵. 사용자에게 질문 중이면 생략. 변경성 호출 12회마다 중간 넛지 | OC `client.session.todo` + idle, CC Stop | S / 중. stage workflow가 이미 상당 부분 대체. "사용자 질문 대기면 생략" 판정은 참고 |
| 편집 후 파스 자동 복구 | `CA/edit/auto-repair.ts:32,36,285,348` | 편집으로 파싱이 깨지면 원인 hunk(≤150줄)만 작은 모델이 수리, 2회, 단순 revert 거부 | after에서 문법 검사 후 **경고만** 덧붙이는 축소판 | M / 중. Java 파서 의존성 필요. 자동 수리는 하지 않기를 권장 |
| 판정 기반 도구 인터셉터 | `CA/tools/tool-interceptor.ts` | 정규식 prefilter 후 판정 모델 yes/no, fail-open | 가능하나 별도 모델 호출 필요 | M / 낮음 |
| precise 모드 | `turn-recovery.ts` `#handlePreciseModeStop`, `judge/precise-stop.json` | 사용자의 다음 요청을 예측해 "모서리를 잘랐는지" 판정 후 자동 지속 | 판정 모델 필요 | M / 낮음 |
| checkpoint/rewind, seen-line 편집 가드 | `CA/tools/checkpoint.ts`, `CA/edit/store.ts`, `read.ts:3675` | 탐색 결과만 남기고 되감기 / 읽지 않은 줄 편집 거부 | 하네스 필요 | L / 불가 |
| cleanse | `CA/cleanse/loop.ts:71` | 린터 진단을 파일 소유권별 서브에이전트에 분배, 마지막에 재검증 | 워크플로로 재현 가능 | M / 낮음~중 (컴파일 에러 일괄 수정 명령을 만든다면 참고) |

---

## 11. 추천 순서

| 순위 | 항목 | 플랫폼 | 비용 | 가치 |
|---|---|---|---|---|
| 1 | 제출 도구 인자 보정 + 상한 후 부분 수용 (3, 10) | OC/CC/CL(MCP 포함) | S | 높음 |
| 2 | DeepSeek 누출: 인자 절단 + 감지 정규식 확장 (9.2) | OC/CC | S | 높음 |
| 3 | 워크플로 중 bash 읽기 명령 차단 (10) | OC/CC/CL | S | 높음 |
| 4 | 쓰기 시점 KB 규칙 검사, 규칙당 1회 차단 (1) | OC/CC/CL | S~M | 높음 |
| 5 | 빈 응답/thinking만 있는 정지 복구를 idle 재개에 추가 (9.1) | OC (CC는 Stop 훅) | S | 높음 |
| 6 | bash/edit 반복 실패 리다이렉트 (9.3) | OC/CC | S | 중 |
| 7 | 압축 시 워크플로 상태/제약 보존 (4, 5) | OC/CC | S | 중 |
| 8 | superseded read/빈 결과 제거 (5) | OC만 | M | 중~높음, 실험적 |

흡수하지 않음: 스트림 TTSR 중단, thinking/입력 루프 가드, 격리/병합, 승인 모드, 메모리 백엔드, autolearn, autoresearch, hashline 편집, advisor 전체.

착수 전 검증할 것
1. OC에서 `tool.execute.before`의 인자 제자리 변경이 내장 도구와 MCP 도구에 반영되는지.
2. 빈 응답 턴에서 `session.idle`이 정상 발화하는지.
3. `messages.transform`의 결과가 실제 요청에 반영되는지(8번, 보류 중인 steps 방어 B안과 같은 전제).
4. CC 기능은 hooks.json을 포함한 플러그인 패키징이 선행되어야 함.
