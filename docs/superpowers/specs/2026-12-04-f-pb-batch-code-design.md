# /f-pb-batch-code 설계

2026-12-04 · 브랜치 `worktree-batch-skeleton`

## 의도

FICO PB 배치 모듈(`*-batch`)에 새 배치 Job의 스켈레톤(Job + Step, 필요 시 DTO·Partitioner)을 생성한다.
개발자는 케이스만 고르고 업무 로직 TODO만 채우면 되게 한다. 코드 스타일 기준은 `on-stk-ord/on-stk-ord-batch`.

규칙·예시·템플릿은 스킬(`assets/fico-ai/skills/f-pb-batch-code/`)이, 단계 진행과 기계 검사는 플러그인이 맡는다.
`/f-pb-daemon-code`, `/f-pb-fixed-online-code`와 같은 역할 분담이다. DeepSeek 계열 모델의 실수(입력 추측, 자리표시자 방치, 계획 외 파일 작성, 같은 도구 무한 반복)를 플러그인이 막는다.

## 목표

- 지원 케이스 (키워드는 plan 입력 `case` 값)

  | 키워드 | 방식 | 참고 코드 |
  |---|---|---|
  | `chunk-db-to-db` | Chunk | `chunk/job/DbToDbJob`, `chunk/step/DbToDbStep` |
  | `chunk-csv-to-db` | Chunk | `CsvFileToDbJob/Step` |
  | `chunk-db-to-csv` | Chunk | `DbToCsvFileJob/Step` |
  | `chunk-fixed-to-db` | Chunk | `FixedDataFileToDbChunkJob`, `FixedDataFileToDbStep` |
  | `chunk-json-to-db` | Chunk | `JsonFileToDbJob/Step` |
  | `tasklet-fixed-to-db` | Tasklet | `tasklet/job/FixedDataFileToDbTaskletJob`, `FixedDataFileToDbTasklet` |
  | `tasklet-select-db` | Tasklet | `SelectDbJob`, `SelectDbTasklet` |

- 병렬 옵션 `parallel: true`: **Writer가 DB인 Chunk 케이스만** (`chunk-db-to-db`, `chunk-csv-to-db`, `chunk-fixed-to-db`, `chunk-json-to-db`). 참고 코드 `partition/job/ParallelFixedDataFileToDbJob`, `partition/ParallelFixedDataFileToDbPartitioner`.
- 입력은 키워드(인자)든 자연어든 받는다. LLM이 자연어를 위 케이스로 매핑하고, 하나로 정할 수 없으면 plan에서 사용자에게 묻고 턴을 끝낸다.
- Job 이름: 입력에 없으면 plan에서 묻고 턴을 끝낸다. 추측 금지.
- Mapper: 입력에 있으면 사용, 없으면 프로젝트의 Mapper(Java 인터페이스 + XML)에서 후보 쿼리 ID를 제안하고 사용자가 고르게 한다. 맞는 쿼리가 없으면 `/f-db-access-mapper-gen`으로 먼저 만들라고 안내하고 턴을 끝낸다.
- 파일 레이아웃 DTO: 파일이 관련된 케이스(CSV/Fixed/JSON 입력, CSV 출력)는 이 명령이 DTO를 새로 만든다. 레이아웃은 (1) 인자로 레이아웃 파일 경로를 받으면 그 파일을 읽어서, (2) 없으면 plan에서 사용자에게 필드를 직접 입력받는다.

## 비목표

- Mapper 인터페이스·XML·DB DTO 생성 (→ `/f-db-access-mapper-gen`)
- 기존 파일 수정, `application.yml`·잡 파라미터 설정 파일 수정 (리포트에 가이드로만)
- 병렬 DB→CSV, 파티션 파일 병합
- DB 키 범위 자동 조회(min/max 쿼리)
- fico-mcp 연동 (배치는 FICO 프로그램 명세가 없음)

## 반(反)목표 — 동작해도 실패로 보는 것

- 사용자가 주지 않은 Job 이름·케이스·mapper ID를 모델이 지어내서 진행
- 존재하지 않는 `queryId`/`statementId`/Mapper 메서드를 참조하는 코드 생성
- 스킬 문서의 예시 패키지(`kr.co.koscom.pb...`)가 생성 코드에 그대로 들어감
- 같은 거부를 반복하며 턴이 끝나지 않음

## 제약

