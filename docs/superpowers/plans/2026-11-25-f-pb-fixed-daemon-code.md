# /f-pb-fixed-daemon-code Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** fico-mcp 명세로 FICO PB 큐 데몬 서비스 스켈레톤(`{Id}In`, `{Id}Out`, `{Id}Service`)을 생성하는 OpenCode 슬래시 명령 `/f-pb-fixed-daemon-code`를 추가하고, 입출력 미등록 프로그램 차단을 online에도 적용한다.

**Architecture:** `/f-pb-fixed-online-code`와 같은 구조의 별도 모듈. `src/core/pb-daemon/`(단계 그래프·게이트·리포트, Java 구조 검사) + `src/adapters/opencode/pb-daemon.ts`(도구·훅) + `assets/fico-ai/skills/f-pb-fixed-daemon-code/`(도메인 규칙·템플릿, `gdc fico-init` 배포). online의 범용 헬퍼는 export해서 재사용하고 online 동작은 §7.1 외에 바꾸지 않는다.

**Tech Stack:** Bun, TypeScript strict, `@opencode-ai/plugin`, `java-parser`, `bun:test`

**Spec:** `docs/superpowers/specs/2026-11-25-f-pb-fixed-daemon-code-design.md`

## Global Constraints

- 작업 위치: `/Users/koscom/workspace/gordian-coder/.claude/worktrees/daemon-skeleton` (브랜치 `worktree-daemon-skeleton`). 모든 명령은 여기서 실행.
- 이름: 명령·스킬 `f-pb-fixed-daemon-code`, 단계 도구 `f_pb_fixed_daemon_code_stage`, KB 도구 `f_pb_fixed_daemon_code_kb_search`, 리포트 `.fico/report/f-pb-fixed-daemon-code/report-<localFileStamp()>/report.md`.
- 명령 설명: `FICO PB 고정길이 데몬 서비스(Service/In·Out VO) 스켈레톤 생성`.
- 단계: `plan → execute → verify → report` 4개. cleanup 없음. report가 세션을 종료한다.
- Queue 방식만. Service에 항상 `@ConditionalOnProperty(name = "daemon.queue.enabled", havingValue = "true")`, `doExecute`에 `@Override @Transactional`.
- In/Out/Service 세 파일은 항상 생성. `Void` 제네릭 금지.
- `application.yml`은 절대 수정하지 않는다. 등록 가이드만: Service 주석, 리포트, 최종 안내.
- 대상 파일 중 하나라도 이미 있으면 plan 거부(작업 중단).
- 재작업 한도 `MAX_REWORK = 3`, plan 대기 한도는 `plan-gate`의 `MAX_WAIT_CALLS` 재사용.
- 커밋 메시지에 Co-Authored-By 줄을 넣지 않는다 (사용자 규칙).
- 검증 명령: `bun test`, `bun run typecheck`, `bun run build`.

## Review Focus

1. **실제 fico-mcp 응답 형식** `{"success":true,"data":{"inputMessage":{"fields":[]},...}}`가 `Resource: …\nMIME: …\n` 접두어 뒤에 올 때도 입출력 미등록으로 판정돼야 한다 → Task 1 테스트에 접두어 포함 케이스.
2. **`data`가 없는 JSON**(기존 테스트의 `{"programId": …}`, 구조 미상)은 미등록으로 막지 않고 통과 → Task 1 테스트.
3. **plan `files`의 경로 표기 차이**(절대경로, `./` 접두, 백슬래시)로 "이미 존재" 검사나 세 파일 포함 검사가 빗나가면 안 된다 → Task 4 테스트에 절대경로·`./`·백슬래시 케이스.
4. **같은 세션에서 online과 daemon 명령을 번갈아 실행**하면 서로의 게이트가 끼어들면 안 된다 → Task 5 테스트.
5. **Service가 Java로 파싱되지 않을 때**(신규 파일) 구조 검사는 통과가 아니라 문제로 보고해야 한다 → Task 3 테스트.

---

