/**
 * Mechanical SQL checks for /f-sql-query-gen verify. Regexes only, no parser:
 * what cannot be judged this way (columns, types) the model checks against the schema.
 */

const stripComments = (sql: string): string =>
  sql.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/--[^\n]*/g, " ").replace(/<!\[CDATA\[|\]\]>/g, " ");

/** `HR."Emp"` → `emp`: schema prefix, quotes and case do not matter. */
const tableName = (ref: string): string => ref.replace(/"/g, "").split(".").pop()!.toLowerCase();

const PLACEHOLDERS = /\b(?:table_name|column1|value1|param1)\b/g;
// ponytail: EXTRACT(x FROM y) and FOR UPDATE/DO UPDATE are skipped; other FROM-in-function forms (TRIM, SUBSTRING) need a parser.
const TABLE_REF = /(?<!\bFOR\s)(?<!\bDO\s)\b(?:FROM|JOIN|INTO|UPDATE)\s+("?[\w$#]+"?(?:\."?[\w$#]+"?)*)/gi;

export function checkSql(sql: string, tables: string[]): string[] {
  const text = stripComments(sql);
  const planned = new Set(tables.map(tableName));
  const problems: string[] = [];
  if (text.includes("${")) problems.push("`${` is not allowed: use `#{}` parameter binding.");
  const placeholders = [...new Set(text.match(PLACEHOLDERS) ?? [])];
  if (placeholders.length > 0) problems.push(`Template placeholders left: ${placeholders.join(", ")}. Replace them with real identifiers.`);

  for (const statement of text.split(";").map((s) => s.trim()).filter(Boolean)) {
    const head = statement.slice(0, 40).replace(/\s+/g, " ");
    const kind = /^\s*\(?\s*(\w+)/.exec(statement)?.[1]?.toUpperCase() ?? "";
    if (/^(DROP|TRUNCATE|ALTER|CREATE)$/.test(kind)) {
      problems.push(`DDL is not allowed (${kind}): ${head}`);
      continue;
    }
    if (kind === "SELECT" || kind === "WITH") {
      if (/\bSELECT\s+(?:DISTINCT\s+)?\*|\b\w+\.\*/i.test(statement)) problems.push(`SELECT * is not allowed, list the columns: ${head}`);
      if (!/\bWHERE\s+1\s*=\s*1\b/i.test(statement)) problems.push(`SELECT must have \`WHERE 1=1\`: ${head}`);
    } else if (kind === "UPDATE" || kind === "DELETE") {
      if (!/\bWHERE\b/i.test(statement)) problems.push(`${kind} needs a WHERE clause: ${head}`);
      if (/\b1\s*=\s*1\b/.test(statement)) problems.push(`${kind} must not use \`1=1\`: ${head}`);
    }

    const ctes = new Set([...statement.matchAll(/\b(\w+)\s+AS\s*\(/gi)].map((m) => m[1]!.toLowerCase()));
    const refs = statement.replace(/\b(EXTRACT\s*\(\s*\w+\s+)FROM\b/gi, "$1");
    for (const match of refs.matchAll(TABLE_REF)) {
      const name = tableName(match[1]!);
      if (!planned.has(name) && !ctes.has(name)) problems.push(`Table ${name} is not in the plan (${[...planned].join(", ")}): ${head}`);
    }
  }
  return [...new Set(problems)];
}