- 스킬의 규칙·예시·템플릿에서 프로젝트별로 바뀌는 값은 모두 `{}` 자리표시자: `{basePackage}`, `{JobName}`, `{StepName}`, `{DtoName}`, `{MapperNamespace}`, `{QueryId}`, `{SqlSessionFactory}` 등. 생성 결과에 `{...}`가 남으면 verify 실패.
- Job과 Step은 항상 함께 생성 (Job만, Step만 생성 없음).
- 새 파일만 생성. 계획한 파일이 이미 있으면 plan 반려.
- 반복 방지·승인 대기 차단·재작업 한도는 기존 공용 모듈(`plan-gate`, `workflow-module`, `repeat-guard`)을 그대로 사용.
- OpenCode 어댑터만 (online/daemon과 동일).

## 접근 방식 (검토한 것)

| | 방식 | 장점 | 단점 |
|---|---|---|---|
| **A (선택)** | daemon 워크플로를 본떠 `src/core/pb-batch/` 새로 작성 | 검증된 틀, 기존 기능 무영향 | online·daemon과 유사 코드 한 벌 추가 |
| B | 공통 PB 워크플로 엔진 추출 후 batch를 설정으로 | 중복 감소 | 실환경 검증된 online·daemon 동시 수정 위험. batch 안정화 후 별도로 |
| C | 플러그인이 템플릿을 직접 렌더링, LLM은 plan·TODO만 | 모델 실수 최소 | 규칙이 플러그인 코드로 이동 → 스킬 표준·타 agent 호환 깨짐 |

사용자가 A를 선택.

## 결정된 사항

### 1. 단계 (plan → execute → verify → report)

daemon과 같은 그래프. verify fail은 execute로, 재작업 한도 `MAX_REWORK = 3` 초과 시 INCOMPLETE 리포트.

- **plan** — 쓰기·bash 차단.
  1. `f-pb-batch-code` 스킬 로드, `docs/`와 `rules/` 읽기.
  2. 케이스 결정. 자연어가 둘 이상 케이스에 맞거나 어느 것에도 안 맞으면 후보를 보여 주고 질문 후 턴 종료.
  3. Job 이름 없으면 질문 후 턴 종료.
  4. `-batch` 모듈과 base package 탐색.
  5. Mapper: 프로젝트의 `*Mapper.java`와 `mapper/**/*.xml`에서 후보 제시. 없으면 `/f-db-access-mapper-gen` 안내 후 턴 종료.
  6. 레이아웃 DTO가 필요한 케이스면 레이아웃 파일을 읽거나 필드를 질문.
  7. `f_pb_batch_code_stage`에 `note`(계획) + `inputs` 제출 → 턴 종료 → 사용자 승인 후 `user_approved=true`.
- **execute** — 계획한 `files`만 쓰기 허용(정확 일치), bash는 전후 스냅샷으로 계획 외 변경을 리포트에 기록. KB 검색 도구로 `BaseJob`/`BaseChunk`/`BaseTasklet`/`BaseCsvFileReader` 등 확인 권장. 가능하면 `./gradlew :{module}:compileJava`.
- **verify** — 읽기 전용. 모델이 `docs/pb-batch-verification-rule.md` 적용 후 `result` 제출. `pass`면 플러그인이 기계 검사(아래 4) 수행, 문제 있으면 execute로.
- **report** — `.fico/report/f-pb-batch-code/report-{stamp}/report.md` 작성, 세션 종료. 생성 파일, 업무 로직 TODO, 실행 방법(`--spring.batch.job.name={JobName}`), 병렬이면 잡 파라미터(`gridSize`, 범위) 안내.

### 2. plan 입력 (`inputs`)

| 필드 | 필수 | 설명 |
|---|---|---|
| `job_name` | 항상 | 예: `TradeHistoryBackupJob`. `Job`으로 끝나야 함 |
| `case` | 항상 | 위 키워드 중 하나 |
| `parallel` | 선택(기본 false) | Writer가 DB인 Chunk 케이스만 true 허용 |
| `package_path` | 항상 | `-batch` 모듈 base package |
| `reader_query_id` | DB 입력 케이스 | `{namespace}.{id}` 전체 |
| `writer_statement_id` | DB 출력 케이스 | `{namespace}.{id}` 전체 |
| `mapper_method` | Tasklet 케이스 | `{MapperInterface}.{method}` |
| `db_dto` | Chunk의 DB 입력·출력 케이스 | 기존 DB DTO 클래스 FQN. Tasklet은 받지 않음 (mapper 메서드 시그니처를 따름) |
| `reader_datasource` | DB 입력 케이스 | `primary` \| `secondary`, 기본 `primary` (사용자 결정) |
| `writer_datasource` | DB 출력 케이스 | `primary` \| `secondary`, 기본 `primary` (사용자 결정) |
| `layout` | 파일 관련 케이스 | `{ dto_name, format: fixed|csv|json, source?: 레이아웃 파일 경로, fields: [{ name, java_type, description, length? }] }` |
| `files` | 항상 | 생성할 파일의 프로젝트 상대 경로 전체 |

