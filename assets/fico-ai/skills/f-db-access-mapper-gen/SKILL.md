---
name: f-db-access-mapper-gen
description: 'Generates MyBatis-based DB Access Layer code (Mapper Java interface method, Mapper XML mapping, Parameter/Result DTOs) from a SQL query for the FICO framework, through the stage-gated /f-db-access-mapper-gen command (plan, execute, verify, report). TRIGGER when: user asks to generate mapper code, DB access layer code, or MyBatis code from SQL in Korean or English (e.g. "매퍼 코드 생성해줘", "DB 접근 코드 만들어줘", "mapper 코드 생성", "generate mapper from SQL", "MyBatis 코드 생성"). DO NOT TRIGGER when user only asks to write a SQL query (use f-sql-query-gen).'
---

# f-db-access-mapper-gen

Generates the MyBatis DB Access Layer code for one SQL query: a method in the module's Mapper interface, its SQL mapping in the Mapper XML, and the Parameter/Result DTOs.
The `/f-db-access-mapper-gen` command runs four stages and the plugin enforces them: tools outside the current stage are rejected, and every stage tool result names the next stage.

This skill does NOT write the SQL itself (use `f-sql-query-gen`), and does NOT write the Service or Controller code that calls the Mapper.

### Input Requirements
- **Module**: the project module to work in (e.g. `on-stk-ord-online`, `on-stk-ord-daemon`). **If the request does not name it, ask the user and STOP.**
- **SQL Query**: the SELECT, INSERT, UPDATE or DELETE statement. If it is missing or wrong, ask the user and STOP.
- **Query Type** (detected when not given): `select_one`, `select_list`, `select_paging`, `insert`, `update`, `delete`
  - `select_one`: `LIMIT 1`, lookup by primary key, or the user says a single row
  - `select_paging`: only when the user asks for paging
  - `select_list`: every other SELECT

## Stage 1: plan (needs user approval)

1. Ask the user (and END YOUR TURN) if the module or the SQL is missing.
2. Read `docs/db-access-rule.md` and `rules/pb-comment-template.md` (section 3. Mapper).
3. Detect the query type and choose the method name:

   | Query Type | Prefix | Suffix Rule | Return Type |
   |------------|--------|-------------|-------------|
   | select_one | `select`/`find` | Singular + `One`/`ById`/`By{Condition}` | `{MethodName}Result` |
   | select_list | `select`/`find` | Plural or `List` suffix + `By{Condition}` | `List<{MethodName}Result>` |
   | select_paging | `select`/`find` | Plural + `By{Condition}` + `Paging` | `List<{MethodName}Result>` |
   | insert | `insert` | `insert{Entity}` | `Integer` |
   | update | `update` | `update{Entity}` + `By{Condition}` | `Integer` |
   | delete | `delete` | `delete{Entity}` + `By{Condition}` | `Integer` |

   `{MethodName}` is the method name with its first letter in upper case (`selectOrders` → `SelectOrdersParameter`).
4. Read fico-mcp `fico://databases` to find the database (`db_id`) and its type (`oracle` or `postgresql`). Then read `fico://databases/<db_id>/tables/<table>/info` for every table in the SQL and take the DTO field types from the columns. Never invent a column that is not in the SQL.
   - If fico-mcp is not connected, fails, or does not have the table, do not guess what is ambiguous. Ask the user in one message and END YOUR TURN: the database type when the SQL syntax and the module's `mapper/oracle`/`mapper/postgres` directories do not settle it, and the Java type of each column or bind you cannot tell. Continue with the answers.
   - Then check the SQL wiki built by `/f-sql-wiki` (`sqlWiki.dir` in `.fico/config/fico_ai.json`, else `.fico/kb/sqls`): open `_tables/<table>.md` or grep the descriptions, read up to 3 documents, prefer `reference: "recommended"` and follow their style (never a `caution` or `status: deprecated` one). Use `dbms` = your database or `common`; say "DB 확인 필요" for `unknown`, "변환 필요" for another database's example. Columns come from the schema. No wiki → continue.
