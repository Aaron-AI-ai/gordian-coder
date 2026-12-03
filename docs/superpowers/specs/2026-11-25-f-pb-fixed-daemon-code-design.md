# /f-pb-fixed-daemon-code 설계 — FICO PB 데몬 서비스 스켈레톤 생성

- 작성일: 2026-11-25
- 브랜치: `worktree-daemon-skeleton`
- 참조 구현: `/f-pb-fixed-online-code` (`src/core/pb-online/`, `src/adapters/opencode/pb-online.ts`, `assets/fico-ai/skills/f-pb-fixed-online-code/`)
- 참조 프로젝트: `/Users/koscom/workspace/fico/on-stk-ord/on-stk-ord-daemon`

## 1. 의도

온라인 코드 생성(`/f-pb-fixed-online-code`)과 같은 사용 경험으로 **데몬 서비스의 뼈대 코드**를 만든다.
Program ID를 주면 fico-mcp에서 입출력 명세를 조회하여 고정길이 Input/Output VO와
`PBDaemonService`를 상속한 Service 클래스를 생성하고, 비즈니스 로직은 개발자가 채우도록 TODO로 남긴다.

플러그인은 도메인 지식을 갖지 않는다. 생성 규칙·템플릿은 스킬(`gdc fico-init`으로 배포)이 갖고,
플러그인은 **워크플로우(plan → 실행 → 검증 → 결과 보고)만 강제·관리**한다. 기존 기능과 같은 방식이다.

## 2. 목표 / 비목표 / 반목표

**목표**
- 새 슬래시 명령 `/f-pb-fixed-daemon-code` (OpenCode 플러그인 모듈)
- 생성물: `{ServiceId}In.java`, `{ServiceId}Out.java`, `{ServiceId}Service.java`
- Service: `@Slf4j @Service @RequiredArgsConstructor`, `extends PBDaemonService<{ServiceId}In, {ServiceId}Out>`, 표준 주석, `doExecute` 오버라이드 + 비즈니스 로직 TODO
- 4단계 강제: plan → execute → verify → report (report에서 세션 종료)
- 스킬·템플릿·rule md를 `assets/fico-ai/skills/f-pb-fixed-daemon-code/`에 두고 `gdc fico-init`/`fico-check`가 배포·점검
- 입력/출력 필드가 미등록(0개)인 프로그램은 생성하지 않고 FICO Admin 등록을 요청 — **online에도 동일 적용** (§7.1)

**비목표**
- Timer 방식 데몬 (사용자 결정: **Queue 방식만** 생성)
- `application.yml` 수정 (큐 라우팅 `services:` 등록). **가이드만** 제공: 콘솔(최종 안내), 리포트, Service 클래스 주석
- Mapper/DTO/BSM 생성, 비즈니스 로직 구현
- MCP·Cline 어댑터 지원 (pb-online과 동일하게 OpenCode만 강제)
- pb-online과의 공통 흐름 리팩터링 (사용자 결정: 별도 모듈. 중복이 부담되면 나중에 통합)
- 평가(eval) 케이스 세트 — 실환경 테스트 후 별도 작업

**반목표** (동작해도 실패로 본다)
- 명세 조회 없이(또는 실패한 조회로) 필드를 지어낸 VO
- plan에 없는 파일 수정, 기존 코드 삭제
- `application.yml` 등 설정 파일을 건드림
- 비즈니스 로직을 추측으로 채움 (TODO 자리에 임의 로직)

## 3. 제약

- fico-mcp에는 데몬 구분이 없다. 명세는 온라인과 같은 `fico://program-detail/{group_name}/{program_id}`로 조회한다 (사용자가 fico-mcp 측을 온라인과 동일하게 맞춰 테스트 예정). 그룹을 모르면 `fico://all-programs`.
- fico-mcp는 API 오류를 tool error가 아닌 `{"error": ...}` JSON으로 돌려준다 → 기존 `isFailedResource`로 판정.
- 세션 상태는 메모리(서버 재시작 시 게이트 해제) — 기존 모듈과 동일.
- Java 구조 검사는 `java-parser`(이미 의존성) 사용.

## 4. 접근 방식 (검토한 안)