### Task 1: 입출력 미등록 판정 (online 공통)

**Files:**
- Modify: `src/core/pb-online/workflow.ts` (`isFailedResource`, 새 `specIoGap`, `PbSession.emptyIo`, `startSession`, `noteToolResult`, `submitPlan`, `STAGES.plan.steps`)
- Modify: `assets/fico-ai/skills/f-pb-fixed-online-code/SKILL.md` (Step 2에 규칙 한 줄)
- Test: `src/core/pb-online/__tests__/workflow.test.ts`

**Interfaces:**
- Produces: `isFailedResource(output: string): boolean` — 기존 판정 + 파싱된 JSON의 `success === false`도 실패.
- Produces: `specIoGap(output: string): Array<"입력" | "출력"> | null` — 출력에서 첫 `{`부터 JSON 파싱. 파싱 실패이거나 `data`가 객체가 아니면 `null`. 그 외 `data.inputMessage.fields`가 비었거나 배열이 아니면 `"입력"`, `data.outputMessage.fields`도 같으면 `"출력"`을 담은 배열 (빈 배열 = 정상).
- Produces: `EMPTY_IO_MESSAGE(programId: string, missing: string[]): string` — 거부 문구. 포함 문구: `Rejected: FICO Admin(WebAdmin)에 ${programId}의 ${missing.join("/")} 전문 정보가 등록되어 있지 않습니다.` + `Tell the user to register the input/output message fields in FICO Admin first, then run the command again. END YOUR TURN. Do not generate code.`
- Produces: 세션 필드 `emptyIo: Map<string, string[]>` (정규화된 URI → 누락 목록). Task 4가 같은 이름을 쓴다.

- [ ] **Step 1: Write the failing tests** (`describe("plan inputs")` 안에)

```ts
const spec = (data: unknown) => `Resource: x\nMIME: application/json\n${JSON.stringify({ success: true, data })}`;
const FIELD = [{ fieldName: "a", length: 1 }];

test("a spec with no input fields is refused with the FICO Admin message", () => {
  noteToolResult(SID, "read_mcp_resource", { server: "fico-mcp", uri: "fico://program-detail/Account/AIAC5555" },
    spec({ inputMessage: { fields: [] }, outputMessage: { fields: FIELD } }));
  const out = submit({ ...INPUTS, program_id: "AIAC5555" });
  expect(out).toContain("FICO Admin");
  expect(out).toContain("입력");
  expect(out).not.toContain("출력");
  expect(getSession(SID)!.plan).toBeUndefined();
});

test("a spec missing both messages names both", () => {
  noteToolResult(SID, "read_mcp_resource", { server: "fico-mcp", uri: "fico://program-detail/Account/AIAC6666" }, spec({ generalInfo: {} }));
  expect(submit({ ...INPUTS, program_id: "AIAC6666" })).toContain("입력/출력");
});

test("a spec with both messages passes", () => {
  noteToolResult(SID, "read_mcp_resource", { server: "fico-mcp", uri: "fico://program-detail/Account/AIAC7777" },
    spec({ inputMessage: { fields: FIELD }, outputMessage: { fields: FIELD } }));
  submit({ ...INPUTS, program_id: "AIAC7777" });
  expect(getSession(SID)!.plan).toBe("the plan");
});

test("success:false without an error key is a failed fetch", () => {
  noteToolResult(SID, "read_mcp_resource", { server: "fico-mcp", uri: "fico://program-detail/Account/AIAC8888" },
    'Resource: x\nMIME: application/json\n{"success": false, "message": "not found"}');
  expect(submit({ ...INPUTS, program_id: "AIAC8888" })).toContain("not fetched");
});
```
그리고 순수 함수 테스트: `specIoGap('{"programId":"X"}')` → `null`, `specIoGap("not json")` → `null`, `specIoGap(spec({inputMessage:{fields:FIELD},outputMessage:{fields:[]}}))` → `["출력"]`.

- [ ] **Step 2: Run and confirm they fail**

