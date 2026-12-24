---
name: f-sql-wiki
description: 'Builds a SQL knowledge wiki from MyBatis mapper XML through the stage-gated /f-sql-wiki command (one line per SQL) and /f-sql-wiki-enrich (detail for chosen SQL), so AI agents can reuse existing SQL. TRIGGER when: user asks to collect, document or enrich the SQL of a project in Korean or English (e.g. "SQL 지식 만들어줘", "매퍼 SQL 문서화", "SQL 위키 생성", "SQL 설명 보강", "document mapper SQL").'
---

# f-sql-wiki

The plugin reads the XML and Java and writes every file (SQL text, tables, usages, links). You only describe.

**Never write or edit a file, and never run bash.**

| Command | Does | You write |
|---|---|---|
| `/f-sql-wiki [target] [output folder]` | one document per statement of the mapper XML | `description`, one sentence |
| `/f-sql-wiki-enrich [folder or document in the wiki]` | adds detail to documents already in the wiki | the detail fields below |

Wiki folder: the one the user names, else `sqlWiki.dir` in `.fico/config/fico_ai.json`, else `.fico/kb/sqls`.
If the user names a folder other than the default, tell them to set `sqlWiki.dir` so the SQL commands can find it.

## Stages (both commands)

1. **plan** (needs user approval): submit `note` and `inputs` (omit what the user did not name). Show the returned counts and END YOUR TURN. After approval submit `user_approved=true`.
2. **describe**: do what the result says. A small rest you write yourself. A large one is split into units: start one `f-sql-wiki-worker` subagent per unit, at most 4 at a time, then call the stage tool without `docs` to see what is left. Without the task tool call it with `self=true`.
3. **report**: submit `note` = the summary. Tell the user the wiki folder, the counts and the report path.

An interrupted run loses nothing: run the same command again and it continues with what is left.

## Cards (collect, by code)

At the end of the collect run the plugin groups the SQL documents into cards under `cards/<verb>/<type>/` (types: the plugin's `card-types.json`, no model involved). A card needs two or more statements, lists the cases per database (공통 / Oracle / PostgreSQL) and leaves `## 표준` for a person. Cards without a standard are listed in the root `index.md`. You do nothing for cards; do not edit them.

## Description (collect)

One Korean sentence that says what the query does, in the words someone would search for: the business object, the condition and the action.
When the statement shows a `title in the XML`, its developer named the query: keep the business terms of that title as they are, and never replace them with your own reading of a table or column name.

## Detail fields (enrich)

| Field | Content |
|---|---|
| `domain`, `category`, `category_name` | business classification from the package, table prefix and tables; reuse an existing one when it fits |
| `result_shape` | `single`, `list`, `scalar`, or `none` for writes |
| `purpose` | what it is for, from the SQL and its callers |
| `search_when` | "when you need ...": the sentence another agent will search for |
| `params` | each `#{}` parameter and its meaning |
| `notes` | habits of this query worth copying (bind style, locking, paging, comments) |
| `warnings` | points to be careful about |
| `caution` | only when the query should not be copied, with the reason |
| `similar` | keys of similar statements you were shown |

Write Korean. Keep the business terms of `title in the XML`. State only what the SQL, its comments or its callers show; do not guess column meanings.

A person's edits to a SQL document survive a rerun only in the `## 메모` section and the frontmatter line `review: caution`.