| 안 | 내용 | 장점 | 단점 |
|---|---|---|---|
| **A. 별도 모듈 (채택)** | `src/core/pb-daemon/` 신설, 공용 부품(`plan-gate`, `workflow-module`, `isFailedResource`/`normalizeUri`, `kbSearch`, `localFileStamp`)만 재사용 | 100케이스로 검증된 online 무변경, `f-unit-test-req`가 pb-online을 import하는 기존 패턴과 동일 | `workflow.ts`의 파일 추적·리포트 로직 ~200줄 중복 |
| B. pb-online 일반화 | 흐름을 설정 기반 공용화, online/daemon이 설정만 다름 | 중복 없음 | 동작 중인 online 리팩터링, cleanup 유무 차이, online 재평가 필요 |
| C. online 명령에 데몬 모드 | 같은 명령에 분기 추가 | 파일 적음 | 별도 명령·리포트 요구와 불일치 |

사용자가 A를 선택했다.

## 5. 이름 규칙 (online과 동일 규칙)

| 항목 | online | daemon |
|---|---|---|
| 슬래시 명령 / 스킬 | `f-pb-fixed-online-code` | `f-pb-fixed-daemon-code` |
| 단계 도구 | `f_pb_fixed_online_code_stage` | `f_pb_fixed_daemon_code_stage` |
| KB 도구 | `f_pb_fixed_online_code_kb_search` | `f_pb_fixed_daemon_code_kb_search` |
| 리포트 | `.fico/report/f-pb-fixed-online-code/report-<stamp>/report.md` | `.fico/report/f-pb-fixed-daemon-code/report-<stamp>/report.md` |
| 명령 설명 | FICO PB 고정길이 온라인 코드(...) 스켈레톤 생성 | FICO PB 고정길이 데몬 서비스(Service/In·Out VO) 스켈레톤 생성 |

## 6. 구성 요소

```
src/core/pb-daemon/
  workflow.ts          # 단계 그래프, 세션, 게이트, 리포트 (pb-online/workflow.ts 구조를 따름)
  daemon-check.ts      # 데몬 생성물 Java 구조 검사 (java-parser)
  __tests__/workflow.test.ts, daemon-check.test.ts
src/adapters/opencode/
  pb-daemon.ts         # createPbDaemonModule: 단계 도구 + KB 도구 + workflowHooks
  modules.ts           # factories에 createPbDaemonModule 추가
  __tests__/pb-daemon.test.ts
src/core/pb-online/names.ts
  DAEMON_SKILL_NAME = "f-pb-fixed-daemon-code" 추가, SKILL_NAMES에 포함 → fico-init 배포·fico-check 점검
assets/fico-ai/skills/f-pb-fixed-daemon-code/
  SKILL.md
  docs/pb-daemon-vo-rule.md
  docs/pb-daemon-service-rule.md
  docs/pb-daemon-verification-rule.md
  docs/planning-template.md
  templates/DaemonServiceTemplate.java
  templates/DaemonVoInTemplate.java, DaemonVoOutTemplate.java
  templates/DaemonVoInNestedTemplate.java, DaemonVoOutNestedTemplate.java
```

`names.ts`가 pb-online 아래에 있는 것은 기존 구조(공용 스킬 목록)를 그대로 따른 것이다.

## 7. 워크플로우

```
plan → execute → verify ─pass→ report (세션 종료)
          ↑______fail____|   (재작업 최대 3회, 초과 시 INCOMPLETE로 report)
```

### plan (쓰기·bash 차단)
1. 요청에 Program ID가 없으면 묻고 턴 종료.
2. 스킬 로드. 스킬 또는 fico-mcp가 없으면 중단하고 `gdc fico-check` 안내.
3. `fico://program-detail/{group}/{id}` 조회 (그룹 미지정 시 `fico://all-programs`). 실패·미발견이면 오류를 알리고 Program ID/그룹 확인 또는 `gdc fico-check` 요청 후 턴 종료.
4. 이름이 `-daemon`으로 끝나는 모듈을 찾아 base package와 `service/`, `model/vo/` 경로를 도출. 기존 Service/VO를 참고해 패키지를 확정.
5. 대상 파일(`{Id}In.java`, `{Id}Out.java`, `{Id}Service.java`) 중 하나라도 이미 존재하면 **작업 중단**: 어떤 파일이 있는지 사용자에게 알리고 턴 종료 (사용자 결정). 플러그인도 plan 제출 시 `files` 중 존재하는 파일이 있으면 거부한다. 따라서 데몬 명령은 신규 파일만 만들고 기존 파일을 수정하지 않는다.
6. 단계 도구 호출: `note`(계획) + `inputs`.

**필수 inputs** (누락·`{placeholder}`는 거부)

