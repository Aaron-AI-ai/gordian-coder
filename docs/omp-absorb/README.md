# oh-my-pi → gordian-coder 흡수 검토 (2026-12-17)

대상: oh-my-pi `745aa29ba5`, gordian-coder `945d1ec` (0.2.9)

## 결론

- **도구는 가져오지 않는다.** read/edit/grep/bash/task/LSP 는 호스트와 겹친다. hashline 편집은 omp 가 2026-12-11 에 기본값에서 내렸고, 독립 측정의 이득도 일정하지 않다.
- **가져올 것은 "약한 모델이 틀리지 않게 막는 장치"와 "리뷰 판단 기준"이다.** 대부분 gordian 의 자체 도구와 프롬프트 안에서 구현된다.
- **첫 작업 묶음은 1~3번**을 권한다. 범위가 작고, 호스트 훅의 추가 검증이 필요 없다.

## 우선순위

비용은 작음(한 모듈) / 중간(새 도구·상태·테스트) 이다. "확인"은 gordian 소스에서 직접 대조한 것이다.

| # | 항목 | 지금 gordian | 넣을 곳 | 비용 |
|---|---|---|---|---|
| 1 | 제출 도구 보정 | zod 오류 메시지만 반환, 문자열 JSON 복구 없음 (확인) | 모든 submit 도구 | 작음 |
| 2 | 리뷰 판단 기준 | cross-boundary·"이번 변경이 만든 문제" 기준 없음 (확인) | f-reviewer 프롬프트 | 작음 |
| 3 | 생성 파일 기본 제외 | dot 경로와 `.class` 만 제외 (확인) | `core/review/pipeline/context.ts` | 작음 |
| 4 | DeepSeek 마크업 누출 대응 | 감지 정규식에 V3 토큰 없음 (확인), 인자 절단 없음 | `opencode/abort.ts`, `tool.execute.before` | 작음 |
| 5 | 작성 시점 규칙 검사 (TTSR 축소판) | 위반은 사후 리뷰에서만 잡힘 | write/edit 훅 + KB frontmatter | 중간 |
| 6 | 빈 응답·thinking 만 남긴 정지 복구 | 진전 없으면 재개 포기 | idle 자동 재개 | 작음 |
| 7 | 충돌 ID + `@ours/@theirs/@base` 치환 | 모델이 직접 edit 로 마커 제거 (확인) | f-git-workflow | 중간 |
| 8 | Java 파싱 회귀 경고 | 생성 워크플로만 구조 검사 | `tool.execute.after` (`java-parser`) | 중간 |

### 1. 제출 도구 보정
omp `tools/yield.ts:333,674,692` · `task/repair-args.ts:38`
- 검증 실패 시 **전체 이슈 목록 + 남은 재시도 횟수**를 돌려준다.
- 문자열로 이중 인코딩된 JSON 은 한 번 파싱해 받는다. `"none"`, `"n/a"` 같은 채움값은 무시한다.
- 상한에 닿으면 부분 결과로 확정한다.
- 공용 함수 하나로 두고 명령어별로 복사하지 않는다.

### 2. 리뷰 판단 기준
omp `prompts/agents/reviewer.md:68-90`
- cross-boundary: 새 enum 값·이벤트·메시지 타입이 생기면 diff 밖의 소비 측 `switch`/handler 를 읽고 누락을 확인한다.
- 보고 조건: 영향이 입증되고, 고칠 수 있고, 의도가 아니고, **이번 변경이 만든 문제**여야 한다.
- P0~P3·confidence·머지 판정은 리포트 스키마 변경이라 뒤로 미룬다.
- 효과는 기존 f-review 평가 케이스로 전후를 비교한다.

### 3. 생성 파일 기본 제외
omp `extensibility/custom-commands/bundled/review/diff.ts:20`
- lock, minified, `build/generated`, vendor 등을 기본 제외하고 **제외 사실을 리포트에 남긴다.**
- 현재도 `exclude` 설정으로는 가능하다. 기본값이 없을 뿐이다.

### 4. DeepSeek 마크업 누출
omp `packages/ai/src/utils/dsml-leak.ts:107-153`
- 문자열 인자 끝에 붙은 `</｜DSML｜…>` 를 잘라낸다.
- `abort.ts:11` 정규식에 V3 토큰(`<｜tool▁calls▁begin｜>`)과 변형을 추가한다.
- 선행 확인: OpenCode 에서 `tool.execute.before` 의 인자 수정이 실제 실행에 반영되는지.

### 5. 작성 시점 규칙 검사
omp `export/ttsr.ts`, `capability/rule.ts:51,266`
- omp 는 생성 스트림을 끊는다. 플러그인에서는 불가하므로 **write/edit 직전에 내용을 검사해 규칙당 1회만 차단**하고 그 규칙 본문을 돌려준다.
- KB 문서에 `condition`(정규식) frontmatter 를 추가하면 기존 자산을 쓸 수 있다. import 단서가 없어 놓치던 위반(기존 미탐)도 잡힌다.
- 정규식은 주석·문자열도 잡는다. 1회 차단이라 오탐 비용은 1턴이다.
- 효과를 잰 독립 벤치는 찾지 못했다. 효과는 직접 측정해야 한다.
- 참고 포트(Claude Code): `kzarzycki/claude-mods` ttsr-rules, `chrisvaillancourt/claude-stream-rules`.

### 6. 정지 복구
omp `session/turn-recovery.ts:896-1475`
- 빈 응답이나 thinking 만 남긴 턴은 "진전 없음" 포기 조건에서 제외하고 재개한다. ESC 판정과 횟수 상한은 그대로 둔다.

