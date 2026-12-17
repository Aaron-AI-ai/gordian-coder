/**
 * What can be read off a SQL text without a parser: its tables and the habits not to copy.
 */

import type { StatementKind } from "./mapper-xml";

/** Comments, CDATA markers, dynamic tags and string literals carry no table names. */
const plain = (sql: string): string =>
  sql
    .replace(/\/\*[\s\S]*?\*\/|<!--[\s\S]*?-->/g, " ")
    .replace(/--[^\n]*/g, " ")
    .replace(/<!\[CDATA\[|\]\]>/g, " ")
    .replace(/<\/?[A-Za-z]+(?:\s+[\w:]+\s*=\s*(?:"[^"]*"|'[^']*'))*\s*\/?>/g, " ")
    .replace(/'(?:[^']|'')*'/g, "''");

const NAME = '"?[A-Za-z_][\\w$#]*"?(?:\\."?[A-Za-z_][\\w$#]*"?)*';
const ALIAS = "(?:\\s+(?:AS\\s+)?(?!(?:WHERE|ON|JOIN|LEFT|RIGHT|INNER|FULL|CROSS|GROUP|ORDER|SET|UNION|VALUES)\\b)[A-Za-z_]\\w*)?";
const REFS = new RegExp(`(?<!\\bFOR\\s)(?<!\\bDO\\s)\\b(?:FROM|JOIN|INTO|UPDATE)\\s+(${NAME}${ALIAS}(?:\\s*,\\s*${NAME}${ALIAS})*)`, "gi");

export function tablesOf(sql: string): string[] {
  const text = plain(sql).replace(/\b(EXTRACT\s*\(\s*\w+\s+|TRIM\s*\([^()]*?)FROM\b/gi, "$1");
  const ctes = new Set([...text.matchAll(/\b(\w+)\s+AS\s*\(/gi)].map((m) => m[1]!.toLowerCase()));
  const names = [...text.matchAll(REFS)].flatMap((m) =>
    m[1]!.split(",").map((ref) => ref.trim().split(/\s+/)[0]!.replace(/"/g, "").split(".").pop()!.toLowerCase()),
  );
  return [...new Set(names)].filter((n) => n !== "dual" && n !== "set" && !ctes.has(n));
}

export function cautionsOf(kind: StatementKind, sql: string): string[] {
  const text = plain(sql);
  const out: string[] = [];
  if (sql.includes("${")) out.push("`${}` 문자열 치환을 쓴다. 새 쿼리에서는 `#{}`를 쓴다.");
  if (/\bSELECT\s+(?:DISTINCT\s+)?\*|\b\w+\.\*/i.test(text)) out.push("`SELECT *`를 쓴다. 컬럼을 나열한다.");
  // A <where> tag builds the clause at run time.
  if ((kind === "update" || kind === "delete") && !/\bWHERE\b/i.test(text) && !/<where\b/.test(sql)) out.push("WHERE 없는 변경 문이다.");
  return out;
}
