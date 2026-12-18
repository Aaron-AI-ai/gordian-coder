/** Files put into a new knowledge folder; an existing one is never overwritten. */

export const HOME = `---
type: Index
title: sqls-home
description: SQL 지식 위키. 새 SQL을 만들 때 유사한 상황의 기존 SQL을 찾아 참고한다.
tags:
  - sql-index
---

# SQL 지식 위키

새 SQL을 만들 때 **비슷한 상황의 기존 SQL**을 찾아 같은 스타일로 씁니다. \`/f-sql-wiki\`가 MyBatis XML에서 만듭니다.

- \`<프로젝트>/<모듈>/<XML 경로>/<statement id>.md\` — 쿼리 1개 = 문서 1개
- \`_tables/\` 테이블, \`_patterns/\` 작성 패턴, \`sqls.base\` 목록 뷰

## 찾는 법

- 테이블 이름이나 상황(\`search_when\`)으로 grep 합니다.
- \`reference: caution\` 문서는 그대로 따라 하지 않습니다.

## 고칠 때

다시 생성해도 남는 것은 \`## 메모\` 절과 frontmatter의 \`review: caution\`뿐입니다. 다른 부분은 다시 쓰일 수 있습니다.
`;

export const BASE = `filters:
  and:
    - 'type == "SQL"'
properties:
  description:
    displayName: 설명
  category_name:
    displayName: 기능
  result_shape:
    displayName: 결과
  reference:
    displayName: 참고
  tables:
    displayName: 테이블
  patterns:
    displayName: 패턴
views:
  - type: table
    name: 업무별 SQL
    groupBy:
      property: category_name
      direction: ASC
    order:
      - file.name
      - description
      - result_shape
      - reference
      - tables
  - type: table
    name: 같은 폴더 SQL
    filters:
      and:
        - 'file.folder == this.file.folder'
    order:
      - file.name
      - description
      - result_shape
      - reference
      - tables
  - type: table
    name: 이 문서를 참조하는 SQL
    filters:
      and:
        - 'file.hasLink(this.file)'
    order:
      - file.name
      - description
      - category_name
      - result_shape
  - type: table
    name: 주의해서 참고할 SQL
    filters:
      and:
        - 'reference == "caution"'
    order:
      - file.name
      - description
      - category_name
`;
