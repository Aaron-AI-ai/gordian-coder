/**
 * What can be read off a SQL text without a parser: its tables and the habits not to copy.
 */

import type { StatementKind } from "./mapper-xml";

/** CDATA markers, dynamic tags, `${}` prefixes, comments and string literals carry no table names. */
export const plain = (sql: string): string =>
  sql
    .replace(/<!\[CDATA\[|\]\]>/g, " ")
    .replace(/<\/?[A-Za-z]+(?:\s+[\w:]+\s*=\s*(?:"[^"]*"|'[^']*'))*\s*\/?>/g, " ")
    .replace(/\$\{[^}]*\}\.?/g, "")
    // One pass: a `--` inside a string is not a comment, a quote inside a comment is not a string.
    .replace(/('(?:[^']|'')*')|\/\*[\s\S]*?\*\/|<!--[\s\S]*?-->|--[^\n]*/g, (_m, str: string | undefined) => (str ? "''" : " "));

const NAME = '"?[A-Za-z_][\\w$#]*"?(?:\\."?[A-Za-z_][\\w$#]*"?)*';
const ALIAS = "(?:\\s+(?:AS\\s+)?(?!(?:WHERE|ON|JOIN|LEFT|RIGHT|INNER|FULL|CROSS|GROUP|ORDER|SET|UNION|VALUES|USING)\\b)[A-Za-z_]\\w*)?";
const ITEM = `${NAME}(?:\\s*§)?${ALIAS}`;
const REFS = new RegExp(`(?<!\\bFOR\\s+)(?<!\\bDO\\s+)(?<!\\bKEY\\s+)\\b(FROM|JOIN|INTO|UPDATE|USING)\\s+(${ITEM}(?:\\s*,\\s*${ITEM})*)`, "gi");
const NOT_TABLES = new Set(["dual", "set", "where", "cascade", "table", "_sub_"]);

/**
 * Innermost parentheses first: a subquery or join group is read on its own and becomes `_sub_`,
 * anything else (call arguments, column lists) becomes `§`. So `FROM (...) x, t` still reaches `t`,
 * and `FROM fn(...)` or `EXTRACT(x FROM y)` name no table.
 */
function levels(text: string): string[] {
  const out: string[] = [];
  let rest = text;
  for (;;) {
    let changed = false;
    rest = rest.replace(/\(([^()]*)\)/g, (_m, inner: string) => {
      changed = true;
      if (!/\b(?:SELECT|JOIN)\b/i.test(inner)) return " § ";
      out.push(/^\s*(?:SELECT|WITH)\b/i.test(inner) ? inner : `FROM ${inner}`);
      return " _sub_ ";
    });
    if (!changed) return [...out, rest];
  }
}

export function tablesOf(sql: string): string[] {
  const text = plain(sql)
    .replace(/\bDISTINCT\s+FROM\b/gi, " ")
    .replace(/\b(?:ONLY|LATERAL)\b/gi, " ");
  const ctes = new Set([...text.matchAll(/\b(\w+)\s*(?:\([^()]*\))?\s+AS\s+(?:(?:NOT\s+)?MATERIALIZED\s+)?\(/gi)].map((m) => m[1]!.toLowerCase()));
  const clean = (ref: string): string => ref.trim().split(/[\s§]+/)[0]!.replace(/"/g, "").split(".").pop()!.toLowerCase();
  const names = levels(text).flatMap((level) => [
    ...[...level.matchAll(REFS)].flatMap((m) =>
      m[2]!
        .split(",")
        // `FROM fn(...)` is a function; `INTO t (cols)` is a table.
        .filter((ref) => m[1]!.toUpperCase() === "INTO" || !/^\s*[^\s§]+\s*§/.test(ref))
        .map(clean),
    ),
    // Oracle allows DELETE without FROM.
    ...[...level.matchAll(new RegExp(`^\\s*DELETE\\s+(?!FROM\\b)(${NAME})`, "gi"))].map((m) => clean(m[1]!)),
  ]);
  return [...new Set(names)].filter((n) => n && !NOT_TABLES.has(n) && !ctes.has(n));
}

export function cautionsOf(kind: StatementKind, sql: string): string[] {
  const text = plain(sql);
  const out: string[] = [];
  if (sql.includes("${")) out.push("`${}` 문자열 치환을 쓴다. 새 쿼리에서는 `#{}`를 쓴다.");
  if (/\bSELECT\s+(?:DISTINCT\s+)?\*|\b\w+\.\*/i.test(text)) out.push("`SELECT *`를 쓴다. 컬럼을 나열한다.");
  // A <where> tag builds the clause at run time.
  if ((kind === "update" || kind === "delete") && !/\bWHERE\b/i.test(text) && !/<where\b|<trim\b[^>]*prefix\s*=\s*["']\s*WHERE/i.test(sql)) out.push("WHERE 없는 변경 문이다.");
  return out;
}
