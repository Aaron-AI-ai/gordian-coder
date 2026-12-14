# /f-pb-batch-code Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `/f-pb-batch-code` 명령으로 FICO PB 배치 Job+Step(필요 시 DTO·Partitioner) 스켈레톤을 생성하고, 단계·입력·결과를 플러그인이 강제한다.

**Architecture:** `/f-pb-daemon-code`(`src/core/pb-daemon/`)와 같은 구조. 규칙·템플릿은 스킬 `assets/fico-ai/skills/f-pb-batch-code/`, 단계 그래프·plan 입력 검사·자바 구조 검사는 `src/core/pb-batch/`, OpenCode 연결은 `src/adapters/opencode/pb-batch.ts`. 반복 방지·승인 대기·idle 재개는 기존 `workflowHooks`/`plan-gate`를 그대로 쓴다.

**Tech Stack:** Bun, TypeScript strict, `java-parser`(기존 `pb-online/skeleton-check.ts` 헬퍼), `@opencode-ai/plugin`.

**Spec:** `docs/superpowers/specs/2026-12-04-f-pb-batch-code-design.md`

## Global Constraints

- 명령 `f-pb-batch-code`, 스킬 `f-pb-batch-code`, 도구 `f_pb_batch_code_stage` / `f_pb_batch_code_kb_search`, 리포트 `.fico/report/f-pb-batch-code/report-{stamp}/report.md`.
- 케이스 키워드: `chunk-db-to-db`, `chunk-csv-to-db`, `chunk-db-to-csv`, `chunk-fixed-to-db`, `chunk-json-to-db`, `tasklet-fixed-to-db`, `tasklet-select-db`.
- `parallel: true`는 `chunk-db-to-db`, `chunk-csv-to-db`, `chunk-fixed-to-db`, `chunk-json-to-db`만.
- 스킬 문서·템플릿의 프로젝트별 값은 모두 `{PascalCase}` 자리표시자. 실제 패키지(`kr.co.koscom...`)는 스킬 어디에도 쓰지 않는다 (단, `kr.co.openlabs.fico.framework...` 프레임워크 import는 고정값이라 허용).
- 새 파일만 생성. 기존 파일·`application.yml` 수정 금지.
- `MAX_REWORK = 3`, 세션 저장소 `SessionStore` 상한 50.
- 커밋 메시지에 Co-Authored-By 줄을 넣지 않는다 (사용자 규칙).
- 버전 bump는 이 계획 범위 밖 (머지 순서에 따라 결정).

## Review Focus

1. **자연어 요청이 두 케이스에 걸침** (예: "CSV 읽어서 DB에 넣고 병렬로") — plan에서 케이스를 정하지 못한 채 제출하면 `case` 누락으로 반려되고 메시지가 "묻고 턴 종료"를 지시해야 한다. → Task 6 테스트 `rejects a plan without case and tells the model to ask`.
2. **Job 이름이 `Job`으로 끝나지 않음** (`TradeBackup`) — 반려하고 `Job` 접미사를 요구. → Task 3 `validateNames`.
3. **mapper XML이 oracle에만 있고 postgres엔 없음** — 반려, 없는 폴더를 명시하고 `/f-db-access-mapper-gen` 안내. → Task 4 테스트.
4. **모델이 Windows 경로(`a\\b\\Job.java`)나 절대경로로 파일을 씀** — 정규화 후 계획 경로와 정확히 일치해야 통과. → Task 6 `normalizes backslash and absolute paths`.
5. **verify에서 모델이 pass를 냈지만 자리표시자 `{JobName}`이 남음** — 플러그인이 execute로 되돌림. → Task 5/6 테스트.

---

## File Structure