| 필드 | 설명 |
|---|---|
| `program_id` | Program ID(Service ID). 사용자만 줄 수 있음 |
| `group_name` | FICO 그룹. `fico://all-programs`에서 조회, 없으면 사용자에게 |
| `package_path` | 데몬 모듈 base package (예: `kr.co.koscom.pb.on.stk.ord.daemon`) |
| `files` | 생성/수정할 모든 파일(프로젝트 상대경로). execute는 이 밖을 쓸 수 없음 |

**게이트**
- `fico://program-detail/{group_name}/{program_id}`가 이 세션에서 **성공적으로** 조회되지 않았으면 plan 거부 (online과 동일 문구 계열).
- 조회는 됐지만 입력 또는 출력 필드가 0개이면 plan 거부 → FICO Admin 등록 요청 (§7.1, online과 공통).

### 7.1 입출력 미등록 차단 (online·daemon 공통, 사용자 결정)

fico-mcp `program-detail` 응답은 `{success, message, data: {generalInfo, inputMessage: {fields: [...]}, outputMessage: {fields: [...]}}}` 형태다 (fico-mcp `interface_service.py`).

공용 판정 함수를 `src/core/pb-online/workflow.ts`에 두고 두 모듈이 쓴다 (`isFailedResource`와 같은 자리):

| 응답 | 판정 | 세션 기록 | plan 제출 시 |
|---|---|---|---|
| `Failed to read MCP resource…`, `error` 키, `success: false` | 조회 실패 | 기록 안 함 | 기존 "spec was not fetched" 거부 (오류 전달, Program ID/그룹 확인·`gdc fico-check`, 턴 종료) |
| 성공이지만 `data.inputMessage.fields` 또는 `data.outputMessage.fields`가 없거나 빈 배열 | **입출력 미등록** | `emptyIo[uri] = ["입력"|"출력"…]` | 거부: "FICO Admin(WebAdmin)에 {program_id}의 {입력/출력} 전문 정보를 먼저 등록해 달라고 사용자에게 알리고 턴을 끝내라. 등록 후 다시 실행" |
| 성공 + 입력·출력 필드 모두 1개 이상 | 정상 | `fetched`에 추가 | 통과 |
| JSON이 아니거나 구조를 알 수 없음 | 기존대로 정상 취급 (`fetched`) | | 구조 판정 불가로 막으면 정상 프로그램까지 막히므로 LLM 지시에 맡김 |

- `success: false`를 실패로 보는 것은 기존 `isFailedResource`에 없던 판정이다. 지금은 `success:false` + `error` 키 없는 응답이 조회 성공으로 통과될 수 있어 함께 막는다.
- 스킬 SKILL.md와 plan 단계 안내에도 같은 규칙을 적는다 (모델이 첫 조회 직후 바로 사용자에게 알리도록).
- 따라서 **`Void` 제네릭은 생성하지 않는다.** In/Out VO는 항상 만든다.

**online에 미치는 변경**: `pb-online/workflow.ts`의 `noteToolResult`·`submitPlan`·세션 필드(`emptyIo`)·plan 단계 문구, `f-pb-fixed-online-code/SKILL.md`, 해당 테스트. online의 나머지 동작은 그대로다.
- plan 기록 후 사용자 답변 전 도구 호출은 거부, 반복 시 턴 중단 (`plan-gate` 재사용).
- 사용자 승인(`user_approved=true`, 실제 사용자 메시지 이후)이어야 execute로.

### execute
- KB 도구로 사용할 프레임워크 클래스(`PBDaemonService`, `DaemonContext`, `DaemonServiceResult`, `FixedData` 등) 조회 후 md 따름. KB가 없으면 스킬 규칙만.
- 템플릿으로 승인된 `files`만 생성. 그 밖 경로 쓰기는 거부. 기존 코드 삭제 금지. 템플릿 placeholder 전부 치환.
- 프로젝트가 허용하면 bash로 컴파일(예: `./gradlew :<module>-daemon:compileJava`). bash 전후 파일 스냅샷 비교로 plan 밖 변경을 리포트에 기록.
- 완료 조건: 1개 이상 파일 작성.

### verify (읽기 전용, bash 포함 차단)
- `docs/pb-daemon-verification-rule.md` 적용, KB 페이지와 API 사용 대조 → `result` pass/fail + `note`.
- pass 시 플러그인이 placeholder 잔존 검사 + `daemon-check.ts` 구조 검사. 문제가 있으면 execute로 반려.

