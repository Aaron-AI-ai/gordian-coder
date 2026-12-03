# /f-sql-query-gen 설계: 기존 sql-query-gen 스킬을 단계 강제 명령으로 이전

- 작성일: 2026-12-03
- 브랜치: `worktree-sql-query-gen`
- 원본: `assets/fico-ai/skills/sql-query-gen/` (SKILL.md, docs/ 규칙 4개, templates/ SQL 4개)
- 참조 구현: `/f-pb-fixed-daemon-code` (`src/core/pb-daemon/workflow.ts`, `src/adapters/opencode/pb-daemon.ts`)

## 1. 의도

기존 `sql-query-gen` 스킬은 다음 순서를 스킬 문서로만 안내한다.
규칙 읽기 → fico-mcp 스키마 조회 → 템플릿 선택 → SQL 생성 → 검증.
모델이 스키마 조회를 건너뛰거나 검증을 생략해도 막을 장치가 없다.
이 작업은 스킬을 `/f-sql-query-gen` 명령으로 옮기고 플러그인이 단계를 강제하게 만든다.

플러그인은 SQL 작성 규칙을 갖지 않는다. 규칙과 템플릿은 스킬에 남는다.
`gdc fico-init`이 스킬을 배포하고, 플러그인은 단계 순서와 기계적 검사, 리포트 저장을 맡는다.
pb-online, daemon과 같은 역할 분담이다.

## 2. 목표 / 비목표 / 반목표

**목표**
- 새 슬래시 명령 `/f-sql-query-gen` (OpenCode 플러그인 모듈)
- 4단계 강제: plan → generate → verify → report (report에서 세션 종료)
- 스킬 폴더를 `f-sql-query-gen`으로 바꾸고 `SKILL_NAMES`에 넣어 `gdc fico-init`/`fico-check`가 배포·점검
- 생성한 SQL은 응답 화면에 보여 주고 `.fico/report/f-sql-query-gen/report-<시각>/report.md`에 저장

**비목표**
- Mapper XML, DAO, DTO 등 Java 코드 생성 (원본 스킬과 동일하게 금지)
- 프로젝트 소스 파일에 SQL 반영
- 실제 DB에서 SQL 실행·EXPLAIN
- MCP·Cline 어댑터 (OpenCode만, 다른 f- 명령과 동일)

**반목표** (동작해도 실패로 본다)
- 스키마 조회 없이, 또는 실패한 조회 결과로 컬럼을 지어낸 SQL
- 조회하지 않은 테이블을 쓰는 SQL
- 프로젝트 파일을 쓰거나 고치는 것 (리포트는 플러그인이 쓴다)

## 3. 결정 사항 (2026-12-03 사용자 확인)

| 항목 | 결정 |
|---|---|
| 명령·스킬 이름 | `/f-sql-query-gen`, 스킬 폴더 `f-sql-query-gen` |
| 산출물 | 화면 출력 + 리포트 저장. 소스 파일은 건드리지 않음 |
| 단계 | plan → generate → verify → report |

옛 `sql-query-gen` 폴더는 `RETIRED_SKILL_NAMES`에 넣지 않는다.
`gdc fico-init`이 설치한 적 없는 폴더라서, 사용자가 fico-ai 표준 설치로 받은 사본일 수 있기 때문이다.

## 4. 워크플로우

```
plan → generate → verify ─pass→ report (세션 종료)
          ↑________fail____|   (재작업 3회 초과 시 미완료로 report)
```

모든 단계에서 파일 쓰기 도구(write, edit, apply_patch 등 `WRITES`)와 bash를 막는다.
`task`도 막아 서브에이전트로 우회하지 못하게 한다.

### plan (사용자 승인 필요)
1. 스킬을 로드하고 `docs/sql-query-rule.md`를 읽는다. 스킬이나 fico-mcp가 없으면 `gdc fico-check` 안내 후 중단.
2. 요청에 DB 종류나 요구사항이 없으면 사용자에게 묻고 턴을 끝낸다.
3. `fico://databases`로 `db_id`와 `dbms`를 확인한다.
4. `fico://databases/{db_id}/tables/{table1,table2}/info`로 스키마를 조회한다.
   실패하면 오류를 알리고 턴을 끝낸다.
5. 계획을 `note`로 제출한다. `inputs`는 `db_id`, `dbms`(oracle | postgresql), `tables`, `query_types`(select | insert | update | delete).
6. 사용자가 승인하면 `user_approved=true`.

플러그인 검사: `inputs`의 모든 테이블이 이 세션에서 성공한 table info 조회에 들어 있어야 한다.
조회 URI의 `db_id`와 쉼표로 나눈 테이블 이름을 대소문자 무시로 기록해 대조한다.
빠진 테이블이 있으면 제출을 거부한다.