플러그인 plan 검사 (실패 시 반려 + 무엇이 빠졌는지):
- 필수 필드 누락, `{`/`}` 포함 → 반려 ("묻고 턴 종료" 지시 포함).
- `case`가 키워드 목록 밖 → 반려.
- `parallel=true`인데 Writer가 DB가 아닌 케이스 → 반려.
- `reader_query_id`/`writer_statement_id`가 프로젝트 mapper XML의 `namespace` + `id`로 실제 존재하는지 확인. XML이 `mapper/{dbms}/**`처럼 DB별 폴더로 나뉘어 있으면 **모든 dbms 폴더**에 있어야 통과 (빌더 판단: 한쪽만 있으면 다른 프로파일에서 실행 실패). 없으면 `/f-db-access-mapper-gen` 안내와 함께 반려.
- 병렬 + DB 입력이면 모든 dbms 폴더의 reader 쿼리 본문에 `#{runStartKey}`와 `#{runEndKey}`가 있어야 함. 없으면 같은 안내로 반려.
- `reader_datasource`/`writer_datasource`는 `primary`/`secondary`만 허용.
- Tasklet의 `mapper_method`가 해당 Mapper 인터페이스에 선언돼 있는지 확인.
- `layout.format=fixed`면 모든 필드에 `length` > 0. 필드 이름 중복 금지.
- `files`가 케이스별 기대 구성과 맞는지 (아래 3). 이미 존재하는 파일이 있으면 반려. 프로젝트 밖 경로 반려.

### 3. 생성 파일 (패키지 배치는 참고 프로젝트를 따름)

| 케이스 | 파일 |
|---|---|
| Chunk 단일 | `chunk/job/{JobName}.java`, `chunk/step/{StepName}.java` (+ 파일 케이스면 `model/dto/{DtoName}.java`) |
| Chunk 병렬 | 위 전부 + `partition/job/Parallel{JobName}.java`, `partition/Parallel{StepName 기반}Partitioner.java` (사용자 결정: 4개 + DTO) |
| Tasklet | `tasklet/job/{JobName}.java`, `tasklet/step/{TaskletName}.java` (+ fixed면 DTO) |

- `{StepName}` = Job 이름 끝의 `Job`을 `Step`으로 바꾼 것.
- `{TaskletName}` = Job 이름 끝의 `Job`을 떼고, 남은 이름이 `Tasklet`으로 끝나지 않으면 `Tasklet`을 붙임 (`FixedDataFileToDbTaskletJob` → `FixedDataFileToDbTasklet`) (빌더 판단).
- 병렬: 단독 Job과 병렬 Job이 같은 worker Step을 공유. 병렬 Job은 참고 코드처럼 단독 Job의 `STEP_NAME`으로 `.partitioner(...)`를 건다. `job_name`은 단독 Job 이름이고 병렬 Job은 `Parallel{JobName}`.
- 파일 DTO는 항상 새로 생성 (사용자 결정 A). 기존 DB DTO 재사용 옵션은 두지 않음.

### 3-1. Tasklet 입력 (빌더 판단)

- `tasklet-select-db`: `mapper_method`만. 조회 결과 타입은 mapper 메서드 반환 타입을 따름.
- `tasklet-fixed-to-db`: `layout` + `mapper_method`. `FixedDataFileReadTasklet<레이아웃DTO>`의 `process()`에서 레이아웃 DTO → mapper 파라미터 변환은 TODO.
- Tasklet은 참고 코드처럼 `@Qualifier("{datasource}SqlSession") SqlSession`에서 `getMapper()`로 Mapper를 얻고 `@Transactional(transactionManager = "{datasource}TransactionManager")`. datasource는 기본 primary.

### 4. 병렬 설계