| 파일 | 책임 |
|---|---|
| `assets/fico-ai/skills/f-pb-batch-code/SKILL.md` | 트리거, 케이스 표, 단계 |
| `assets/fico-ai/skills/f-pb-batch-code/docs/*.md` | 케이스 선택·Job·Chunk·Tasklet·Partition·DTO·검증 규칙, 예시 프로젝트 문맥 |
| `assets/fico-ai/skills/f-pb-batch-code/templates/*.java` | 케이스별 템플릿 |
| `src/core/pb-online/names.ts` (수정) | `BATCH_SKILL_NAME` 등록 |
| `src/core/pb-batch/cases.ts` | 케이스 표, 이름 규칙, 케이스별 필수 입력, 기대 파일 목록 |
| `src/core/pb-batch/mapper-index.ts` | mapper XML/인터페이스 조회 (존재·dbms 폴더·runStartKey) |
| `src/core/pb-batch/batch-check.ts` | 생성된 자바 파일 구조 검사 |
| `src/core/pb-batch/workflow.ts` | 단계 그래프, 세션, gate, plan/verify/report |
| `src/adapters/opencode/pb-batch.ts` | 도구·훅 연결 |
| `src/adapters/opencode/modules.ts`, `pb-online.ts`, `pb-daemon.ts` (수정) | 모듈 등록, PB 명령 간 `endOn` |

---

### Task 1: 스킬 문서와 배포 등록

**Files:**
- Create: `assets/fico-ai/skills/f-pb-batch-code/SKILL.md`, `docs/batch-project-context.md`, `docs/case-selection.md`, `docs/pb-batch-job-rule.md`, `docs/pb-batch-chunk-step-rule.md`, `docs/pb-batch-tasklet-rule.md`, `docs/pb-batch-partition-rule.md`, `docs/pb-batch-dto-rule.md`, `docs/pb-batch-verification-rule.md`
- Modify: `src/core/pb-online/names.ts`
- Test: `src/adapters/opencode/__tests__/fico-setup.test.ts`

**Interfaces:**
- Produces: `BATCH_SKILL_NAME = "f-pb-batch-code"` (names.ts), `SKILL_NAMES`에 포함.

- [ ] **Step 1:** 워크트리에서 `bun install` (node_modules 없음). Run `bun test` → 기존 테스트 전부 PASS 확인.
- [ ] **Step 2: 실패 테스트** — fico-setup.test.ts에 daemon 블록과 같은 모양으로 `describe("batch skill")`: 가짜 assets에 `BATCH_SKILL_NAME/SKILL.md`("batch skill") 쓰고 설치 후 `skills/f-pb-batch-code/SKILL.md` 내용과 `rules/fico-overview.md` 존재를 assert. 244행 근처 fico-check stdout 목록에 `BATCH_SKILL_NAME` 추가.
- [ ] **Step 3:** Run `bun test src/adapters/opencode/__tests__/fico-setup.test.ts` → FAIL (import 없음).
- [ ] **Step 4:** names.ts에 `BATCH_SKILL_NAME` 추가·`SKILL_NAMES`에 포함. 스킬 문서 작성:
  - `SKILL.md` frontmatter `description`: 배치 Job/Step 스켈레톤 생성 트리거(한국어·영어 예: "배치 코드 만들어줘", "CSV 파일 DB 적재 배치"), DO NOT TRIGGER: online·daemon·Mapper·SQL. 본문: 케이스 키워드 표(Global Constraints), 입력(`job_name`, `case`, `parallel`, mapper ID, datasource, layout 또는 레이아웃 파일 경로), "Mapper·DB DTO는 생성하지 않음 → `/f-db-access-mapper-gen`", 단계별로 읽을 docs.
  - `case-selection.md`: 자연어 → 케이스 판단 표(입력원/출력처/방식 키워드), 애매한 예와 질문 예시("Chunk(대량, 부분 커밋)와 Tasklet(단순 1회) 중 어느 쪽인가요?"), 병렬은 Writer=DB만.
  - `pb-batch-dto-rule.md`: 레이아웃 필드 `{name, java_type, description, length?}`, fixed는 `@FixedData({Length})` 필수, csv `has_header`, 레이아웃 파일(md 표/csv/txt) 해석 규칙.
  - 나머지 규칙 문서는 참고 프로젝트(`on-stk-ord-batch`)의 구조를 `{}` 자리표시자로 옮긴다: 주석 헤더 형식, `JOB_NAME`/`STEP_NAME`/`STEP_BEAN_NAME` 상수, `@Qualifier` 연결, 업무 로직 구현부 시작/종료 주석 안에 `TODO`, 병렬 키(`startLine/endLine/runStartLine/runEndLine`, `startKey/endKey/runStartKey/runEndKey`).
  - `pb-batch-verification-rule.md`: spec §6 항목을 사람이 읽는 체크리스트로.
