/**
 * Finds the SQL documents to imitate. A reader picks by what the query is called and does and by
 * the tables it uses, so both rank; what must not be copied (`caution`, `deprecated`) is left out.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { type FieldTerms, bm25Scores, fieldTerms } from "../kb/bm25";
import { UNDECIDED } from "./cards";
import { type WikiDoc, wikiDocs } from "./docs";
import { DEFAULT_OUT_DIR, configuredDir } from "./workflow";

export const SEARCH_TOOL = "sql_wiki_search";
const FULL = 3;
const LISTED = 8;
const SQL_MAX_CHARS = 6_000;

export interface SearchInput {
  query: string;
  tables?: string[];
  dbms?: string;
  query_type?: string;
}

/** The developer's own name for the query is worth the most, a word inside its SQL the least. */
const WEIGHTS = { title: 5, name: 3, description: 3, search_when: 3, detail: 1, sql: 1 };
/** A document using every asked table outranks one that only reads alike. */
const TABLE_WEIGHT = 0.6;

const terms = (doc: WikiDoc): Record<keyof typeof WEIGHTS, FieldTerms> => ({
  title: fieldTerms(doc.meta("xml_title")),
  name: fieldTerms(doc.key.split("/").slice(-2).join(" ")),
  description: fieldTerms(doc.meta("description")),
  search_when: fieldTerms(doc.meta("search_when")),
  detail: fieldTerms([doc.detail?.purpose, ...(doc.detail?.notes ?? []), ...(doc.detail?.params ?? []).map((p) => p.meaning)].join(" ")),
  sql: fieldTerms(doc.sql),
});

export const wikiDir = (cwd: string): string => path.resolve(cwd, configuredDir(cwd) || DEFAULT_OUT_DIR);
const usable = (doc: WikiDoc): boolean => doc.sql !== "" && doc.meta("reference") !== "caution" && doc.meta("status") !== "deprecated";
const tableName = (name: string): string => name.replace(/"/g, "").split(".").pop()!.trim().toLowerCase();
const sameDb = (doc: WikiDoc, dbms?: string): boolean => !dbms || [dbms.toLowerCase(), "common", "unknown", ""].includes(doc.meta("dbms"));

/** Best first. Another database's SQL and another kind of statement come only after everything that fits. */
export function rankDocs(docs: WikiDoc[], input: SearchInput): WikiDoc[] {
  const pool = docs.filter(usable);
  const wanted = new Set((input.tables ?? []).map(tableName).filter(Boolean));
  const text = bm25Scores(pool.map(terms), WEIGHTS, input.query);
  const best = Math.max(...text, 0) || 1;
  // The same SQL kept in two modules is one example: the better placed copy stays.
  const seen = new Set<string>();
  return pool
    .map((doc, i) => {
      const shared = wanted.size ? doc.tables.filter((t) => wanted.has(tableName(t))).length / wanted.size : 0;
      const fits = Number(sameDb(doc, input.dbms)) + Number(!input.query_type || doc.meta("query_type") === input.query_type);
      return { doc, fits, score: text[i]! / best + TABLE_WEIGHT * shared };
    })
    .filter((r) => r.score > 0)
    .sort((a, b) => b.fits - a.fits || b.score - a.score || a.doc.key.localeCompare(b.doc.key))
    .map((r) => r.doc)
    .filter((d) => !seen.has(d.sql) && seen.add(d.sql));
}

const summary = (doc: WikiDoc): string => [doc.meta("xml_title"), doc.meta("description")].filter(Boolean).join(" - ");

/** What a person wrote under `## 표준` of the card this SQL belongs to. */
function standard(wiki: string, doc: WikiDoc): string {
  const raw = fs.readFileSync(path.join(wiki, `${doc.key}.md`), "utf-8");
  const link = /<!-- gdc:cardlink -->[\s\S]*?\]\(([^)]+)\)/.exec(raw)?.[1];
  const card = link ? path.resolve(wiki, path.dirname(doc.key), decodeURI(link)) : "";
  if (!card || !fs.existsSync(card)) return "";
  const text = /^## 표준[ \t]*\n([\s\S]*?)(?=^## |(?![\s\S]))/m.exec(fs.readFileSync(card, "utf-8"))?.[1]?.trim() ?? "";
  return text === UNDECIDED ? "" : text;
}

function render(wiki: string, doc: WikiDoc, input: SearchInput): string {
  const dbms = doc.meta("dbms");
  const flags = [!sameDb(doc, input.dbms) ? "변환 필요 (다른 DB의 SQL)" : "", dbms === "unknown" ? "DB 확인 필요" : ""].filter(Boolean);
  const rule = standard(wiki, doc);
  const sql = doc.sql.length > SQL_MAX_CHARS ? `${doc.sql.slice(0, SQL_MAX_CHARS)}\n-- … (잘림: 전체는 ${path.join(wiki, `${doc.key}.md`)})` : doc.sql;
  return [
    `==== ${doc.key}`,
    summary(doc),
    `dbms: ${dbms}; ${doc.meta("query_type")}; tables: ${doc.tables.join(", ") || "-"}${flags.length ? `; ${flags.join(", ")}` : ""}`,
    ...(rule ? [`표준: ${rule}`] : []),
    ...(doc.detail?.notes?.length ? ["작성 포인트:", ...doc.detail.notes.map((n) => `- ${n}`)] : []),
    "```sql",
    sql,
    "```",
  ].join("\n");
}

export function searchWiki(cwd: string, input: SearchInput): { text: string; keys: string[] } {
  const wiki = wikiDir(cwd);
  const ranked = rankDocs(wikiDocs(wiki), input);
  if (ranked.length === 0) return { text: "No SQL in the wiki matches. Do not search again; continue from the table schema alone.", keys: [] };
  const rest = ranked.slice(FULL, LISTED);
  const text = [
    ...ranked.slice(0, FULL).map((d) => render(wiki, d, input)),
    ...(rest.length ? [["Also:", ...rest.map((d) => `- ${d.key} - ${summary(d)}`)].join("\n")] : []),
  ].join("\n\n");
  return { text, keys: ranked.slice(0, LISTED).map((d) => d.key) };
}

/** The SQL of these documents; keys that are gone are skipped. */
export function sqlByKey(cwd: string, keys: string[]): Array<{ key: string; sql: string }> {
  return wikiDocs(wikiDir(cwd)).filter((d) => keys.includes(d.key)).map(({ key, sql }) => ({ key, sql }));
}
