# /f-sql-wiki: MyBatis XML → SQL 지식 위키 설계

- 날짜: 2026-12-17
- 브랜치: `worktree-sql-kb` (develop `4fa81f2` 기준)
- 상태: 사용자 확인, 구현 진행 (2026-12-17)

"**결정**"은 사용자가 정했거나 승인한 것, "**제안**"은 작성자가 정한 것으로 검토 대상이다.

## 1. 의도

여러 프로젝트의 MyBatis XML에 있는 SQL을 지식 문서로 모은다. 최종 사용자는 AI 에이전트이며, 비슷한 상황의 SQL을 찾아 우리 방식대로 새 SQL을 만든다.

## 2. 목표 / 비목표

**목표**
- XML의 모든 statement가 SQL 본문이 들어 있는 md를 갖는다.
- 각 문서에서 테이블, 사용하는 Java 파일, "언제 참고하나"를 알 수 있다.
- `/f-sql-query-gen`, `/f-db-access-mapper-gen`이 이 지식을 참고한다.

**비목표 (1차)**
- 공용 위키 저장소와 동기화
- Java 소스·XML 수정
- DB 접속, SQL 실행
- 컬럼 사전 생성 (스키마 원본은 fico-mcp)
- `@Select` 등 애너테이션 SQL, iBATIS
- 임베딩·벡터 검색

**실패로 보는 것**
- SQL 본문이 빠지거나 원문과 다르다.
- 없는 사용처·테이블이 적힌다.
- 다시 실행했더니 사람이 쓴 메모가 사라진다.

## 3. 검토한 방식

| 방식 | 장단점 |
|---|---|
| **A. 플러그인 추출 + LLM 설명** (결정) | 본문·사용처가 정확하고 XML이 많아도 안정적. 코드가 가장 많다. |
| B. LLM 작성 + 플러그인 검사 | 코드는 적지만 느리고, 본문 옮기기 실수로 재작업이 생긴다. |
| C. LLM 없이 추출만 | 빠르고 정확하지만 "언제 참고하나"가 없어 검색이 어렵다. |

## 4. 현재 상태

- on-stk-ord `.fico/kb/sqls/`에 손으로 만든 위키(ac 매퍼 10개)가 있다: `sqls-home.md`, `sqls.base`, `_tables/`, `_patterns/`, 쿼리별 md. 사용처 정보는 없다. 이 형식을 따른다.
- on-stk-ord XML은 하나에 statement가 여러 개이고, oracle/postgres에 같은 파일 이름이 있다. `build/resources`에 사본이 있다.
- 사용 방식은 Mapper 인터페이스 호출과, 배치의 `queryId("namespace.id")` 문자열이다.
- 단계형 워크플로는 `src/core/<name>/workflow.ts` + `src/adapters/opencode/<name>.ts` + `modules.ts` 등록 구조다. plan 단계는 `plan-gate.planStage()`를 쓴다.

## 5. 설계

### 5.1 입력과 출력 위치

- 명령: `/f-sql-wiki [대상] [출력 경로]` (이름은 **제안**)
- 대상: 프로젝트, 모듈, 디렉터리, XML 파일. 없으면 현재 프로젝트. **제안:** 현재 디렉터리 밖의 프로젝트도 받는다.
- 출력 (**결정**): 입력한 경로. 없으면 현재 프로젝트의 `.fico/kb/sqls/`.
- **제안:** 우선순위는 명령 인자 > `.fico/config/fico_ai.json`의 `sqlWiki.dir` > 기본값. 설정 파일은 플러그인이 고치지 않고, 다른 경로를 쓴 경우 설정 방법을 결과에 안내한다.

### 5.2 디렉터리 (**결정:** XML별 폴더, 쿼리 1개 = md 1개)

```
<출력>/
├── sqls-home.md, sqls.base        # 없을 때만 생성
├── _tables/<테이블>.md
├── _patterns/ptn-<이름>.md
└── <프로젝트>/<모듈>/<mapper 아래 경로>/<XML 이름>/
    ├── <XML 이름>.index.md        # XML 색인
    └── <statement id>.md
```

예: `on-stk-ord/on-stk-ord-online/postgres/online/OrderOnlineMapper/insertOrder.md`

- **제안:** 프로젝트 이름은 `settings.gradle`의 `rootProject.name`, 없으면 디렉터리 이름. `resources/mapper/` 밖의 XML은 `resources/` 아래 경로를 쓴다.
- 대상은 `<mapper namespace=...>`가 있는 XML. `build`, `bin`, `target`, `out`, `node_modules`와 `.`으로 시작하는 디렉터리는 제외(on-stk-ord의 `.worktree/`, `.opencode/`에 XML 사본이 있다).
- 같은 파일 이름이 생기므로 SQL 문서끼리의 링크는 경로 위키링크(`[[경로|이름]]`)를 쓴다.
- (구현 중 추가) `settings.gradle`에 `include`가 있으면 프로젝트 전체 스캔과 사용처 탐색은 루트 `src/`와 선언된 모듈만 본다. on-test-lab에서 평가 결과 복사본이 사용처 1,000여 건으로 잡혔다. 사용자가 폴더를 직접 지정하면 그대로 읽는다. 사용처는 main 코드를 테스트보다 먼저 적는다.
- 기존 손 작성 문서는 건드리지 않는다. **제안:** `sql_hash`가 없는 문서에 같은 `mapper` + `statement_id`가 있으면 그 statement는 새로 만들지 않고 결과에 적는다.