- [ ] **Step 5:** Run fico-setup 테스트 → PASS. `grep -rn "kr\.co\.koscom" assets/fico-ai/skills/f-pb-batch-code` → 결과 없음.
- [ ] **Step 6:** Commit `"f-pb-batch-code skill docs and fico-init registration"`.

### Task 2: 자바 템플릿

**Files:**
- Create in `assets/fico-ai/skills/f-pb-batch-code/templates/`: `ChunkJobTemplate.java`, `ParallelJobTemplate.java`, `PartitionerLineTemplate.java`, `PartitionerKeyTemplate.java`, `ChunkDbToDbStepTemplate.java`, `ChunkCsvToDbStepTemplate.java`, `ChunkDbToCsvStepTemplate.java`, `ChunkFixedToDbStepTemplate.java`, `ChunkJsonToDbStepTemplate.java`, `TaskletJobTemplate.java`, `TaskletFixedToDbTemplate.java`, `TaskletSelectDbTemplate.java`, `FileDtoTemplate.java`
- Create: `src/core/pb-batch/__tests__/fixtures.ts`
- Test: `src/core/pb-batch/__tests__/templates.test.ts`
- Modify: SKILL.md 템플릿 표

**Interfaces:**
- Produces: `fillTemplate(name: string, values?: Partial<Record<string, string>>): string` (fixtures.ts) — 템플릿을 읽어 기본값으로 모든 `{Name}`을 치환. 기본값: `PackagePath=x.batch`, `JobName=SampleJob`, `StepName=SampleStep`, `TaskletName=SampleTasklet`, `PartitionerName=ParallelSamplePartitioner`, `DtoName=SampleFileDto`, `DbDto=x.batch.model.dto.SampleDto`, `ReaderQueryId=x.batch.mapper.SampleMapper.selectSample`, `WriterStatementId=x.batch.mapper.SampleMapper.insertSample`, `ReaderDatasource=primary`, `WriterDatasource=primary`, `MapperInterface=x.batch.mapper.SampleMapper`, `MapperMethod=insertSample`, 나머지 `{\w+}` → `x`, `{Length}` → `1`.
- Produces: 템플릿 자리표시자 집합 (Task 5가 의존): `\{[A-Z][A-Za-z]*\}` 형태만 쓴다.

- [ ] **Step 1: 실패 테스트** `templates.test.ts`:
  - `every template parses after fill` — 각 템플릿 `parseUnit(fillTemplate(name)) !== null`.
  - `no project package leaks` — 원본에 `kr.co.koscom` 없음.
  - `only PascalCase placeholders` — 원본의 `{...}` 중 `{}`(로그 포맷), `{@`로 시작하는 Javadoc 태그를 제외하면 모두 `/^\{[A-Z][A-Za-z]*\}$/`.
  - `business logic TODO` — Step/Tasklet 템플릿 모두 `TODO` 포함.
- [ ] **Step 2:** Run `bun test src/core/pb-batch/__tests__/templates.test.ts` → FAIL.
- [ ] **Step 3:** 템플릿 작성. 참고 프로젝트 각 파일에서 주석 헤더·구조를 그대로 가져오고 값만 자리표시자로. 결정 사항:
  - Step은 `BaseChunk<{InputType}, {OutputType}>`; 파일→DB면 `execute()`가 `{DtoName}` → `{DbDto}` 변환 TODO 후 `return null; // TODO` 대신 `return new {OutputType}();` 형태로 컴파일되게.
  - DB 입력 Step의 reader `parameterValues`는 병렬 겸용: `Map.of("runStartKey", runStartKey, "runEndKey", runEndKey)`를 `@Value("#{stepExecutionContext[runStartKey]}")`에서 받고, 단독 실행용 `preProcess()` 기본값 채움 (참고 `FixedDataFileToDbStep.preProcess` 패턴).
  - CSV/Fixed Step reader: `linesToSkip`/`maxItemCount`를 `runStartLine`/`runEndLine`에서 계산(참고 코드), CSV는 `{HeaderLines}` 더함. JSON: `setCurrentItemCount`/`setMaxItemCount`.
  - `ParallelJobTemplate`: 참고 `ParallelFixedDataFileToDbJob`과 동일, `JOB_NAME = "Parallel{JobName}"`, `.partitioner({JobName}.STEP_NAME, ...)`.
  - Tasklet: `@Qualifier("{ReaderDatasource}SqlSession")`, `@Transactional(transactionManager = "{WriterDatasource}TransactionManager")`.
