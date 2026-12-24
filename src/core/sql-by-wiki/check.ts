/**
 * Mechanical checks for SQL of any shape (joins, subqueries, CTEs, set operations, MERGE), and
 * for the house style of the SQL it was modelled on. No parser: columns and types are left to
 * the database's EXPLAIN.
 */

import { plain, tablesOf } from "../sql-wiki/facts";
import type { QueryType } from "../sql-gen/engine";

/** Strings are kept; comments go. A `--` inside a string is not a comment, a quote inside a comment is not a string. */
const TOKENS = /('(?:[^']|'')*'|"[^"]*")|\/\*[\s\S]*?\*\/|--[^\n]*/g;
const withoutComments = (sql: string): string => sql.replace(TOKENS, (_m, text: string | undefined) => text ?? " ");

export function statementsOf(sql: string): string[] {
  const out = [""];
  let at = 0;
  const add = (text: string): void => {
    const [first, ...rest] = text.split(";");
    out[out.length - 1] += first!;
    out.push(...rest);
  };
  for (const m of sql.matchAll(TOKENS)) {
    add(sql.slice(at, m.index));
    out[out.length - 1] += m[0];
    at = m.index + m[0].length;
  }
  add(sql.slice(at));
  return out.map((s) => s.trim()).filter((s) => withoutComments(s).trim() !== "");
}

/** The same statement however it is spaced or commented. */
export const statementKey = (statement: string): string =>
  withoutComments(statement).replace(/\s+/g, " ").replace(/\s*([(),=<>|])\s*/g, "$1").trim().replace(/;$/, "").trim();

/** `text` without anything inside parentheses, so only the outermost query is left. */
export function outermost(text: string): string {
  let rest = text;
  for (let last = ""; rest !== last; ) {
    last = rest;
    rest = rest.replace(/\([^()]*\)/g, " ");
  }
  return rest;
}

const OPERAND_END = /\b(?:AND|OR|WHEN|THEN|ELSE|END|FROM|WHERE|GROUP|ORDER|HAVING|UNION|LIMIT|FETCH|OFFSET)\b|,/i;

/** The parameters of the operand that starts at `at`; none when it is a subquery, whose own conditions are read on their own. */
function operandParams(text: string, at: number): string[] {
  let depth = 0;
  let end = at;
  for (; end < text.length; end++) {
    if (text[end] === "(") depth++;
    else if (text[end] === ")" && --depth < 0) break;
  }
  const operand = text.slice(at, end);
  // Commas and keywords inside parentheses belong to the operand: blank them, keeping the positions.
  let flat = operand;
  for (let last = ""; flat !== last; ) {
    last = flat;
    flat = flat.replace(/\([^()]*\)/g, (m) => "_".repeat(m.length));
  }
  const own = operand.slice(0, OPERAND_END.exec(flat)?.index ?? operand.length);
  return /\bSELECT\b/i.test(own) ? [] : paramsOf(own);
}

