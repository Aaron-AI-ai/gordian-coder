# /f-db-access-mapper-gen 설계: db-access-mapper-gen 스킬을 단계 강제 명령으로 이전

- 작성일: 2026-12-04
- 브랜치: `worktree-db-access-mapper-gen`
- 원본: `assets/fico-ai/skills/db-access-mapper-gen/` (SKILL.md, docs/ 규칙 8개, templates/ 10개)
- 참조 구현: `/f-pb-fixed-online-code` (기존 파일 수정 허용·기존 코드 보존), `/f-pb-daemon-code` (구조·리포트에서 세션 종료)

## 1. 의도

SQL을 받아 MyBatis DB Access Layer 코드(Mapper 인터페이스 메서드, Mapper XML 매핑, Parameter/Result DTO)를 만든다.
지금은 스킬 문서로만 순서를 안내해서 모델이 검증을 생략하거나 계획 밖 파일을 고쳐도 막을 수 없다.
online·daemon과 같은 역할 분담으로 옮긴다: 규칙·템플릿은 스킬(`gdc fico-init` 배포), 플러그인은 단계·쓰기 범위·기계 검사·리포트.

## 2. 목표 / 비목표 / 반목표

**목표**
- 슬래시 명령 `/f-db-access-mapper-gen` (OpenCode 플러그인 모듈), 스킬 폴더 `f-db-access-mapper-gen`
- 4단계 강제: plan → execute → verify → report (report에서 세션 종료)
- 대상 모듈을 입력으로 받고, 없으면 사용자에게 묻고 턴 종료 (사용자 요청 2026-12-04)
- 기존 Mapper.java/Mapper.xml에는 메서드·매핑 추가, 없으면 새로 만듦. DTO는 신규만
- 코드 스타일은 online과 같게: `rules/pb-comment-template.md` Mapper 주석, `@author FICO AI`/`@since`, 4칸 들여쓰기, FQCN 대신 import, 중복 import 금지

**비목표**
- SQL 작성 (`/f-sql-query-gen`의 일), 실제 DB 실행
- Service·Controller에서 Mapper 호출 코드
- 스키마 조회의 플러그인 강제 (사용자 결정: 지침으로 fico-mcp 연동, 안 되면 사용자에게 질문)

**반목표** (동작해도 실패로 본다)
- plan에 없는 파일 수정, 기존 메서드·import·SQL 매핑 삭제
- 조회한 DB와 다른 DB 디렉터리(oracle/postgres)에 XML 작성
- 기존 메서드와 같은 이름으로 덮어쓰기

## 3. 결정 사항 (2026-12-04 사용자 확인)

| 항목 | 결정 |
|---|---|
| 스키마 조회 | fico-mcp로 dbms·테이블 컬럼 타입 조회. 연동 안 되면 애매한 것(dbms, 컬럼·바인드 타입)을 사용자에게 묻고 턴 종료. 플러그인 강제는 없음 |
| 기존 파일 | 기존 Mapper에 메서드 추가 허용, 보존 검사. DTO가 이미 있으면 plan 거부 |
| XML 위치 | `dbms`에 맞는 디렉터리만 (`oracle` ↔ `postgres`) |
| 모듈 | 모든 모듈(online/daemon/batch …). `module` 필수 입력, 없으면 질문 |

옛 `db-access-mapper-gen` 폴더는 `RETIRED_SKILL_NAMES`에 넣지 않는다 (fico-init이 설치한 적 없는 폴더, sql-gen과 같은 판단).

## 4. 워크플로우

```
plan → execute → verify ─pass→ report (세션 종료)
          ↑______fail____|   (재작업 3회 초과 시 미완료로 report)
```

### plan (쓰기·bash 차단, 사용자 승인 필요)
1. 요청에 대상 모듈이 없으면 묻고 턴 종료. SQL이 없거나 틀렸으면 묻고 턴 종료.
2. 스킬 로드, `docs/db-access-rule.md`와 `rules/pb-comment-template.md` 읽기.
3. 쿼리 유형 판정, 메서드 이름 결정. `fico://databases`로 `dbms`, SQL의 모든 테이블 `.../tables/{table}/info`로 DTO 타입 결정. fico-mcp 연동이 안 되거나 테이블이 없으면 애매한 것을 사용자에게 한 번에 묻고 턴 종료.
4. 모듈의 `mapper/`, `model/dto/`, `src/main/resources/mapper/<db>/…` 확인, 기존 Mapper가 있으면 추가, 없으면 신규.
5. `note` + `inputs` 제출.

