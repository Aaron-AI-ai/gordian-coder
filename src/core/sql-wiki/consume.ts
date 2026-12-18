/** The plan step every SQL-writing command shares: look at the SQL wiki before writing. */
export const SQL_WIKI_STEP =
  "Check the SQL wiki built by /f-sql-wiki (`sqlWiki.dir` in `.fico/config/fico_ai.json`, else `.fico/kb/sqls`): grep it for the table names and read up to 3 matching documents, preferring `reference: \"recommended\"`, and follow their writing style (never a `caution` or `status: removed` one). Columns come from the schema, not from the wiki. If there is no wiki, continue.";