- [ ] **Step 4:** Run 테스트 → PASS.
- [ ] **Step 5:** Commit `"f-pb-batch-code Java templates"`.

### Task 3: 케이스 표와 이름 규칙

**Files:**
- Create: `src/core/pb-batch/cases.ts`
- Test: `src/core/pb-batch/__tests__/cases.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export const BATCH_CASES = ["chunk-db-to-db","chunk-csv-to-db","chunk-db-to-csv","chunk-fixed-to-db","chunk-json-to-db","tasklet-fixed-to-db","tasklet-select-db"] as const;
  export type BatchCase = (typeof BATCH_CASES)[number];
  export type FileFormat = "csv" | "fixed" | "json";
  export interface CaseSpec { kind: "chunk" | "tasklet"; reader: "db" | FileFormat; writer: "db" | "csv" | "none"; parallel: boolean }
  export const CASES: Record<BatchCase, CaseSpec>;
  export interface LayoutField { name: string; java_type: string; description: string; length?: number }
  export interface Layout { dto_name: string; format: FileFormat; source?: string; has_header?: boolean; fields: LayoutField[] }
  export interface BatchPlanInputs {
    job_name: string; case: BatchCase; parallel?: boolean; package_path: string;
    reader_query_id?: string; writer_statement_id?: string; mapper_method?: string; db_dto?: string;
    reader_datasource?: "primary" | "secondary"; writer_datasource?: "primary" | "secondary";
    layout?: Layout; files: string[];
  }
  export function stepName(job: string): string;        // "TradeBackupJob" → "TradeBackupStep"
  export function taskletName(job: string): string;     // "FixedDataFileToDbTaskletJob" → "FixedDataFileToDbTasklet", "LoadJob" → "LoadTasklet"
  export function partitionerName(job: string): string; // "TradeBackupJob" → "ParallelTradeBackupPartitioner"
  export function layoutFormat(c: BatchCase): FileFormat | null; // 파일 쪽 포맷 (db-to-csv → "csv")
  export function inputProblems(inputs: Partial<BatchPlanInputs>): string[]; // 사람이 읽는 누락/오류 목록, 비면 통과
  export function expectedFileSuffixes(inputs: BatchPlanInputs): string[];   // 패키지 디렉터리 기준 상대 접미사
  ```

- [ ] **Step 1: 실패 테스트** (`cases.test.ts`):
  - 이름 규칙 3개 함수의 위 예시값.
  - `inputProblems`: `{}` → `job_name`, `case`, `package_path`, `files` 모두 포함; `job_name: "TradeBackup"` → `"job_name must end with Job"` 포함; `case: "chunk-db-to-csv", parallel: true` → parallel 불가 메시지; `chunk-db-to-db`에 `reader_query_id`·`writer_statement_id`·`db_dto` 누락 각각; `tasklet-select-db`에 `mapper_method` 누락; `chunk-fixed-to-db`에 layout 필드 `length` 없음 → `"layout.fields[0].length"`; layout.format이 케이스와 다름(`chunk-csv-to-db` + `fixed`); 필드명 중복; `reader_datasource: "tertiary"`; 어떤 문자열 필드든 `{` 포함 → 해당 필드.
  - `expectedFileSuffixes`: `chunk-csv-to-db` 단일 → `["chunk/job/LoadJob.java","chunk/step/LoadStep.java","model/dto/LoadFileDto.java"]`(dto_name=LoadFileDto); 같은 입력 + parallel → 위 + `"partition/job/ParallelLoadJob.java"`, `"partition/ParallelLoadPartitioner.java"`; `tasklet-select-db` → `["tasklet/job/SelectJob.java","tasklet/step/SelectTasklet.java"]`.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** 구현. 필수 규칙: 항상 `job_name/case/package_path/files`; chunk & reader=db → `reader_query_id`; chunk & writer=db → `writer_statement_id`; chunk & (reader=db|writer=db) → `db_dto`; tasklet → `mapper_method`; `layoutFormat(case) !== null` → `layout`(format 일치, fields ≥ 1, fixed면 모든 length > 0, `dto_name`).