### report (최종 단계)
- `note`(요약) 필수. 플러그인이 리포트 파일을 쓰고 **세션을 종료**한 뒤, 모델에게 "생성 파일, 검증 결과, 리포트 경로, application.yml 등록 가이드를 사용자에게 안내하라"고 돌려준다.
- 리포트 섹션: 요청, 프로그램, 검증 결과, 재작업 횟수, 생성/수정 파일, 계획, 계획 외 변경, 검증, 구조 검사 불가, **설정 등록 가이드**, 요약.

online의 cleanup 단계는 두지 않는다 (사용자 결정). cleanup이 하던 세션 종료는 report로 옮기고, 임시 파일 정리는 plan 밖 쓰기 차단 + bash 변경 리포트로 대체한다.

## 8. 생성 코드 규격

참조: `on-stk-ord-daemon`의 `SONAS001Service`, `SONAS002Service`, `SONAS001In`, `SONAS002Out`.

### 경로
- `{daemon 모듈}/src/main/java/{package_path}/service/{ServiceId}Service.java`
- `{daemon 모듈}/src/main/java/{package_path}/model/vo/{ServiceId}In.java`, `{ServiceId}Out.java`

### VO (online과 다른 점: Inner 래퍼 없음 — 전문 전체가 VO)
```java
@Data
@Builder
@NoArgsConstructor
@AllArgsConstructor
public class {ServiceId}In {
    /** {필드 설명} */
    @FixedData(length = {Length}, padType = PAD_TYPE.{PadType}, padChar = '{PadChar}')
    private {Type} {fieldName};
}
```
- 클래스 Javadoc: 제목, `<pre>` 필드 구조(필드명·길이·설명, Total bytes), `@author FICO AI`, `@since`.
- 필드 타입·길이·패딩은 명세에서 매핑 (online `pb-fixed-vo-rule.md`의 매핑 규칙을 데몬용으로 옮김).
- **중첩 필드는 online 규칙과 동일** (사용자 결정): OBJECT → `@FixedVo private {ServiceId}{Name} x;`, LIST → `@FixedList(size = N) private List<{ServiceId}{Name}> x;`, 중첩 타입은 최상위 VO의 static inner class(별도 파일 금지), 이름 `{ServiceId}{ObjectTypeRefName}`(없으면 `{ServiceId}{FieldName}`), `properties`는 재귀 적용. online과 다른 점은 최상위 `Inner` 래퍼가 없다는 것 하나뿐이다.
- **입력·출력 모두 필수** (사용자 결정): In/Out VO를 항상 생성한다. 입력 또는 출력 필드가 0개인 프로그램은 plan에서 차단하고 FICO Admin 등록을 요청한다 (§7.1).

### Service
```java
/**
 * 제목 : {서비스 한글명} 데몬 서비스
 *
 * @author FICO AI
 * @since {yyyy.MM.dd}
 *
 * <pre>{@code
 * 서비스아이디 : {ServiceId}Service
 * 서비스한글명 : {서비스 한글명} 데몬 서비스
 * 설 명 : {설명}
 *
 * [고정길이 전문 구조]
 * - 입력: {ServiceId}In ({n} bytes)
 * - 출력: {ServiceId}Out ({m} bytes)
 *
 * [설정 등록 가이드]  ← application.yml은 자동 수정하지 않음
 * - application.yml 의 daemon 큐 리스너 services 에 "{ServiceId}": "{ServiceId}Service" 추가
 * - 큐가 켜진 프로파일(daemon.queue.enabled=true)에서만 빈이 생성됨
 *
 * ===== 프로그램 변경 정보 ===== (pb-comment-template.md 형식)
 * }</pre>
 */
@Slf4j
@Service
@RequiredArgsConstructor
@ConditionalOnProperty(name = "daemon.queue.enabled", havingValue = "true")
public class {ServiceId}Service extends PBDaemonService<{ServiceId}In, {ServiceId}Out> {

    @Override
    @Transactional
    protected DaemonServiceResult<{ServiceId}Out> doExecute({ServiceId}In input, DaemonContext context) {
        log.info("Executing {ServiceId}Service - executionId: {}, serviceId: {}",
                context.getExecutionId(), context.getServiceId());

        // TODO: 비즈니스 로직을 구현하세요.
        //  - 입력 검증 실패 시: return DaemonServiceResult.fail(context, "{코드}", "{메시지}");
        //  - 필요한 Mapper/BSM은 private final 필드로 선언 (@RequiredArgsConstructor 주입)

        {ServiceId}Out output = new {ServiceId}Out();
        return DaemonServiceResult.success(context, output);
    }
}
```
- import: `kr.co.koscom.pb.framework.site.ext.daemon.PBDaemonService`, `kr.co.openlabs.fico.framework.extension.daemon.core.DaemonContext`, `...DaemonServiceResult`, lombok, `org.springframework.stereotype.Service`, `org.springframework.boot.autoconfigure.condition.ConditionalOnProperty`, `org.springframework.transaction.annotation.Transactional`.
- **Queue 방식 고정** (사용자 결정): 참조는 큐 서비스 `SONAS002Service`. 실행 방식 입력은 받지 않는다.
- 주석 형식은 `rules/pb-comment-template.md`의 Service 형식을 기준으로 하고 데몬 전용 블록(전문 구조, 설정 등록 가이드)을 추가.