Run: `bun test src/core/pb-online/__tests__/workflow.test.ts`
Expected: 새 테스트 FAIL (`specIoGap` 미정의, 거부 문구 없음)

- [ ] **Step 3: Implement** — `noteToolResult`의 `read_mcp_resource` 분기: 실패면 return, `specIoGap`이 비어 있지 않은 배열이면 `emptyIo.set(uri, gap)` 후 return(`fetched`에 넣지 않음), 아니면 `fetched.add`. `submitPlan`: `fetched` 검사 **앞에** `emptyIo.get(specUri)`가 있으면 `EMPTY_IO_MESSAGE` 반환. 나중에 정상 조회되면 `emptyIo.delete(uri)`. plan 단계 step 5 끝에 `If the spec has no input or output fields, tell the user to register them in FICO Admin first and END YOUR TURN.` 추가. SKILL.md Step 2에 같은 규칙을 한국어/영어 한 줄로.

- [ ] **Step 4: Run the whole suite**

Run: `bun test && bun run typecheck`
Expected: 전부 PASS (기존 `SPEC_OK` = `{"programId": …}`는 `data` 없음 → 통과 유지). `f-unit-test-req`도 `isFailedResource`를 쓰므로 그 테스트도 통과해야 함.

- [ ] **Step 5: Commit**

```bash
git add src/core/pb-online assets/fico-ai/skills/f-pb-fixed-online-code/SKILL.md
git commit -m "Refuse online plans for programs with no input/output fields; treat success:false as a failed fetch"
```

---

### Task 2: 데몬 스킬 자료와 배포 등록

**Files:**
- Modify: `src/core/pb-online/names.ts` — `export const DAEMON_SKILL_NAME = "f-pb-fixed-daemon-code";`, `SKILL_NAMES`에 추가
- Create: `assets/fico-ai/skills/f-pb-fixed-daemon-code/SKILL.md`
- Create: `.../docs/pb-daemon-vo-rule.md`, `pb-daemon-service-rule.md`, `pb-daemon-verification-rule.md`, `planning-template.md`, `daemon-project-context.md`
- Create: `.../templates/DaemonServiceTemplate.java`, `DaemonVoInTemplate.java`, `DaemonVoOutTemplate.java`, `DaemonVoInNestedTemplate.java`, `DaemonVoOutNestedTemplate.java`
- Test: `src/adapters/opencode/__tests__/fico-setup.test.ts`

**Interfaces:**
- Produces: `DAEMON_SKILL_NAME` (Task 4가 import).
- Produces: 템플릿 placeholder 집합 — Task 4의 `PLACEHOLDER` 정규식이 정확히 이 이름들을 잡는다: `{PackagePath} {ServiceId} {ServiceKoreanName} {ServiceDescription} {CurrentDate} {AuthorName} {ChangeDescription} {InBytes} {OutBytes} {FieldName} {Description} {Length} {PadType} {PadChar} {Size} {JavaType}`.