- 공통: Job이 Partitioner·PartitionHandler 빈을 만들고(`@JobScope`, `getPartitionHandler(step, gridSize)`), worker Step이 `stepExecutionContext`의 범위를 읽는다. Step의 `preProcess()`는 범위 값이 없으면 0으로 채워 단독 실행도 가능하게 한다(참고 코드 패턴).
- Fixed·CSV 입력: 잡 파라미터 `startLine`/`endLine`, 컨텍스트 `runStartLine`/`runEndLine` → reader의 `linesToSkip`, `maxItemCount`. CSV 헤더가 있으면 skip +1.
- JSON 입력: 같은 키 이름이지만 항목 순번 → `JsonItemReader`의 `currentItemCount`/`maxItemCount`.
- DB 입력: 잡 파라미터 `startKey`/`endKey`, 컨텍스트 `runStartKey`/`runEndKey` → `MyBatisPagingItemReader.parameterValues`.

### 5. DTO 구성

파일 DTO와 DB DTO가 다르면 Step은 `BaseChunk<파일DTO, DB DTO>`(또는 반대)이고 `execute()` 변환부는 TODO로 둔다. 같은 경우(DB→DB)는 `BaseChunk<DbDto, DbDto>`.

### 6. verify 기계 검사 (자바 파서, `pb-online/skeleton-check`의 헬퍼 재사용)

- 남은 `{...}` 자리표시자 없음.
- Job: `BaseJob` 상속, `JOB_NAME` 상수 = `job_name`, `@Bean(JOB_NAME) job()`, step 빈 연결이 생성한 Step의 `STEP_BEAN_NAME`(Chunk) 또는 Tasklet 타입(Tasklet)을 가리킴.
- Chunk Step: `BaseChunk<I,O>` 상속, `STEP_BEAN_NAME` 상수, `execute()`와 `step()` 존재, 참조하는 `queryId`/`statementId` 문자열이 plan 값과 같음.
- Tasklet: `BaseTasklet` 또는 `FixedDataFileReadTasklet<T>` 상속, `execute(StepContribution, ChunkContext)` 존재, fixed면 `process(T)` 존재.
- 병렬: Partitioner가 `Partitioner` 구현, 병렬 Job의 `JOB_NAME` = `Parallel{job_name}`, Step이 `stepExecutionContext[run...]`을 읽음.
- Reader/Writer가 쓰는 SqlSessionFactory Qualifier가 plan의 datasource와 일치.
- DTO: fixed면 모든 필드에 `@FixedData(n)`, 필드 목록이 plan `layout.fields`와 일치.
- 업무 로직 구현부 TODO 주석 존재.
- 중복 import 없음.

### 7. 등록 지점

- `src/core/pb-online/names.ts`: `BATCH_SKILL_NAME = "f-pb-batch-code"`를 `SKILL_NAMES`에 추가 → `gdc fico-init`이 스킬을 배포.
- `src/adapters/opencode/modules.ts`: `createPbBatchModule` 등록. online·daemon과 서로 `endOn`에 넣어 PB 명령끼리 남은 세션을 정리.
- 도구: `f_pb_batch_code_stage`, `f_pb_batch_code_kb_search`.
- 버전 bump는 머지 순서에 따라 결정 (0.2.9는 `f-pb-fico-utils-guide`가 선점).

### 8. 스킬 구성

```
f-pb-batch-code/
  SKILL.md                       # 트리거, 케이스 키워드 표, 단계
  docs/batch-project-context.md  # 예시 프로젝트 구조 (모두 {} 표기)
  docs/case-selection.md         # 자연어 → 케이스 판단 기준, 애매할 때 질문 예시
  docs/pb-batch-job-rule.md
  docs/pb-batch-chunk-step-rule.md
  docs/pb-batch-tasklet-rule.md
  docs/pb-batch-partition-rule.md
  docs/pb-batch-dto-rule.md      # 레이아웃 → DTO, 레이아웃 파일 해석
  docs/pb-batch-verification-rule.md
  templates/*.java               # 케이스별 Job/Step, Partitioner, DTO 템플릿
  rules/                         # 공용 주석 템플릿 (online·daemon과 동일)
```

## 빌더에게 남긴 것

- 템플릿의 세부 문구, 주석 헤더 (참고 코드의 헤더 형식 유지).
- `BaseCsvFileReader`/`BaseJsonFileReader`/`BaseCsvFileWriter`가 요구하는 DTO 어노테이션과 skip 설정 방법 — 프레임워크 KB와 참고 코드로 확인.
- 자연어 → 케이스 판단 문구.