- [ ] **Step 4:** Run → PASS.
- [ ] **Step 5:** Commit `"pb-batch: case table, naming rules and plan input checks"`.

### Task 4: Mapper 조회

**Files:**
- Create: `src/core/pb-batch/mapper-index.ts`
- Test: `src/core/pb-batch/__tests__/mapper-index.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export interface StatementLookup { found: boolean; missingIn: string[]; bodies: string[] } // missingIn: dbms 폴더명들
  export function findStatement(cwd: string, fqId: string): StatementLookup; // fqId = "{namespace}.{id}"
  export function hasMapperMethod(cwd: string, fqMethod: string): boolean;    // "{FQ interface}.{method}" — .java 인터페이스에서 선언 탐색
  export function mapperProblems(cwd: string, inputs: BatchPlanInputs): string[]; // 위 둘을 케이스에 맞게 적용, 병렬+DB입력이면 모든 bodies에 #{runStartKey}·#{runEndKey}
  ```
- Consumes: `BatchPlanInputs`, `CASES` (Task 3).

- [ ] **Step 1: 실패 테스트** (임시 디렉터리에 `m-batch/src/main/resources/mapper/{oracle,postgres}/batch/S.xml`, `m-batch/src/main/java/x/batch/mapper/SMapper.java` 작성):
  - 두 폴더 모두에 `<mapper namespace="x.batch.mapper.SMapper"><select id="selectS">` → `found: true, missingIn: []`.
  - postgres에만 있음 → `found: false, missingIn: ["oracle"]`.
  - dbms 폴더 없이 `mapper/S.xml` 하나 → 그 파일만 기준으로 found.
  - `hasMapperMethod(cwd, "x.batch.mapper.SMapper.insertS")` 선언 있으면 true, 없으면 false.
  - `mapperProblems`: 병렬 `chunk-db-to-db`에서 select 본문에 `#{runStartKey}` 없음 → 메시지에 `runStartKey`와 `/f-db-access-mapper-gen` 포함; 없는 statement → `/f-db-access-mapper-gen` 포함.
  - `node_modules`, `build`, `.git`, `.fico` 아래 XML은 무시.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** 구현. XML은 정규식으로 `namespace="..."`와 `<(select|insert|update|delete)\s+id="..."[\s\S]*?</\1>` 추출 (XML 파서 의존성 추가 금지). dbms 폴더 = `mapper/` 바로 아래 디렉터리명; 하나의 namespace가 어떤 dbms 폴더에라도 있으면 그 namespace를 가진 모든 dbms 폴더 집합을 기준으로 `missingIn` 계산.
- [ ] **Step 4:** Run → PASS.
- [ ] **Step 5:** Commit `"pb-batch: mapper XML and interface lookup for plan checks"`.

### Task 5: 생성 코드 구조 검사

**Files:**
- Create: `src/core/pb-batch/batch-check.ts`
- Test: `src/core/pb-batch/__tests__/batch-check.test.ts`

**Interfaces:**
- Consumes: `pb-online/skeleton-check` 헬퍼(`parseUnit`, `readClass`, `kids`, `first`, `text`, `methodName`, `fieldAnnotations`, `fieldName`, `duplicateImports`, `parseError`), `fillTemplate` (Task 2), `BatchPlanInputs`, 이름 함수 (Task 3).
- Produces:
  ```ts
  export type BatchFileRole = "job" | "parallel-job" | "chunk-step" | "tasklet" | "partitioner" | "dto";
  export function roleOf(file: string, inputs: BatchPlanInputs): BatchFileRole | null; // 파일명으로 판별
  export function checkBatchFile(file: string, source: string, inputs: BatchPlanInputs): string[]; // 문제 목록
  ```