내용 규칙 (설계 §8을 따름):
- **SKILL.md**: frontmatter `name: f-pb-fixed-daemon-code`, description은 online 형식으로 TRIGGER 예시 `XXXX 데몬 코드 생성해줘`, `generate daemon code for XXXX`, DO NOT TRIGGER online/SQL/Mapper. Steps: 규칙 읽기 → `fico://program-detail/{group_name}/{program_id}` 조회(placeholder 치환 필수, 그룹 모르면 `fico://all-programs`) → **입력/출력 필드 0개면 FICO Admin 등록 요청 후 중단** → `-daemon` 모듈과 `service/`, `model/vo/` 경로 확인, **세 파일 중 하나라도 있으면 알리고 중단** → 템플릿 선택 → 생성 → 검증. Mapper/application.yml 생성·수정 금지 명시.
- **pb-daemon-vo-rule.md**: online `pb-fixed-vo-rule.md`의 JSON→Java 매핑표·Data Type 표·OBJECT/LIST·Nested 규칙을 그대로 옮기되 (a) 최상위 `Inner` 래퍼 없음, 필드를 VO 클래스에 직접 선언 (b) 필드 설명은 `@Schema`가 아니라 필드 Javadoc `/** {Description} */` (참조 `SONAS001In`) (c) 클래스 어노테이션 `@Data @Builder @NoArgsConstructor @AllArgsConstructor` (d) 클래스 Javadoc에 `<pre>[필드 구조]` 필드명·길이·설명과 `Total: {n} bytes`, `@author FICO AI`, `@since`. OBJECT→`@FixedVo`, LIST→`@FixedList(size)`, 중첩 타입 `{ServiceId}{ObjectTypeRefName}` static inner class.
- **pb-daemon-service-rule.md**: 설계 §8 Service 블록 그대로 (Queue 고정, `@ConditionalOnProperty`, `@Transactional`, `doExecute`만, TODO 주석, Mapper/BSM은 `private final` 안내, 실패는 `DaemonServiceResult.fail(context, code, msg)`).
- **DaemonServiceTemplate.java**: 설계 §8의 코드 블록 + `pb-comment-template.md` Service 주석 형식(제목/서비스아이디/서비스한글명/설명/변경 정보) + `[고정길이 전문 구조]` + `[설정 등록 가이드]` 블록. 가이드 문구 고정:
  ```
   * [설정 등록 가이드] application.yml 은 자동으로 수정하지 않습니다.
   * - daemon.queue.listeners[*].routing.services 에 "{ServiceId}": "{ServiceId}Service" 를 추가하세요.
   * - daemon.queue.enabled=true 인 프로파일에서만 이 서비스 빈이 생성됩니다.
  ```
- **pb-daemon-verification-rule.md**: online 검증 규칙 중 공통(기존 코드 보존 → 신규만이므로 생략, 중복 import, FQCN, 4칸 들여쓰기, Javadoc 구조) + 데몬 규칙(§8 구조 검사 목록 전부, Queue 어노테이션, Void 금지, TODO 존재, 명세 필드와 VO 필드 1:1·길이 합계 = Javadoc Total).
- **daemon-project-context.md**: online `rules/online-project-context.md` 형식으로 on-stk-ord 예시 (`*-daemon/src/**`, base package `kr.co.koscom.pb.on.stk.ord.daemon`, `service/`, `model/vo/`, `model/dto/`, `mapper/`), "EXAMPLE 프로젝트, 실제 값은 현재 프로젝트에서" 명시.

- [ ] **Step 1: Write the failing test** — `fico-setup.test.ts`의 `beforeEach`에 `write(path.join(assets, "fico-ai/skills", DAEMON_SKILL_NAME, "SKILL.md"), "daemon skill")` 추가, 새 테스트:

```ts
test("installs the daemon skill with the shared rules", () => {
  installSkill(assets, skills);
  expect(fs.readFileSync(path.join(skills, DAEMON_SKILL_NAME, "SKILL.md"), "utf-8")).toBe("daemon skill");
  expect(fs.existsSync(path.join(skills, DAEMON_SKILL_NAME, "rules/fico-overview.md"))).toBe(true);
  expect(skillDrift(assets, skills)).toEqual([]);
});
```

- [ ] **Step 2: Run and confirm it fails** — `bun test src/adapters/opencode/__tests__/fico-setup.test.ts` → FAIL (`DAEMON_SKILL_NAME` 없음)
- [ ] **Step 3: Add the name and write all skill files above**
- [ ] **Step 4: Run** — `bun test && bun run typecheck` → PASS. 실제 자산 확인: `ls assets/fico-ai/skills/f-pb-fixed-daemon-code/{docs,templates}` 에 위 파일 전부.
- [ ] **Step 5: Commit** — `git add src/core/pb-online/names.ts assets/fico-ai/skills/f-pb-fixed-daemon-code src/adapters/opencode/__tests__/fico-setup.test.ts && git commit -m "Add the f-pb-fixed-daemon-code skill and ship it with fico-init"`

---

### Task 3: 데몬 Java 구조 검사