### 7. 충돌 치환
omp `tools/conflict-detect.ts:42,181,508,570,714`
- 플러그인이 충돌마다 ID 를 붙이고 모델은 ID 별 해결안만 낸다. `@ours` 같은 토큰은 플러그인이 원문으로 확장한다.
- 모델이 코드를 다시 타이핑하지 않으며, 마커 밖 줄을 중복 삽입하는 실수도 제거한다.
- 프롬프트에는 ours/theirs 를 브랜치 이름으로 명시한다.

### 8. 파싱 회귀 경고
omp `edit/auto-repair.ts`
- 편집 전에는 파싱되고 후에는 실패하는 `.java` 만 도구 결과에 경고를 붙인다. 자동 수리는 하지 않는다.

## 2차 후보

| 항목 | 내용 | 주의 |
|---|---|---|
| `f-build-fix` (`/cleanse`) | 빌드 오류 수집 → 파일별 배타 소유 병렬 수정 → 재검증 | omp 의 generic 파서는 Maven 컴파일 오류를 못 읽는다. 전용 파서 필요 |
| `f-rule-add` (`/omfg`) | 반복 실수를 규칙으로 만들고 과거 출력에 매칭 검증 | 5번이 먼저 |
| eval 규율 (`/ratchet`) | held-out 분할, 라운드당 변경 1개, keep/revert | 기능이 아니라 개발 절차로 바로 적용 |
| 보안 렌즈 (security-reviewer) | 입력→취약 지점 추적, 검토/미검토 범위 보고 | f-review 관점 추가 |
| 압축 시 워크플로 상태 보존 | `experimental.session.compacting` | 작음 |
| 중복 read·빈 결과 제거 | `experimental.chat.messages.transform` | experimental, 반영 여부 확인 필요 |
| plan·handoff 양식 | "구현자가 결정할 것이 0개", 검증은 입력→관측 출력 | plan-doc 템플릿 |
| 분할 커밋 | 의존 순서·순환 검출 | f-git-workflow 확장 |
| `/green` | CI 실패 → 수정 → 재확인 | GitLab 용으로 변형, push 승인 정책 확인 |
| `jevify` | 루브릭 고정 후 대량 분류 | f-log 대량 로그, 판정 모델 필요 |
| advisor 방출 가드 | 잡음 문구 제거·중복 제거·예산 | judge 후처리에만 |

## 가져오지 않는 것

| 분류 | 항목 | 이유 |
|---|---|---|
| 편집·파일 | hashline, sloppy, read/grep/glob/write 대체, 내부 URL 체계 | 호스트 도구를 대체해야 성립 |
| 코드 지능 | LSP, DAP | Claude Code·OpenCode 에 LSP 네이티브, DAP 는 MCP 서버 존재 |
| 스트림 | TTSR 중간 중단, thinking·입력 루프 가드 | 플러그인 훅에 스트림 개입이 없음 (OpenCode 는 확인 필요) |
| 하네스 | 격리/병합, checkpoint/rewind, eval 커널, 승인 모드, 세션 명령, TUI, 협업, 음성 | 호스트 영역 |
| 기억 | mnemopi, hindsight, autolearn | 약한 모델이 쓴 스킬은 오염원, KB 가 이미 있음 |
| 기타 | autoresearch, vibe, browser/computer, image/tts, 상시 advisor | 업무 적합도 낮음 또는 비용 |
| 이미 있음 | 반복 호출 차단, idle 재개, plan 게이트, 커밋 메시지 검증, 서브에이전트 bash 차단 | 확인 |

## 착수 전에 정할 것

1. **대상 호스트.** 11개 워크플로는 전부 OpenCode 전용이다. Claude Code·Cline 은 f-review MCP 도구만 쓴다. 훅 기반 항목(5번 등)을 Claude Code 에 넣으려면 플러그인 패키징이 먼저다.
2. **OpenCode 버전.** 최신 문서는 새 플러그인 API 를 설명하고 v1 훅과 형태가 다르다. LSP 동작도 버전마다 다르다.

## 조사 중 눈에 띈 gordian 문제 (흡수와 별개, 빌드 미확인)

- MCP 어댑터는 `maxToolCalls` 가 적용되지 않는다. 호출 수를 늘리는 코드가 OpenCode 쪽에만 있다.
- MCP 배열 인자가 `unknown[]` 라 findings 구조가 모델에 전달되지 않는다.
- `package.json` 의 `exports`(`./mcp`, `./cline`, `./core`)가 build entry 에 없는 파일을 가리킨다.

## 한계

- omp 는 소스·프롬프트를 읽기만 했고 실행하지 않았다. 전 소스를 읽은 것도 아니다.
- 훅 동작은 실환경에서 검증하지 않았다.
- 웹 수치 일부는 요약을 거쳐 읽었다. 인용 전 원문 대조가 필요하다. Reddit 평가는 찾지 못했다.

## 부록 (전수 목록과 근거)

- [omp-tools.md](omp-tools.md): 내장 도구 전체
- [omp-commands.md](omp-commands.md): 슬래시 명령·스킬·에이전트·키워드·CLI 전체
- [omp-behavior.md](omp-behavior.md): 에이전트 동작과 플랫폼별 훅 능력
- [omp-web.md](omp-web.md): 웹 조사와 출처 URL
- [gordian-inventory.md](gordian-inventory.md): 현재 기능

부록은 조사 시점의 원문이다. 위 본문과 다르면 본문이 맞다 (bash 차단 추천과 커밋 검증 추천은 코드 대조 후 제외했다).