### 5.3 SQL 문서

기존 frontmatter(`type, title, description, domain, category, dbms, layer, query_type, result_shape, reference, tables, patterns, search_when, mapper, statement_id, parameter_type, result_type, source, tags, updated`)를 유지하고 `project, module, sql_hash, described`를 더한다.

| 부분 | 채우는 쪽 | 갱신 |
|---|---|---|
| mapper, statement_id, 타입, source, tables, query_type | 플러그인 | 매번 |
| `## SQL` 본문 | 플러그인 | 매번 |
| `## 사용처` | 플러그인 | 매번 |
| domain, category, category_name, result_shape, 용도, search_when, 파라미터 의미, 작성 포인트, 주의, 패턴, 유사 SQL | LLM | SQL이 바뀐 경우만 |
| `## 메모` | 사람 | 절대 건드리지 않음 |

- **제안:** 업무·기능 분류(domain, category)는 LLM이 제출한다. 분류가 흩어지지 않게 플러그인이 위키에 이미 있는 값을 함께 준다.
- **제안:** 사람의 수정은 `## 메모`와 frontmatter `review: caution`만 보존한다. `review: caution`이 있으면 `reference`는 항상 `caution`이다. 그 외 부분은 다시 쓰일 수 있다고 문서에 적어 둔다.
- 본문은 원문 그대로. 내용이 CDATA 하나면 감싼 태그만 벗긴다. 동적 태그(`<if>` 등)는 남긴다. `<include>`가 가리키는 `<sql>` 조각은 본문 아래에 함께 싣는다.
- 사용처: Java 파일의 상대 경로 링크, 클래스·메서드, 줄 번호, 호출 방식(mapper 호출 / queryId). 없으면 "사용처 없음". **제안:** 출력 경로가 대상 프로젝트 밖이면 링크 대신 프로젝트 기준 경로를 적는다(개인 PC 절대 경로를 남기지 않는다).
- `dbms`, `layer`는 XML 경로에서 판단하고, 알 수 없으면 비운다.
- **제안:** `${}`, `SELECT *`, WHERE 없는 UPDATE/DELETE는 플러그인이 `reference: caution`으로 표시한다. 그 외는 `recommended`이며 LLM이 이유를 적고 `caution`으로 내릴 수 있다.
- XML에서 사라진 statement의 문서는 지우지 않고 `status: removed`로 표시한다.

### 5.4 테이블·패턴 문서 (**제안**)

- `_tables/`: 테이블 이름, SQL 주석에서 알 수 있는 설명(LLM), 참조하는 SQL 목록(`sqls.base` 뷰). 컬럼 목록은 만들지 않는다. 출력 폴더 전체에서 테이블 이름 기준으로 공유한다.
- `_patterns/`: LLM은 기존 패턴을 우선 쓰고, 없으면 이름·설명·예시를 제출해 새로 만든다.
- 이미 있는 테이블·패턴 문서는 덮어쓰지 않는다.

### 5.5 워크플로

`plan → describe → report`. 모델은 파일을 쓰지 않고 플러그인이 모두 쓴다.

1. **plan:** 대상과 출력 경로를 정해 제출한다. 플러그인이 스캔해 XML·statement 수, 새로 쓸 것·바뀐 것·삭제된 것의 수를 알려 주고, 사용자 승인을 받는다.
2. **describe:** 승인되면 플러그인이 사실 부분을 모두 쓴다(`described: false`). 이어서 설명이 필요한 statement를 묶음으로(**제안:** 최대 10개 또는 SQL 약 20,000자) SQL·테이블·사용처와 함께 주고, LLM이 설명을 제출한다. 누락되거나 모르는 id, 빈 필수 항목은 반려한다.
3. **report:** `.fico/report/f-sql-wiki/`에 결과(생성·갱신·제거 수, 읽지 못한 XML, 사용처 없는 statement)를 남긴다.

**제안:** 한 번 실행에 최대 100개를 설명한다. 남으면 결과에 알리고 다시 실행해 이어 간다. 중간에 끊겨도 다시 실행하면 `described: false`와 SQL이 바뀐 것만 설명한다.

### 5.6 참고(소비) 연동

두 명령의 plan 단계와 스킬에 단계를 더한다: 위키 폴더가 있으면 대상 테이블 이름으로 grep해 관련 문서를 최대 3개 읽고, `recommended`를 우선한다. 위키가 없으면 지금과 같이 동작한다. 강제 게이트는 두지 않는다(**제안**). 스키마는 계속 fico-mcp가 기준이다.

### 5.7 오류 처리

- 파싱할 수 없는 XML: 건너뛰고 결과에 적는다.
- statement가 하나도 없으면 plan에서 거절한다.
- 출력 경로에 쓸 수 없으면 plan에서 거절한다.

### 5.8 테스트

TDD. 핵심은 XML 추출(CDATA, 주석 속 태그, include), 테이블 추출, 사용처 탐색, 재실행 시 보존 규칙, 워크플로 게이트다. 마지막에 on-stk-ord에서 실제 실행해 statement 수와 문서 수가 같은지 확인한다.

## 6. 구현자에게 맡기는 것

XML·Java 파싱 방법(새 의존성은 꼭 필요할 때만), 모듈 분할, 스킬 본문, `sqls-home.md` 문구.