**Files:**
- Modify: `src/core/pb-online/skeleton-check.ts` — 헬퍼 export만 (동작 불변)
- Create: `src/core/pb-daemon/daemon-check.ts`
- Test: `src/core/pb-daemon/__tests__/daemon-check.test.ts`

**Interfaces:**
- Consumes (skeleton-check에서 export 추가): `type Cst`, `type Annotation`, `type ClassParts`, `kids`, `first`, `text`, `has`, `get`, `readClass`, `fieldName`, `fieldType`, `fieldAnnotations`, `methodName`, `methodAnnotations`, `requireAnnotations`, `checkNewFile`, `checkVoField`. `checkVoField`에 4번째 인자 `opts: { requireSchema: boolean } = { requireSchema: true }` 추가 (online 기본값 유지).
- Produces: `checkDaemon(file: string, source: string, programId: string): { problems: string[] }` — `file`은 `/` 구분 상대경로. `kindOf`: `Service.java`로 끝나면 service, `/model/vo/`를 포함하고 `.java`면 vo, 그 외 `{problems: []}`. 신규 파일만 호출되므로 파싱 실패는 항상 문제로 보고 (`${file}: does not parse as Java: …`). 모든 문제는 `${file}: ` 접두.

검사 항목 (설계 §8):
- service: 클래스 `@Slf4j @Service @RequiredArgsConstructor @ConditionalOnProperty`; `ConditionalOnProperty`의 `name`=`"daemon.queue.enabled"`, `havingValue`=`"true"`; superclass 텍스트 == `PBDaemonService<${id}In,${id}Out>` (`Void` 등 다르면 `must extend PBDaemonService<${id}In, ${id}Out>`); `doExecute` 메서드 존재, `@Override`·`@Transactional`, 수식자 `protected`, 반환형 `DaemonServiceResult<${id}Out>`, 매개변수 타입 `${id}In`, `DaemonContext`; 원문에 `TODO`; import 존재(끝 이름): `PBDaemonService DaemonContext DaemonServiceResult Service RequiredArgsConstructor Slf4j ConditionalOnProperty Transactional`; 중복 import; `checkNewFile`.
- vo: 클래스 `@Data @NoArgsConstructor`; 최상위 필드명 `inner` 또는 중첩 클래스 `Inner` 있으면 `must not use the online Inner wrapper`; 최상위·중첩 클래스 필드에 `checkVoField(..., { requireSchema: false })`; 중첩 클래스에 `@Data @Builder @AllArgsConstructor @NoArgsConstructor`; 사용된 `FixedData`(+`FixedData.PAD_TYPE`)/`FixedVo`/`FixedList` import; `checkNewFile`.

- [ ] **Step 1: Write the failing tests** — fixture는 테스트 파일 상단 문자열 상수. `GOOD_SERVICE`는 설계 §8 Service 템플릿을 `SONAS003`으로 채운 것(Javadoc `@author`/`@since` 포함, 4칸 들여쓰기), `GOOD_IN`은 `SONAS001In` 형태 + `@FixedList(size = 3) private List<SONAS003Item> items;`와 중첩 클래스 `SONAS003Item`. 테스트:
  - `good service passes` → `checkDaemon("d/service/SONAS003Service.java", GOOD_SERVICE, "SONAS003").problems` == `[]`
  - `good VO with a nested list passes` → `[]`
  - `Void output is refused` (`PBDaemonService<SONAS003In, Void>`) → 문제에 `PBDaemonService<SONAS003In, SONAS003Out>` 포함
  - `missing @ConditionalOnProperty` → `@ConditionalOnProperty`
  - `wrong havingValue "false"` → `havingValue`
  - `doExecute without @Transactional` → `@Transactional`
  - `public doExecute` → `protected`
  - `no TODO` → `TODO`
  - `online Inner wrapper` (`@FixedVo private Inner inner;` + `class Inner`) → `Inner wrapper`
  - `VO field without @FixedData` → `exactly one of @FixedData, @FixedVo, @FixedList`
  - `VO without @Schema passes` (requireSchema false 확인, `GOOD_IN`이 이미 @Schema 없음)
  - `unparsable new service` (`"class {"`) → `does not parse as Java`
  - `other files are ignored` → `checkDaemon("d/README.md", "x", "SONAS003").problems` == `[]`