### 구조 검사 (`daemon-check.ts`, 신규 파일 기준)
- Service: 클래스에 `@Slf4j`·`@Service`·`@RequiredArgsConstructor`·`@ConditionalOnProperty(name = "daemon.queue.enabled", havingValue = "true")`, `extends PBDaemonService<{Id}In, {Id}Out>` (`Void` 불가), `doExecute(…In, DaemonContext)`에 `@Override`·`@Transactional`·`protected`·반환 `DaemonServiceResult<…>`, 본문에 `TODO` 존재, 필수 import 존재, FQCN 미사용.
- VO: `@Data`, `@NoArgsConstructor`, 필드마다 `@FixedData`/`@FixedVo`/`@FixedList` 중 정확히 하나(online `checkVoField` 규칙 동일), 최상위 `Inner` 래퍼 없음.
- plan 게이트: `files`에 `{Id}In.java`, `{Id}Out.java`, `{Id}Service.java` 세 개가 모두 있어야 plan을 받는다 (입출력 미등록 프로그램이 Void로 우회되는 것을 플러그인이 차단).
- plan 게이트: `files` 중 이미 존재하는 파일이 있으면 plan 거부 (기존 파일 수정 없음 → 구조 검사는 신규 파일만 대상).

## 9. 배포

- `names.ts`의 `SKILL_NAMES`에 추가하면 `gdc fico-init`이 스킬 디렉터리를 복사하고 `gdc fico-check`가 존재·로딩을 점검한다.
- 명령은 플러그인 `config` 훅이 주입 (`workflowHooks`) — 별도 md 명령 파일 불필요.
- 버전 bump·dist 빌드·테스트 프로젝트(on-test-lab, on-stk-ord) 재배포는 기존 절차대로.

## 10. 테스트 (TDD)

- `workflow.test.ts`: 단계 전이, 필수 inputs 거부, 기존 파일 포함 plan 거부, 입출력 미등록 명세 거부, 명세 미조회/실패 조회 시 plan 거부, 승인 전 도구 거부, plan 밖 쓰기 거부, verify 반려·재작업 한도, report에서 세션 종료·리포트 내용(설정 등록 가이드 포함).
- `daemon-check.test.ts`: 정상 SONAS001/002 형태 통과, 어노테이션 누락·잘못된 제네릭·TODO 없음·Inner 래퍼 사용 등 실패.
- 어댑터 테스트: 도구 등록, 명령 주입, 다른 모듈과 간섭 없음.
- fico-setup 테스트: 새 스킬이 배포 목록에 포함.
- 실환경: on-stk-ord에서 fico-mcp(데몬 프로그램 등록 후)로 1회 수동 실행.

## 11. 빌더에게 남긴 결정

- 스킬 문서·템플릿의 세부 문구 (online 문서를 데몬용으로 옮겨 작성)
- `daemon-check.ts`에서 online `skeleton-check.ts`의 CST 헬퍼를 export해 재사용할지 복사할지
- 명세 필드 → Java 타입 매핑의 세부 (online VO 규칙 준용)

## 12. 설계 중 내린 판단 (사용자 확인 대상)

- fico-mcp의 데몬 명세는 online `program-detail`과 같은 형식으로 가정 (`inputMessage.fields`/`outputMessage.fields`).
- 중첩(OBJECT/LIST)은 online 규칙 그대로, 최상위 `Inner` 래퍼만 없음 (예시 `SONAS001In`이 래퍼 없는 평면 구조이므로).
- 응답 JSON 구조를 알 수 없을 때는 입출력 미등록으로 막지 않고 통과 (정상 프로그램 오차단 방지).
- `success: false` 응답을 조회 실패로 판정 — online 기존 동작의 구멍을 함께 막음.
