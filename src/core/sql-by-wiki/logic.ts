/**
 * Mistakes that are valid SQL, so EXPLAIN accepts them, and that give wrong rows for certain.
 * Whatever needs judgement stays with the model and the user's answers to the plan.
 */

import { plain } from "../sql-wiki/facts";
import type { TableSchema } from "../sql-gen/engine";
import { outermost, statementsOf } from "./check";

const COLUMN = String.raw`[A-Za-z_]\w*(?:\.[A-Za-z_]\w*)?`;
const JOINED_KEY = new RegExp(String.raw`(?<![\w.|])${COLUMN}(?:\s*\|\|\s*${COLUMN})+\s*\)?\s*(?:<(?!>)|>)`, "i");
const ROW_KEY = new RegExp(String.raw`\(\s*(${COLUMN}(?:\s*,\s*${COLUMN})+)\s*\)\s*(<(?!>)|>)`, "i");
const NOT_IN = new RegExp(String.raw`\bNOT\s+IN\s*\(\s*SELECT\s+(?:DISTINCT\s+)?(${COLUMN})\s+FROM\b([^()]*)`, "gi");

const bare = (column: string): string => column.trim().split(".").pop()!.toLowerCase();
const whereOf = (text: string): string => /\bWHERE\b([\s\S]*?)(?=\b(?:GROUP\s+BY|ORDER\s+BY|HAVING|LIMIT|OFFSET|FETCH)\b|$)/i.exec(text)?.[1] ?? "";

/** A continue key has to follow ORDER BY column by column, or pages skip and repeat rows. */
function rowKeyProblem(text: string, top: string): string | undefined {
  // With a subquery it is not clear which ORDER BY belongs to the key.
  if ((text.match(/\bSELECT\b/gi) ?? []).length !== 1) return undefined;
  const key = ROW_KEY.exec(text);
  if (!key) return undefined;
  const order = /\bORDER\s+BY\s+([\s\S]*?)(?=\b(?:LIMIT|OFFSET|FETCH|FOR)\b|$)/i.exec(top)?.[1];
  if (!order) return /\b(?:COUNT|SUM|MIN|MAX|AVG|EXISTS)\b/i.test(text) ? undefined : "A query continued from a key needs an ORDER BY on the same columns.";
  const items = order.split(",").map((item) => item.trim());
  if (items.some((item) => !new RegExp(`^${COLUMN}(?:\\s+(?:ASC|DESC))?$`, "i").test(item))) return undefined;
  // A column fixed by `=` does not change the order.
  const fixed = (column: string): boolean => new RegExp(String.raw`\b${column}\s*=`, "i").test(whereOf(top));
  const columns = key[1]!.split(",").map(bare).filter((c) => !fixed(c));
  const sorted = items.map((item) => ({ column: bare(item.split(/\s+/)[0]!), desc: /\bDESC$/i.test(item) })).filter((o) => !fixed(o.column));
  if (columns.some((c, i) => sorted[i]?.column !== c)) return `The continue key (${columns.join(", ")}) must have the columns of ORDER BY (${sorted.map((o) => o.column).join(", ")}) in the same order, or pages skip and repeat rows.`;
  const desc = key[2] === "<";
  return sorted.slice(0, columns.length).some((o) => o.desc !== desc) ? `The continue key compares with \`${key[2]}\`, so every key column in ORDER BY must be ${desc ? "DESC" : "ASC"}.` : undefined;
}

/** `LEFT JOIN b` with a plain condition on `b` in WHERE: rows without a match are dropped after all. */
function leftJoinProblems(branch: string): string[] {
  const where = whereOf(branch);
  if (/\bOR\b/i.test(where)) return [];
  const conditions = where.split(/\bAND\b/i);
  return [...branch.matchAll(/\bLEFT\s+(?:OUTER\s+)?JOIN\s+(?:[\w.]+\s+)?(?:AS\s+)?(\w+)\s+ON\b/gi)].flatMap((m) => {
    const hit = conditions.find((c) => new RegExp(String.raw`^\s*${m[1]}\.\w+\s*(?:[=<>!]|(?:NOT\s+)?(?:I?LIKE|IN|BETWEEN)\b)`, "i").test(c));
    return hit ? [`${m[1]} is LEFT JOINed, but \`${hit.trim().replace(/\s+/g, " ")}\` in WHERE drops the rows without a match. Move it to ON to keep them, or write JOIN when they should go.`] : [];
  });
}

export function logicProblems(sql: string, dbms: string | undefined, schemas: TableSchema[]): string[] {
  // Only a column the schema of the subquery's own table allows to be NULL: an unknown table is not refused.
  const nullable = (table: string, column: string): boolean =>
    schemas.find((t) => t.table_name.toLowerCase() === bare(table))?.columns.some((c) => c.nullable && c.name.toLowerCase() === bare(column)) ?? false;
  const problems = statementsOf(sql).flatMap((statement) => {
    const text = plain(statement);
    const top = outermost(text);
    const out: string[] = [];
    // Oracle keeps the padding of CHAR in `||`; PostgreSQL drops it.
    if (dbms === "postgresql" && JOINED_KEY.test(text)) out.push("Do not compare columns joined with `||`: PostgreSQL drops the padding of CHAR, so values of different length compare wrongly and pages lose or repeat rows. Compare the columns as a row: `(A, B) >= (#{a}, #{b})`. This also holds when the referenced SQL uses `||`.");
    const key = rowKeyProblem(text, top);
    if (key) out.push(key);
    for (const branch of top.split(/\b(?:UNION(?:\s+ALL)?|INTERSECT|EXCEPT|MINUS)\b/i)) out.push(...leftJoinProblems(branch));
    // `SET x = NULL` is an assignment.
    const compared = /^\s*(?:UPDATE|INSERT|MERGE)\b/i.test(text) ? whereOf(top) : text;
    if (/(?:=|<>)\s*NULL\b|!=\s*NULL\b/i.test(compared)) out.push("A comparison with NULL is never true: use `IS NULL` or `IS NOT NULL`.");
    for (const m of text.matchAll(NOT_IN)) if (nullable(m[2]!.trim().split(/\s+/)[0]!.replace(/"/g, ""), m[1]!) && !/\bIS\s+NOT\s+NULL\b/i.test(m[2]!)) out.push(`\`NOT IN (SELECT ${m[1]} …)\` returns no row at all once ${m[1]} is NULL, and the schema allows that: use NOT EXISTS.`);
    return out;
  });
  return [...new Set(problems)];
}

/** Changes that reach more than one row because the WHERE leaves out part of the primary key. Can be intended: told, not refused. */
export function partialKeyNotices(sql: string, schemas: TableSchema[]): string[] {
  return statementsOf(sql).flatMap((statement) => {
    const text = plain(statement);
    const m = /^\s*(UPDATE|DELETE)\s+(?:FROM\s+)?(?:ONLY\s+)?([\w."]+)/i.exec(text);
    const name = m?.[2]!.replace(/"/g, "").split(".").pop()!.toLowerCase();
    const where = /\bWHERE\b([\s\S]*)$/i.exec(text)?.[1] ?? "";
    const missing = (schemas.find((t) => t.table_name.toLowerCase() === name)?.primary_key ?? []).filter((c) => !new RegExp(String.raw`\b${c}\b`, "i").test(where));
    return missing.length ? [`${m![1]!.toUpperCase()} ${name}: 기본키 중 ${missing.join(", ")} 조건이 없어 여러 건이 함께 바뀔 수 있습니다.`] : [];
  });
}