- [ ] **Step 2: Run** — `bun test src/core/pb-daemon/__tests__/daemon-check.test.ts` → FAIL (모듈 없음)
- [ ] **Step 3: Implement** — superclass: `first(normal, "classExtends")` 하위 `classType` 텍스트(토큰 결합이라 공백 없음, `PBDaemonService<SONAS003In,SONAS003Out>`)와 비교. 메서드 수식자·반환형·매개변수는 `methodHeader`/`methodModifier`/`result`/`formalParameterList` 노드 텍스트로 판정.
- [ ] **Step 4: Run** — `bun test && bun run typecheck` → PASS (online `skeleton-check.test.ts` 포함 불변)
- [ ] **Step 5: Commit** — `git add src/core/pb-online/skeleton-check.ts src/core/pb-daemon && git commit -m "Add the structural check for generated daemon services and VOs"`

---

### Task 4: 데몬 워크플로우 (단계 그래프·게이트·리포트)

**Files:**
- Modify: `src/core/pb-online/workflow.ts` — 범용 헬퍼 export만: `toRelative`, `targetsOf`, `matchesPath`, `snapshotFiles` (동작 불변)
- Create: `src/core/pb-daemon/workflow.ts`
- Test: `src/core/pb-daemon/__tests__/workflow.test.ts`

**Interfaces:**
- Consumes: Task 1의 `isFailedResource`, `specIoGap`, `EMPTY_IO_MESSAGE`, `normalizeUri`; Task 2의 `DAEMON_SKILL_NAME`, `MCP_SERVER`; Task 3의 `checkDaemon`; `plan-gate`의 `SessionStore`, `awaitingReply`, `noteReply`, `takeAbort`, `MAX_WAIT_CALLS`; `localFileStamp`.
- Produces (Task 5가 사용, `StageWorkflow<DaemonSession>` 충족): `COMMAND_NAME`, `COMMAND_DESCRIPTION`, `COMMAND_TEMPLATE`, `STAGE_TOOL`, `STAGE_TOOL_DESCRIPTION`, `KB_TOOL`, `KB_TOOL_DESCRIPTION`, `REPORT_DIR`, `MAX_REWORK`, `STAGES: Record<DaemonStageId, Stage>`, `type DaemonStageId = "plan" | "execute" | "verify" | "report"`, `REQUIRED_INPUTS = { program_id, group_name, package_path, files }`, `startSession`, `getSession`, `endSession`, `noteUserMessage`, `takeAbortRequest`, `renderStageGuide(stage)`, `gateTool`, `noteToolResult(sessionId, tool, metadata, output, args?)`, `completeStage(sessionId, input: DaemonStageInput): string`, `interface DaemonStageInput { stage; note?; inputs?; user_approved?; result? }`.

pb-online과 같은 동작(그대로 옮김): 단계별 `blocked` 도구 거부, plan 대기 거부·중단, 실제 사용자 메시지 이후에만 승인, plan 밖 경로 쓰기 거부, bash 전후 스냅샷으로 plan 밖 변경 기록, verify pass 시 placeholder 잔존 + `checkDaemon` 검사 후 반려, 재작업 3회 초과 시 INCOMPLETE로 report.