**필수 inputs**: `module`, `query_type`(select_one | select_list | select_paging | insert | update | delete), `method_name`, `mapper`(인터페이스 이름), `package_path`(모듈 base package), `dbms`(oracle | postgresql), `files`.

**플러그인 검사**
- 빈 값·`{placeholder}` 거부, `module` 디렉터리가 프로젝트에 없으면 거부(사용자에게 확인)
- 모든 `files`는 `{module}/` 아래
- 필수 파일: `{module}/src/main/java/{package}/mapper/{mapper}.java`, `…/model/dto/{Method}Parameter.java`, SELECT 계열은 `…/model/dto/{Method}Result.java`, `{module}/src/main/resources/` 아래 `{mapper}.xml` 1개 이상
- XML 경로에 다른 DB 디렉터리(`/oracle/` ↔ `/postgres/`, `/postgresql/`) 금지
- 메서드 이름: lowerCamel, 유형별 접두어(`select|find`, `insert`, `update`, `delete`), PAGING은 `Paging`으로 끝남
- DTO 파일이 이미 있으면 거부, 기존 Mapper.java/XML에 같은 메서드·id가 있으면 거부
- 승인 시점 기존 파일 내용을 저장 (보존 검사용)

### execute
KB 조회 → 템플릿·규칙대로 계획한 파일만 작성(밖은 거부) → 기존 코드 삭제 금지 → bash 컴파일 권장, bash 전후 스냅샷으로 계획 밖 변경 기록.

### verify (읽기 전용)
`docs/db-access-verification-rule.md` + 유형별 규칙 적용 → `result`/`note`. pass면 플러그인 기계 검사(§5), 문제가 있으면 execute로.

### report
`note`(요약) → `.fico/report/f-db-access-mapper-gen/report-<시각>/report.md` 작성 후 세션 종료.

## 5. 기계 검사 (`src/core/mapper-gen/mapper-check.ts`)

| 대상 | 검사 |
|---|---|
| 모든 파일 | 템플릿 자리표시자 잔존, 탭 들여쓰기(신규) |
| Mapper.java (java-parser) | 인터페이스, `@Mapper`, 메서드 정확히 1개, 반환형(ONE `{M}Result`, LIST/PAGING `List<{M}Result>`, 그 외 `Integer`), 파라미터(`{M}Parameter` 1개, PAGING은 `PagingInfo pagingInfo` 추가), `@Param`·`Map` 금지, 필요한 import, 중복 import, 기존 메서드 보존, 신규면 Javadoc `@author`/`@since` |
| DTO (java-parser) | `package …model.dto`, `@Data @Builder @AllArgsConstructor @NoArgsConstructor`, PAGING Parameter에 limit/offset/page/size 필드 없음, Javadoc |
| Mapper.xml (정규식) | `namespace` = `{package}.mapper.{mapper}`, `id={method}` 정확히 1개, 태그가 유형과 일치, `parameterType`/`resultType` FQCN, CDATA, `/* */` 주석, `${` 금지, PAGING은 LIMIT/OFFSET 금지, 중복 id 금지, 기존 id 보존 |

## 6. 구성 요소

| 파일 | 내용 |
|---|---|
| `assets/fico-ai/skills/f-db-access-mapper-gen/` | `git mv`. SKILL.md를 단계에 맞게 재작성, Mapper 인터페이스 템플릿 주석을 pb-comment-template 형식으로 |
| `src/core/pb-online/names.ts` | `MAPPER_SKILL_NAME`, `SKILL_NAMES`에 추가 |
| `src/core/mapper-gen/workflow.ts`, `mapper-check.ts` | 단계·게이트·리포트, 기계 검사 |
| `src/adapters/opencode/mapper-gen.ts`, `modules.ts` | 명령·단계 도구·KB 도구 등록 |
| `src/adapters/opencode/pb-online.ts`, `pb-daemon.ts` | `endOn`에 이 명령 추가 (남은 PB 세션 게이트가 mapper 쓰기를 막지 않게) |
| `package.json` | 0.2.9 |