- [ ] **Step 1: 실패 테스트** — 각 역할마다 "채운 템플릿은 문제 0개" + 깨뜨린 변형 1개 이상:
  - 남은 `{JobName}` → `unreplaced placeholder`.
  - job: `extends BaseJob` 아님; `JOB_NAME` 값이 `job_name`과 다름; step 연결 `@Qualifier`가 `{StepName}.STEP_BEAN_NAME` 아님.
  - parallel-job: `JOB_NAME`이 `"Parallel" + job_name` 아님; `.partitioner(` 인자가 `{JobName}.STEP_NAME` 아님.
  - chunk-step: `BaseChunk<...>` 상속 없음; `STEP_BEAN_NAME` 없음; `execute`/`step` 메서드 없음; `queryId("...")` 문자열이 `reader_query_id`와 다름; `statementId` 동일; `@Qualifier("primarySqlSessionFactory")`인데 plan datasource가 secondary; 병렬일 때 `stepExecutionContext[runStart` 문자열 없음; TODO 없음.
  - tasklet: `BaseTasklet`/`FixedDataFileReadTasklet<...>` 상속 없음; `execute` 없음; fixed인데 `process` 없음.
  - partitioner: `implements Partitioner` 없음.
  - dto: fixed에서 `@FixedData` 빠진 필드; 필드명 집합이 `layout.fields`와 다름.
  - 중복 import.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** 구현. daemon-check.ts와 같은 방식(파서로 클래스·메서드·필드, 문자열 리터럴은 `text()` 비교). 자리표시자 검사는 `/\{[A-Z][A-Za-z]*\}/`.
- [ ] **Step 4:** Run → PASS.
- [ ] **Step 5:** Commit `"pb-batch: structural check of generated Job/Step/Tasklet/Partitioner/DTO"`.

### Task 6: 워크플로

**Files:**
- Create: `src/core/pb-batch/workflow.ts`
- Test: `src/core/pb-batch/__tests__/workflow.test.ts`

**Interfaces:**
- Consumes: Task 3·4·5; `plan-gate`(`SessionStore`, `awaitingReply`, `noteReply`, `takeAbort`, `MAX_WAIT_CALLS`); `pb-online/workflow`(`WRITES`, `Stage`, `snapshotFiles`, `targetsOf`, `toRelative`); `localFileStamp`.
- Produces (adapter와 `StageWorkflow` 계약): `COMMAND_NAME="f-pb-batch-code"`, `STAGE_TOOL="f_pb_batch_code_stage"`, `KB_TOOL="f_pb_batch_code_kb_search"`, `REPORT_DIR=".fico/report/f-pb-batch-code"`, `MAX_REWORK=3`, `SKILL_NAME`, `STAGES`, `COMMAND_DESCRIPTION="FICO PB 배치 Job/Step 스켈레톤 생성"`, `COMMAND_TEMPLATE`, `STAGE_TOOL_DESCRIPTION`, `KB_TOOL_DESCRIPTION`, `startSession`, `getSession`, `endSession`, `noteUserMessage`, `takeAbortRequest`, `renderStageGuide(stage)`, `gateTool(sid, tool, args): string | null`, `noteToolResult(sid, tool, metadata, output, args?)`, `completeStage(sid, input: BatchStageInput): string`; `BatchStageInput = { stage; note?; inputs?: Partial<BatchPlanInputs>; user_approved?; result?: "pass"|"fail" }`.

daemon workflow.ts를 출발점으로 복사하고 fico-mcp 명세 관련(fetched/emptyIo/specUri)을 제거한다. 다른 점:
- plan 단계 steps: 스킬 로드 → `docs/case-selection.md`로 케이스 결정(못 정하면 후보 제시·질문·턴 종료) → Job 이름 없으면 질문·턴 종료 → `-batch` 모듈·패키지 → Mapper 후보 제시(`*Mapper.java`, `mapper/**/*.xml`), 없으면 `/f-db-access-mapper-gen` 안내·턴 종료 → 파일 케이스면 레이아웃 파일 읽기 또는 필드 질문 → 제출 → 턴 종료 → 승인.
- `submitPlan` 검사 순서: `inputProblems` → 경로 정규화·프로젝트 밖 금지 → 각 `files`가 `{package_path를 /로}/` + `expectedFileSuffixes` 중 하나로 끝나고 기대 접미사가 모두 있는지(초과·누락 반려) → 이미 존재 반려 → `mapperProblems`. 반려 문구는 항상 "Find what the project can tell you. Ask the user for the rest and END YOUR TURN; do not guess."로 끝난다.
- `findFileProblems`: 계획한 모든 파일에 대해 존재 + `checkBatchFile`.
- execute 안내에 컴파일 예: `./gradlew :{module}:compileJava`.
- report: 생성 파일, 계획, 계획 외 변경, 검증, 실행 방법(`--spring.batch.job.name={JobName}`, 병렬이면 `Parallel{JobName}`와 `gridSize`·범위 잡 파라미터), 요약.