데몬 고유:
- 단계 문구는 설계 §7 plan/execute/verify/report 그대로. guide 첫 줄 `[f-pb-fixed-daemon-code] Current stage: ${id} (plan → execute → verify → report)`.
- `submitPlan` 검사 순서: 누락 inputs → `emptyIo` → `fetched` → **세 파일 포함**(`files` 중 `${id}In.java`, `${id}Out.java`, `${id}Service.java`로 끝나는 항목이 각각 있어야 함, 없으면 `Rejected: files must include ${id}In.java, ${id}Out.java and ${id}Service.java`) → **이미 존재**(`files` 중 `fs.existsSync(path.resolve(cwd, f))`인 것이 있으면 `Rejected: these files already exist: … Tell the user which files exist and STOP; this command only creates new files. END YOUR TURN.`).
- `PLACEHOLDER`: Task 2 placeholder 목록.
- report: `note` 필수 → 리포트 작성 → `sessions.delete` → 반환 `Report written: ${file}\nWorkflow closed. Tell the user the generated files, the verification result, the report path and the application.yml registration guide below.\n${REGISTRATION_GUIDE(id)}`.
- 리포트 본문: 제목 `# f-pb-fixed-daemon-code 리포트`, online 섹션(요청, 프로그램, 검증 결과, 재작업 횟수, 생성 파일, 계획, 계획 외 변경, 검증, 구조 검사 불가) + `## 설정 등록 가이드 (application.yml 은 자동 수정하지 않았습니다)` + `REGISTRATION_GUIDE(id)` + `## 요약`.
- `REGISTRATION_GUIDE(id: string): string` = Task 2 템플릿의 두 줄 가이드와 같은 문구(`- daemon.queue.listeners[*].routing.services 에 "${id}": "${id}Service" 를 추가하세요.` / `- daemon.queue.enabled=true 인 프로파일에서만 이 서비스 빈이 생성됩니다.`).

- [ ] **Step 1: Write the failing tests** — pb-online `workflow.test.ts`의 구조(beforeEach에서 tmp cwd + 정상 명세 기록, `approvePlan`, `reachVerify`)를 따른다. 정상 명세는 `{"success":true,"data":{"inputMessage":{"fields":[…]},"outputMessage":{"fields":[…]}}}`. `INPUTS.files` = `d-daemon/src/main/java/x/daemon/model/vo/SONAS003In.java`, `…/SONAS003Out.java`, `…/service/SONAS003Service.java`. 테스트:
  - `stages are plan, execute, verify, report` → `Object.keys(STAGES)` 정확히 4개, guide에 `cleanup` 없음
  - `plan refuses missing package_path` → `package_path`
  - `plan refuses an empty-IO spec` → `FICO Admin`
  - `plan refuses an unfetched spec` → `not fetched`
  - `plan refuses files without the Out VO` → `SONAS003Out.java`
  - `plan refuses when a target file exists` → 파일을 tmp에 미리 만들고 제출 → `already exist`, 경로 포함, `plan` 미기록
  - `existence check matches absolute, ./ and backslash paths` → 같은 파일을 세 표기로 각각 제출해도 거부 (Review Focus 3)
  - `writes outside files are refused in execute`
  - `verify pass with a Void service goes back to execute` → 실제 파일 내용으로 `checkDaemon` 문제 반환, stage `execute`, rework 1
  - `rework limit leads to an INCOMPLETE report`
  - `report writes the file with the registration guide and closes the session` → 리포트에 `daemon.queue.listeners[*].routing.services`, `"SONAS003": "SONAS003Service"`; 반환에 같은 가이드; `getSession(SID)` undefined
  - `report needs a note`
  - `tools are refused while the plan waits; repeated calls request an abort` (MAX_WAIT_CALLS)
- [ ] **Step 2: Run** — `bun test src/core/pb-daemon/__tests__/workflow.test.ts` → FAIL
- [ ] **Step 3: Implement** — pb-online `workflow.ts`를 기준으로 작성하고 export한 헬퍼 4개를 import해 중복을 줄인다. `noteBashChanges`·`findFileProblems`·`writeReport`·`completeVerify`는 데몬 세션 타입으로 이 파일에 둔다.
- [ ] **Step 4: Run** — `bun test && bun run typecheck` → PASS
- [ ] **Step 5: Commit** — `git add src/core/pb-online/workflow.ts src/core/pb-daemon && git commit -m "Add the f-pb-fixed-daemon-code stage workflow"`

---