5. In the module, find:
   - the base package and the Mapper interface: `{module}/src/main/java/{package path}/mapper/{Entity}Mapper.java`
   - the DTO directory: `{module}/src/main/java/{package path}/model/dto/` (never `model/vo`)
   - the Mapper XML for that database: `{module}/src/main/resources/mapper/oracle/...` or `.../mapper/postgres/...` (the XML of the other database is never touched; a project without per-database directories keeps its single XML)
   - If the Mapper interface or XML exists, the new method and mapping are ADDED to it. If not, they are created from the templates.
   - If a DTO file of the same name or a method/`id` of the same name already exists, choose another name.
6. Submit the plan: `note` = the plan, `inputs` = `module`, `query_type`, `method_name`, `mapper` (interface name, e.g. `OrderMapper`), `package_path` (module base package, e.g. `kr.co.koscom.pb.on.stk.ord.online`), `dbms`, `files` (every file to create or modify, project-relative).
7. After the user approves, submit again with `user_approved=true`.

## Stage 2: execute

1. Use the templates for the query type:

   | Template | When to Use |
   |----------|-------------|
   | `templates/ParameterTemplate.java` | Parameter DTO (all query types) |
   | `templates/ResultTemplate.java` | Result DTO (select types) |
   | `templates/MapperInterfaceTemplate.java` | New Mapper interface, select_one/list, insert, update, delete |
   | `templates/MapperInterfacePagingTemplate.java` | New Mapper interface, select_paging (`PagingInfo pagingInfo`) |
   | `templates/MapperXmlSelectOneTemplate.xml` | select_one |
   | `templates/MapperXmlSelectListTemplate.xml` | select_list (`WHERE 1=1`) |
   | `templates/MapperXmlSelectPagingTemplate.xml` | select_paging (no LIMIT/OFFSET) |
   | `templates/MapperXmlInsertTemplate.xml` | insert |
   | `templates/MapperXmlUpdateTemplate.xml` | update |
   | `templates/MapperXmlDeleteTemplate.xml` | delete |

   `MapperInterfaceTemplate.java` has no `java.util.List` import: add it for select_list.
   For an existing Mapper, add only the method (with its method comment) and the imports it needs, and only the new `<select|insert|update|delete>` element in the XML.
2. Code style (same as the online code):
   - New Mapper interface: the class comment of `rules/pb-comment-template.md` section 3. Method comment: `{메서드 한글명}`, `@param`, `@return`.
   - `@author FICO AI`, `@since yyyy.MM.dd` on new classes.
   - 4-space indentation, no tabs. Import every type; no fully qualified names in Java code. No duplicate imports.
3. NEVER delete existing code: keep every method, import and SQL mapping of a file you modify.
4. Replace every template placeholder (`{PackagePath}`, `{MethodName}`, `{CurrentDate}`, ...) with a real value.

## Stage 3: verify (read-only)

1. Apply `docs/db-access-verification-rule.md`.
2. Apply the query-type rule:

   | Query Type | Verification Rule File |
   |------------|----------------------|
   | select_one | `docs/verification-select-one.md` |
   | select_list | `docs/verification-select-list.md` |
   | select_paging | `docs/verification-select-paging.md` |
   | insert | `docs/verification-insert.md` |
   | update | `docs/verification-update.md` |
   | delete | `docs/verification-delete.md` |

3. Submit `result` (`pass` or `fail`) and `note` (findings per rule). `fail` sends you back to execute.
4. On `pass` the plugin also checks the files mechanically (placeholders, `@Mapper`, method signature and return type, `@Param`/`Map`, imports, DTO package and annotations, XML namespace/id/tag/types, CDATA, SQL comment, `${}`, LIMIT/OFFSET for paging, existing methods and mappings kept) and sends you back to execute if anything is wrong.

## Stage 4: report

Submit `note` = the summary. The plugin writes `.fico/report/f-db-access-mapper-gen/report-<time>/report.md` and closes the workflow. Then tell the user the files, the verification result and the report path.
