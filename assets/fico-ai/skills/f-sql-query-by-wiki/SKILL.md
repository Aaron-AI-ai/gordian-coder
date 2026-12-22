---
name: f-sql-query-by-wiki
description: 'Generates SQL that follows the project''s own SQL (the SQL wiki built by /f-sql-wiki) and the real table schema, including joins, subqueries, aggregates, paging and MERGE, through the stage-gated /f-sql-query-by-wiki command. TRIGGER when: user asks in Korean or English to write SQL like the existing SQL or from the SQL wiki (e.g. "위키 참고해서 SQL 만들어줘", "기존 쿼리 스타일로 작성해줘", "write SQL in our existing style").'
---

# f-sql-query-by-wiki

The wiki gives the shape and the style, fico-mcp gives the columns, the database checks the result.
The plugin enforces four stages and names the next one in every stage result.

**Only plain SQL, shown in your reply. Never write a file, run bash, or produce Java or mapper XML.** For a mapper, tell the user to run `/f-db-access-mapper-gen` with the finished SQL.

## What to trust for what

| Question | Source |
|---|---|
| Table and column names, types, primary key | the schema from fico-mcp (`columns`, `primary_key`, `foreign_keys`) |
| Korean column names | the schema's `comment`; when it is empty, the comments in the found SQL |
| Join keys | the schema's `foreign_keys`, else a join in the found SQL, else equal primary-key columns. Say in the plan which one it was |
| Code values (`'00'`, `'03'`) and their meaning | the request, the found SQL and its comments, the column comment, the sample rows of the schema. If none shows the value, ask the user |
| Layout, aliases, comments, CHAR handling, paging | the found SQL |

A wiki description is written by a model and can be wrong. The SQL itself and `xml_title` win.

## Ask what changes the result

Before you submit the plan, read `docs/open-points.md` and go through the points that fit the query: continue key, `%`, empty parameters, undefined code values, similar columns, missing or duplicate joined rows, and for a change the affected rows, blank values and history columns. The plan ends with `## 확인할 기준` on its own line and a table under it: each point the request leaves open, your choice, and what differs otherwise. It always has a row on blank and NULL. Use only the parameter names the user gave, when the request names them. The user settles them with the approval. Never decide one silently.

## Rules that win over the found SQL

1. The outer SELECT has `WHERE 1=1`, then one condition per line starting with `AND`. In a set operation every branch has it. Subqueries and CTE bodies need not.
2. UPDATE and DELETE never use `1=1`, and their WHERE names the full primary key unless the user asked for many rows.
3. `#{}` parameters only, never `${}`. No `SELECT *`, no DDL, no MyBatis tags.
4. Only planned tables and fetched columns.
5. One parameter, one meaning. A column that is searched with LIKE and is also part of the continue key takes two parameters (`#{initHirnkAcntNo}` for the LIKE, `#{hirnkAcntNo}` for the key). The plan lists both.
6. A continue key on PostgreSQL is a row comparison, `(A, B) >= (#{a}, #{b})`, with the columns of `ORDER BY` in the same order. Never join the columns with `||`, even when the found SQL does.

## Style to copy

Copy it from the found SQL exactly, spacing and comment form included:

- the comments in front of a parameter: `/*!type char(20)*/ /*!계좌번호*/ #{acntNo}` or `/*type char(20)*/ /*계좌번호*/ #{acntNo}`. Take type and name from the schema.
- the comments and the repeated alias after a column: `A.ACNT_NO /*!type char(20)*/ /*!계좌번호*/ ACNT_NO`
- `/*!dec*/` and `/*!enc*/` on an encrypted column (e.g. 실명확인번호): keep them on the same column wherever the found SQL has them.
- `RTRIM(#{...})` around a CHAR key, `COALESCE(NULLIF(...))` defaults, comma position, upper case.

Do not copy: the author's name and change history in comments, commented-out conditions, optimizer hints, or conditions the request does not ask for.
When found SQLs differ in style, follow the one closest to the request, not a mix.

## No wiki, or nothing similar

Continue with the schema alone: submit `references` = `["none"]` when results came back but none is similar. Write upper-case keywords, one column per line, and `/*!type <type>*/ /*!<Korean name>*/` before each parameter. Tell the user no existing SQL was followed.

## Complex queries

Read `docs/complex-query.md` when the request needs a join, aggregate, paging, hierarchy or MERGE.

## Verify

`explain_sql` finds wrong tables, columns and syntax. It does not find a parameter of the wrong type (parameters are sent as NULL), a wrong condition or duplicated rows: check those yourself. It plans the statement without running it, so never tell the user that the SQL was executed.

On `result` = "pass" the plugin checks the SQL itself: rules, style, the continue key, LEFT JOIN conditions in WHERE, comparisons with NULL and `NOT IN` over nullable columns. What it finds comes back to generate. An UPDATE or DELETE that leaves out part of the primary key is only told: pass it on to the user.