### Task 5: OpenCode 어댑터 등록

**Files:**
- Create: `src/adapters/opencode/pb-daemon.ts` — `export function createPbDaemonModule(input: PluginInput): OpenCodeModule`
- Modify: `src/adapters/opencode/modules.ts` — import 후 `factories`에 `createPbDaemonModule` (createPbOnlineModule 다음)
- Test: `src/adapters/opencode/__tests__/pb-daemon.test.ts`

**Interfaces:**
- Consumes: Task 4 export 전부, `workflowHooks(input, wf, { keepOnOtherCommand: true })`, `kbSearch(cwd, query)`.
- Produces: 도구 `f_pb_fixed_daemon_code_stage` (args: `stage: z.enum(["plan","execute","verify","report"])`, `note?`, `inputs?: {program_id?, group_name?, package_path?, files?: string[]}`, `user_approved?`, `result?: "pass"|"fail"`), `f_pb_fixed_daemon_code_kb_search` (args `query: string.min(1)`). `pb-online.ts`와 같은 모양.

- [ ] **Step 1: Write the failing tests** — `pb-online.test.ts` 구조를 따른다:
  - `registers the command around the skill` → template에 `f-pb-fixed-daemon-code`, `f_pb_fixed_daemon_code_stage`, `$ARGUMENTS`, `public class {ServiceId}Service` 미포함
  - `keeps a user-defined command of the same name`
  - `f-review, f-log and f-pb-fixed-online-code start nothing here`
  - `slash command starts the workflow for its session only`
  - `gate throws inside the workflow and is silent outside it`
  - `stage tool only offers four stages` → stage enum에 `cleanup` 없음 (도구 args 스키마 검사 또는 `cleanup` 호출 시 실패)
  - `online and daemon in the same session do not gate each other` → online 모듈과 daemon 모듈 생성, online 시작 → daemon `toolBefore("write")` 안 던짐; daemon 시작 → online은 `keepOnOtherCommand`라 세션 유지, 각자 자기 guide만 systemTransform에 추가 (Review Focus 4)
  - `createModules` 결과에 daemon 모듈 포함 (tools에 `f_pb_fixed_daemon_code_stage`)
- [ ] **Step 2: Run** — `bun test src/adapters/opencode/__tests__/pb-daemon.test.ts` → FAIL
- [ ] **Step 3: Implement** — `pb-online.ts`를 복사해 import 대상과 args만 바꾼다.
- [ ] **Step 4: Run** — `bun test && bun run typecheck` → PASS
- [ ] **Step 5: Commit** — `git add src/adapters/opencode && git commit -m "Register /f-pb-fixed-daemon-code in the OpenCode plugin"`

---

### Task 6: 빌드·버전·마무리 검증

**Files:**
- Modify: `package.json` (`"version": "0.2.6"` → `"0.2.7"`; 다른 곳에 버전 문자열이 있으면 `grep -rn "0\.2\.6" --exclude-dir=node_modules --exclude-dir=dist .`로 찾아 함께)

- [ ] **Step 1:** 버전 수정
- [ ] **Step 2: Full verification** — `bun test && bun run typecheck && bun run build` → 모두 성공, 실패 0
- [ ] **Step 3: 플러그인 스모크** — 빌드된 플러그인을 로드해 명령 목록에 `f-pb-fixed-daemon-code`가 있는지 확인 (기존 검증 방식: `bun -e`로 `dist` 플러그인을 import, `config` 훅 실행 후 `cfg.command` 키 출력). 기대: `f-pb-fixed-online-code`와 `f-pb-fixed-daemon-code` 둘 다.
- [ ] **Step 4: Commit** — `git add package.json && git commit -m "Bump to 0.2.7 for /f-pb-fixed-daemon-code"`
- [ ] **Step 5: 사용자에게 넘김** — 테스트 프로젝트 배포(`gdc fico-init`)와 on-stk-ord 실환경 실행은 fico-mcp 데몬 명세 등록 후 사용자가 진행. push하지 않는다.