const paramsOf = (text: string): string[] => [...text.matchAll(/#\{\s*(\w+)/g)].map((m) => m[1]!);

/** Parameters used both as a LIKE pattern and in a `<`/`>` comparison (a continue key): one value cannot be both. */
function patternAndKey(text: string): string[] {
  const after = (re: RegExp): string[] => [...text.matchAll(re)].flatMap((m) => operandParams(text, m.index + m[0].length));
  const keyOnLeft = [...text.matchAll(/(\([^()]*\)|#\{[^}]*\})\s*(?:<(?!>)|>)/g)].flatMap((m) => paramsOf(m[1]!));
  const keys = new Set([...after(/(?<![-=<>])(?:<(?!>)|>)=?/g), ...keyOnLeft]);
  return [...new Set(after(/\bI?LIKE\b/gi))].filter((p) => keys.has(p));
}

const ONE_EQ_ONE = /\b1\s*=\s*1\b/;

export function checkStatements(sql: string, tables: string[], types: readonly QueryType[]): string[] {
  const statements = statementsOf(sql);
  if (statements.length === 0) return ["There is no SQL statement."];
  const planned = new Set(tables.map((t) => t.replace(/"/g, "").split(".").pop()!.toLowerCase()));
  const problems: string[] = [];
  if (sql.includes("${")) problems.push("`${}` is not allowed: use `#{}` parameter binding.");
  if (/<\/?(?:if|choose|when|otherwise|where|set|trim|foreach|include|select|insert|update|delete|mapper)\b[^>]*>|<!\[CDATA\[/i.test(withoutComments(sql))) problems.push("Write plain SQL without MyBatis XML tags or CDATA.");

  for (const statement of statements) {
    const text = plain(statement);
    const head = text.trim().slice(0, 50).replace(/\s+/g, " ");
    // `(SELECT …) UNION (SELECT …)`: the parentheses hold the query itself.
    const top = /^\s*\(/.test(text) ? text.replace(/[()]/g, " ") : outermost(text);
    const kind = /\b(SELECT|INSERT|UPDATE|DELETE|MERGE)\b/i.exec(top)?.[1]?.toLowerCase() as QueryType | undefined;
    if (!kind || !/^\s*\(*\s*(?:SELECT|WITH|INSERT|UPDATE|DELETE|MERGE)\b/i.test(text)) {
      problems.push(`Only ${types.join(", ")} statements are allowed: ${head}`);
      continue;
    }
    // PostgreSQL before 15 has no MERGE, so a planned merge may be an upsert.
    const upsert = kind === "insert" && /\bON\s+CONFLICT\b/i.test(text) && types.includes("merge");
    if (!types.includes(kind) && !upsert) problems.push(`A ${kind} statement is not in the plan (${types.join(", ")}): ${head}`);
    if (/\(\s*(?:INSERT|UPDATE|DELETE|MERGE)\b/i.test(text)) problems.push(`Write data changes as their own statement, not inside another one: ${head}`);
    if (/\bSELECT\s+(?:DISTINCT\s+|ALL\s+)?\*|\b\w+\.\*/i.test(text)) problems.push(`SELECT * is not allowed, list the columns: ${head}`);
    if (kind === "select") {
      for (const branch of top.split(/\b(?:UNION(?:\s+ALL)?|INTERSECT|EXCEPT|MINUS)\b/i)) {
        if (!/\bWHERE\s+1\s*=\s*1\b/i.test(branch)) problems.push(`The outer SELECT must have \`WHERE 1=1\` (subqueries need not): ${head}`);
      }
    } else if (kind === "update" || kind === "delete") {
      if (!/\bWHERE\b/i.test(top)) problems.push(`${kind.toUpperCase()} needs a WHERE clause: ${head}`);
      if (ONE_EQ_ONE.test(top)) problems.push(`${kind.toUpperCase()} must not use \`1=1\`: ${head}`);
    } else if (kind === "merge") {
      const on = /\bON\b\s*(\((?:[^()]|\([^()]*\))*\)|[\s\S]*?)(?=\bWHEN\b)/i.exec(text)?.[1] ?? "";
      if (!/[=<>]/.test(on) || ONE_EQ_ONE.test(on)) problems.push(`MERGE needs an ON condition that joins the source to the target: ${head}`);
    }
    for (const p of patternAndKey(text)) problems.push(`#{${p}} is both a LIKE pattern and a compared (continue) key. MyBatis binds one value to both, so one of them is wrong: give the LIKE its own parameter, e.g. #{init${p[0]!.toUpperCase()}${p.slice(1)}}: ${head}`);
    for (const name of tablesOf(statement)) if (!planned.has(name)) problems.push(`Table ${name} is not in the plan (${[...planned].join(", ")}): ${head}`);
  }
  return [...new Set(problems)];
}

interface Style {
  /** Share of `#{}` parameters with a type comment in front, e.g. `/*!type char(20)*\/`; undefined without parameters. */
  typed?: number;
  /** ...and with a Korean name comment in front. */
  named?: number;
  upper: boolean;
  /** Where a list breaks its lines; undefined when no line starts or ends with a comma. */
  comma?: "leading" | "trailing";
}

const KEYWORDS = /\b(?:select|from|where|and|insert|into|update|set|delete|merge|join|order|group|by)\b/gi;

function styleOf(sql: string): Style {
  const before = [...sql.matchAll(/((?:\/\*(?:(?!\*\/)[\s\S])*\*\/\s*)*)#\{/g)].map((m) => m[1]!);
  const share = (re: RegExp): number | undefined => (before.length ? before.filter((b) => re.test(b)).length / before.length : undefined);
  const code = plain(sql);
  const leading = code.match(/^[ \t]*,/gm)?.length ?? 0;
  const trailing = code.match(/,[ \t]*$/gm)?.length ?? 0;
  const words = code.match(KEYWORDS) ?? [];
  return { typed: share(/\/\*!?\s*type\b/i), named: share(/[가-힣]/), upper: words.every((w) => w === w.toUpperCase()), comma: leading === trailing ? undefined : leading > trailing ? "leading" : "trailing" };
}

/** Where `sql` leaves the habits most of the referenced SQL shares. */
export function styleProblems(sql: string, references: string[]): string[] {
  if (references.length === 0) return [];
  const styles = references.map(styleOf);
  const mine = styleOf(sql);
  const most = (values: Array<number | undefined>): boolean => {
    const known = values.filter((v): v is number => v !== undefined);
    return known.length > 0 && known.filter((v) => v >= 0.5).length * 2 > known.length;
  };
  const out: string[] = [];
  if (mine.typed !== undefined && mine.typed < 0.5 && most(styles.map((s) => s.typed))) out.push("Style: the referenced SQL writes the column type before each parameter, e.g. `/*!type char(20)*/ #{acntNo}`. Do the same, in the exact form of the reference.");
  if (mine.named !== undefined && mine.named < 0.5 && most(styles.map((s) => s.named))) out.push("Style: the referenced SQL writes the Korean name before each parameter, e.g. `/*!계좌번호*/ #{acntNo}`. Do the same, in the exact form of the reference.");
  const commas = new Set(styles.flatMap((s) => s.comma ?? []));
  if (mine.comma && commas.size === 1 && !commas.has(mine.comma)) out.push(`Style: the referenced SQL puts the comma at the ${commas.has("leading") ? "start" : "end"} of the line.`);
  if (!mine.upper && styles.every((s) => s.upper)) out.push("Style: the referenced SQL writes SQL keywords in upper case.");
  return out;
}
