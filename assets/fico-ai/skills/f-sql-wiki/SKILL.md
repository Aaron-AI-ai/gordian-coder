---
name: f-sql-wiki
description: 'Builds a SQL knowledge wiki from MyBatis mapper XML through the stage-gated /f-sql-wiki command (plan, describe, report), so AI agents can reuse existing SQL. TRIGGER when: user asks to collect or document the SQL of a project in Korean or English (e.g. "SQL 지식 만들어줘", "매퍼 SQL 문서화", "SQL 위키 생성", "document mapper SQL").'
---

# f-sql-wiki

The `/f-sql-wiki [target] [output folder]` command turns every statement of the mapper XML files into one markdown document.
The plugin reads the XML and Java and writes every file (SQL text, tables, usages, links). You only describe.

**Never write or edit a file, and never run bash.**

Output folder: the one the user names, else `sqlWiki.dir` in `.fico/config/fico_ai.json`, else `.fico/kb/sqls`.
If the user names a folder other than the default, tell them to set `sqlWiki.dir` so the SQL commands can find it.

## Stage 1: plan (needs user approval)

Submit `note` and `inputs` (`target`, `out_dir`; omit what the user did not name). Show the returned counts and END YOUR TURN. After approval submit `user_approved=true`.

## Stage 2: describe

Each batch lists the statements to describe. Submit one `docs` item for every key:

| Field | Content |
|---|---|
| `description` | one sentence: what the query does |
| `domain`, `category`, `category_name` | business classification from the package, table prefix and tables; reuse an existing one when it fits |
| `result_shape` | `single`, `list`, `scalar`, or `none` for writes |
| `purpose` | what it is for, from the SQL and its callers |
| `search_when` | "when you need ...": the sentence another agent will search for |
| `params` | each `#{}` parameter and its meaning |
| `notes` | habits of this query worth copying (bind style, locking, paging, comments) |
| `warnings` | points to be careful about |
| `caution` | only when the query should not be copied, with the reason |
| `patterns` | 0 to 3 writing habits that several statements share; reuse an existing name first. Do not make one per table, DBMS function or single query (`now()` and `sysdate` are one pattern). For a new one give `description` and a short `example` |
| `similar` | keys of similar statements you were shown |
| `tables` | Korean name of a table, only when a comment or name shows it |

Write Korean. State only what the SQL, its comments or its callers show; do not guess column meanings.

## Stage 3: report

Submit `note` = the summary. Tell the user the output folder, the counts and the report path.

A person's edits survive a rerun only in the `## 메모` section and the frontmatter line `review: caution`.