### generate
1. `query_types`에 맞는 `templates/*.sql`을 읽는다.
2. 규칙·스키마·템플릿대로 SQL을 쓰고 응답에 보여 준다. 문장 사이는 `;`로 구분한다.
3. `sql` 인자로 SQL 전체를 제출한다. 비어 있으면 거부한다.

### verify (읽기 전용)
1. `docs/sql-query-verification-rule.md`와 `dbms`별 규칙 파일을 적용한다.
2. `result`와 `note`(규칙별 결과)를 제출한다. `fail`이면 generate로 돌아간다.
3. `pass`일 때 플러그인이 `sql-check.ts`로 기계 검사를 하고, 문제가 있으면 generate로 돌려보낸다.

### report
`note`(요약)를 받아 리포트를 쓰고 세션을 닫는다.
리포트에는 요청, DB, 테이블, 계획, 최종 SQL(```sql 블록), 검증 결과, 재작업 횟수, 요약이 들어간다.

## 5. 기계 검사 (`src/core/sql-gen/sql-check.ts`)

입력은 제출한 SQL 문자열과 계획한 테이블 목록이다. 반환은 문제 문자열 배열이다.
주석(`--`, `/* */`)과 `<![CDATA[`, `]]>`를 지운 뒤 `;`로 문장을 나눈다. 빈 문장은 버린다.

| 검사 | 근거 규칙 |
|---|---|
| DDL(`DROP`, `TRUNCATE`, `ALTER`, `CREATE`)로 시작하는 문장 | sql-query-rule 2.2 |
| `${` 사용 | 2.1 (`#{}`만 허용) |
| SELECT의 `SELECT *` 또는 `alias.*` | 1.1 |
| SELECT에 `WHERE 1=1` 없음 | 2.4 |
| UPDATE·DELETE에 `WHERE` 없음 | verification-rule 4 |
| UPDATE·DELETE에 `1=1` 있음 | 2.4 |
| `FROM`·`JOIN`·`INTO`·`UPDATE` 뒤 테이블이 계획 목록에 없음 (스키마 접두어 무시, 대소문자 무시) | verification-rule 3 |
| 템플릿 자리표시자 `table_name`, `column1`, `value1`, `param1`이 남음 | templates |

컬럼 존재 여부와 타입 호환은 모델이 verify에서 스키마와 대조한다.
SQL 파서 없이 정규식으로 판정할 수 있는 항목만 플러그인이 맡는다.

## 6. 구성 요소

| 파일 | 내용 |
|---|---|
| `assets/fico-ai/skills/f-sql-query-gen/` | `git mv`로 옮긴 원본. `SKILL.md`만 단계에 맞게 다시 씀. docs·templates는 그대로 |
| `src/core/pb-online/names.ts` | `SQL_SKILL_NAME = "f-sql-query-gen"`, `SKILL_NAMES`에 추가 |
| `src/core/sql-gen/workflow.ts` | 단계 그래프·세션 상태·gate·completeStage·리포트 (daemon 구조를 따름) |
| `src/core/sql-gen/sql-check.ts` | §5 기계 검사 |
| `src/adapters/opencode/sql-gen.ts` | 명령·단계 도구 등록, `workflowHooks` 연결 |
| `src/adapters/opencode/modules.ts` | factory 등록 |
| `package.json` | 버전 0.2.8 |

## 7. 테스트 (TDD)

- `sql-check.test.ts`: §5 표의 각 행마다 걸리는 예와 통과하는 예. 템플릿 4개 형태의 정상 SQL은 문제 0건.
- `workflow.test.ts`: 스키마 미조회·실패 조회·일부 테이블만 조회 시 plan 거부, 승인 전 도구 차단, 모든 단계에서 write·bash 차단, 빈 `sql` 거부, verify pass에서 기계 검사 실패 시 generate 복귀, 재작업 한도, report가 SQL이 든 파일을 쓰고 세션을 닫음.
- `sql-gen.test.ts` (adapter): 명령 등록, 같은 이름 사용자 명령 유지, 다른 명령에서 세션 미시작.
- `fico-setup.test.ts`: `f-sql-query-gen` 설치 확인, 옛 `sql-query-gen` 관련 단언 정리.

## 8. 실환경 검증

`~/workspace/fico/test-projects/on-test-lab`에서 OpenCode로 `/f-sql-query-gen`을 실행한다.
`gdc fico-init`으로 스킬을 배포하고 플러그인은 이 워크트리의 dist를 가리키게 한다.
fico-mcp의 local 프로필 DB(PostgreSQL)가 떠 있어야 스키마 조회가 된다.
확인 항목: 스키마 조회 강제, 승인 대기, SQL 화면 출력, 기계 검사, 리포트 파일 생성, 프로젝트 파일 무변경.
