---
name: f-sql-query-gen
description: 'Generates SQL queries for financial systems built on the FICO framework, based on table schema and business requirements, through the stage-gated /f-sql-query-gen command (plan, generate, verify, report). TRIGGER when: user asks to generate, create, or write SQL queries in Korean or English (e.g. "SQL 쿼리 생성해줘", "쿼리 만들어줘", "SQL 작성해줘", "generate SQL", "write a query").'
---

# f-sql-query-gen

Generates SQL queries for financial systems built on the FICO framework, based on table schema and business requirements.
The `/f-sql-query-gen` command runs four stages and the plugin enforces them: tools outside the current stage are rejected, and every stage tool result names the next stage.

This skill ONLY generates SQL queries. It does NOT generate DB Access Layer or Mapper code.

**CRITICAL - RESTRICTIONS (all stages):**
- Only display the generated SQL query as text output for user review
- **NEVER write or save anything to any file.** The plugin writes the report itself (no write, edit, apply_patch, bash or task)
- **NEVER generate Java code** (no DTO, VO, Parameter, Result, Mapper interface, Service, Controller, etc.)
- **NEVER generate XML files** (no MyBatis Mapper XML, etc.)
- Only generate pure SQL query statements (SELECT, INSERT, UPDATE, DELETE)

## Stage 1: plan (needs user approval)

1. Read `docs/sql-query-rule.md`.
2. Ask the user (and END YOUR TURN) if the request names no database type or requirement.
3. Read `fico://databases` from fico-mcp to get the `db_id` and `dbms` (`oracle` or `postgresql`).
4. Get the table schema: `fico://databases/<db_id>/tables/<table1,table2>/info`. If it fails, tell the user the error and END YOUR TURN. Never invent columns.
   - Then check the SQL wiki built by `/f-sql-wiki` (`sqlWiki.dir` in `.fico/config/fico_ai.json`, else `.fico/kb/sqls`): open `_tables/<table>.md` or grep the descriptions, read up to 3 documents, prefer `reference: "recommended"` and follow their style (never a `caution` or `status: deprecated` one). Use `dbms` = your database or `common`; say "DB 확인 필요" for `unknown`, "변환 필요" for another database's example. Columns come from the schema. No wiki → continue.
5. Submit the plan: `note` = the plan, `inputs` = `db_id`, `dbms`, `tables`, `query_types` (`select`, `insert`, `update`, `delete`). The plugin refuses a plan with a table whose schema was not fetched successfully.
6. After the user approves, submit again with `user_approved=true`.

## Stage 2: generate

1. Read the `templates/` file for each planned query type:

| Template | When to Use |
|----------|-------------|
| `templates/select-where.sql` | SELECT queries with WHERE conditions |
| `templates/update-where.sql` | UPDATE queries with WHERE conditions |
| `templates/insert-values.sql` | INSERT queries with VALUES clause |
| `templates/delete-where.sql` | DELETE queries with WHERE conditions |

2. Write the SQL from the rules, schema, templates and the request, and show it in your reply. Separate statements with `;`.
3. Submit all of it as the `sql` argument. An empty `sql` is refused.

## Stage 3: verify (read-only)

1. Apply `docs/sql-query-verification-rule.md`.
2. Apply the database-specific rules:
   - **Oracle**: `docs/sql-query-oracle-verification-rule.md`
   - **PostgreSQL**: `docs/sql-query-postgresql-verification-rule.md`
3. Submit `result` (`pass` or `fail`) and `note` (findings per rule). `fail` sends you back to generate.
4. On `pass` the plugin also checks the SQL mechanically (DDL, `${}`, `SELECT *`, `1=1` rules, missing `WHERE`, tables outside the plan, leftover template placeholders) and sends you back to generate if anything is wrong. You still check columns and types against the schema.

## Stage 4: report

Submit `note` = the summary. The plugin writes `.fico/report/f-sql-query-gen/report-<time>/report.md` and closes the workflow. Then tell the user the final SQL, the verification result and the report path.