- [ ] **Step 1: 실패 테스트** (daemon workflow.test.ts 구조 그대로; 임시 cwd에 Task 4 형태의 mapper XML 준비):
  - `starts in plan and blocks writes and bash`.
  - `rejects a plan without case and tells the model to ask` — 결과에 `case`, `END YOUR TURN`.
  - `rejects files that do not match the case layout` — `chunk-db-to-db` 단일에 DTO 파일 추가 → 반려.
  - `rejects a statement missing from a dbms folder` — `/f-db-access-mapper-gen` 포함.
  - `waits for the user after a plan` — 다른 도구 호출 거부, `awaitingCalls` 증가.
  - `execute only writes planned files` / `normalizes backslash and absolute paths`.
  - `verify pass with an unreplaced placeholder goes back to execute`.
  - `verify pass with filled templates writes the report and closes` — Task 2 `fillTemplate` 값으로 파일 작성; 리포트에 `--spring.batch.job.name=` 포함, 세션 사라짐.
  - `rework limit reports INCOMPLETE`.
  - `bash outside the plan is listed in the report`.
- [ ] **Step 2:** Run `bun test src/core/pb-batch` → FAIL.
- [ ] **Step 3:** 구현.
- [ ] **Step 4:** Run → PASS.
- [ ] **Step 5:** Commit `"pb-batch: stage workflow for /f-pb-batch-code"`.

### Task 7: OpenCode 어댑터·등록·전체 검증

**Files:**
- Create: `src/adapters/opencode/pb-batch.ts`
- Modify: `src/adapters/opencode/modules.ts`, `src/adapters/opencode/pb-online.ts:28`, `src/adapters/opencode/pb-daemon.ts` (`endOn`)
- Test: `src/adapters/opencode/__tests__/pb-batch.test.ts`

**Interfaces:**
- Consumes: Task 6 exports, `workflowHooks`, `kbSearch`.
- Produces: `createPbBatchModule(input: PluginInput): OpenCodeModule`.

- [ ] **Step 1: 실패 테스트** (pb-daemon.test.ts 복제·치환):
  - 명령 등록(설명 `"FICO PB 배치 Job/Step 스켈레톤 생성"`, 템플릿에 `f-pb-batch-code`, `STAGE_TOOL`, `$ARGUMENTS`).
  - 같은 이름의 사용자 명령 유지.
  - f-review·f-log·online·daemon 명령은 batch 세션을 시작하지 않음.
  - batch 명령 실행 후 online 명령 실행 → batch 세션 종료; 반대로 batch 실행 → online·daemon 세션 종료.
  - stage 도구의 `inputs` 스키마가 `layout.fields[].length`를 받음.
  - `createModules`에 batch 도구 두 개 포함.
- [ ] **Step 2:** Run → FAIL.
- [ ] **Step 3:** `pb-daemon.ts`를 출발점으로 구현. zod 스키마: `inputs`는 Task 3 `BatchPlanInputs` 모양 그대로(전부 optional, `case`는 `z.enum(BATCH_CASES)`, datasource는 `z.enum(["primary","secondary"])`). `endOn: [ONLINE_COMMAND, DAEMON_COMMAND]`; online·daemon의 `endOn`에 batch `COMMAND_NAME` 추가. modules.ts `factories`에 추가.
- [ ] **Step 4:** Run `bun test` (전체) → PASS, `bun run typecheck` → 오류 0, `bun run build` → 성공.
- [ ] **Step 5:** Commit `"OpenCode wiring for /f-pb-batch-code"`.
