/**
 * The knowledge documents. Every SQL doc is rendered whole from the facts (XML, Java) and the
 * stored description; only `## 메모` and frontmatter `review: caution` are read back from the old
 * file. The files are the state: `sql_hash` is the SQL now, `described_hash` the SQL the one-line
 * description was written for, `enriched_hash` the same for the detail block, which rides along
 * as JSON in a trailing comment so it can be drawn again without a YAML or section parser.
 */

import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { cautionsOf, plain, tablesOf } from "./facts";
import type { Statement } from "./mapper-xml";
import { type Scan, type Usage, type XmlSource, findUsages, safeSegment } from "./scan";
import { BASE, HOME } from "./templates";

export const RESULT_SHAPES = ["single", "list", "scalar", "none"] as const;

export interface Enrichment {
  domain: string;
  category: string;
  category_name: string;
  result_shape: (typeof RESULT_SHAPES)[number];
  purpose: string;
  search_when: string;
  params?: Array<{ name: string; meaning: string }>;
  notes?: string[];
  warnings?: string[];
  /** Why this query should not be copied; sets `reference: caution`. */
  caution?: string;
  /** Keys of similar statements. */
  similar?: string[];
}

export interface Entry {
  /** `<dir>/<statement id>`: the doc path under the output folder, without `.md`. */
  key: string;
  statement: Statement;
  source: XmlSource;
  usages: Usage[];
  status: "new" | "changed" | "same" | "documented";
  /** The one-line description matches the current SQL. */
  described: boolean;
  /** The SQL changed, so the detail written for the old SQL is dropped. */
  reenrich: boolean;
}

type Stored = Enrichment & { hash: string };

const hashOf = (s: Statement): string => createHash("sha1").update(JSON.stringify([s.sql, s.fragments])).digest("hex").slice(0, 12);

const docFile = (outDir: string, key: string): string => path.join(outDir, `${key}.md`);

const readIf = (file: string): string | undefined => (fs.existsSync(file) ? fs.readFileSync(file, "utf-8") : undefined);

/** Whole file or nothing: an interrupted run must not leave a cut document and a lost memo. */
export function writeAtomic(file: string, content: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, content, "utf-8");
  fs.renameSync(tmp, file);
}

const writeIfMissing = (file: string, content: string): void => {
  if (!fs.existsSync(file)) writeAtomic(file, content);
};

const front = (doc: string): string => /^---\n([\s\S]*?)\n---/.exec(doc.replace(/\r\n/g, "\n"))?.[1] ?? "";

const value = (frontmatter: string, name: string): string | undefined => {
  const raw = new RegExp(`^${name}:[ \\t]*(.+)$`, "m").exec(frontmatter)?.[1]?.trim();
  if (raw === undefined || !raw.startsWith('"')) return raw;
  try {
    return JSON.parse(raw) as string;
  } catch {
    return raw;
  }
};

const listOf = (frontmatter: string, name: string): string[] =>
  (new RegExp(`^${name}:\\n((?:  - .*\\n?)*)`, "m").exec(frontmatter)?.[1] ?? "").split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l.trim().slice(2)) as string);

const MEMO = "## 메모";
const DESC = /<!-- gdc:desc (\{.*\}) -->/;

function readDoc(file: string): { stored?: Stored; memo: string; review: boolean; raw?: string } {
  const raw = readIf(file)?.replace(/\r\n/g, "\n");
  if (raw === undefined) return { memo: "", review: false };
  const json = DESC.exec(raw)?.[1];
  let stored: Stored | undefined;
  try {
    stored = json ? (JSON.parse(json) as Stored) : undefined;
  } catch {
    stored = undefined;
  }
  const heading = /^##[ \t]*메모[ \t]*$/m.exec(raw);
  const memo = heading ? raw.slice(heading.index + heading[0].length).replace(DESC, "").trim() : "";
  return { stored, memo, review: value(front(raw), "review") === "caution", raw };
}

const markdownFiles = (dir: string): string[] =>
  fs.existsSync(dir)
    ? fs.readdirSync(dir, { withFileTypes: true, recursive: true }).filter((e) => e.isFile() && e.name.endsWith(".md")).map((e) => path.join(e.parentPath, e.name))
    : [];

/** `mapper#statement_id` of every SQL doc a person wrote (no `sql_hash`). */
function handWritten(outDir: string): Set<string> {
  const keys = new Set<string>();
  for (const file of markdownFiles(outDir)) {
    const meta = front(fs.readFileSync(file, "utf-8"));
    const mapper = value(meta, "mapper");
    const id = value(meta, "statement_id");
    if (mapper && id && !value(meta, "sql_hash")) keys.add(`${mapper}#${id}`);
  }
  return keys;
}

export function planEntries(scan: Scan, outDir: string, opts: { keepMissing?: boolean } = {}): { entries: Entry[]; removed: string[] } {
  const ids = scan.sources.flatMap((x) => x.mapper.statements.map((s) => ({ namespace: x.mapper.namespace, id: s.id })));
  const usages = findUsages(scan.root, [...new Map(ids.map((i) => [`${i.namespace}.${i.id}`, i])).values()]);
  const manual = handWritten(outDir);
  const entries: Entry[] = [];
  // Keys each scanned XML still has, by its project-relative path.
  const present = new Map<string, Set<string>>();

  for (const source of scan.sources) {
    const taken = new Set<string>();
    for (const statement of source.mapper.statements) {
      // databaseId variants share an id.
      // The 2nd and later variant is named by its databaseId, so reordering the XML moves no memo. Case-insensitive: macOS and Windows share one file.
      const base = safeSegment(statement.id);
      const shared = source.mapper.statements.filter((o) => o.id.toLowerCase() === statement.id.toLowerCase()).length > 1;
      let name = shared && statement.databaseId ? `${base}-${safeSegment(statement.databaseId)}` : base;
      const free = (n: string): boolean => !taken.has(n.toLowerCase());
      for (let n = 2; !free(name); n++) name = `${base}-${statement.databaseId ? safeSegment(statement.databaseId) + "-" : ""}${n}`;
      taken.add(name.toLowerCase());
      const key = `${source.dir}/${name}`;
      const old = readDoc(docFile(outDir, key));
      const status: Entry["status"] =
        old.raw === undefined
          ? manual.has(`${source.mapper.namespace}#${statement.id}`) ? "documented" : "new"
          : value(front(old.raw), "sql_hash") === hashOf(statement) ? "same" : "changed";
      const described = value(front(old.raw ?? ""), "described_hash") === hashOf(statement);
      const reenrich = status === "changed" && value(front(old.raw ?? ""), "enriched_hash") !== undefined;
      entries.push({ key, statement, source, usages: usages.get(`${source.mapper.namespace}.${statement.id}`) ?? [], status, described, reenrich });
    }
    present.set(sourcePath(scan, source), new Set(entries.filter((e) => e.source === source).map((e) => e.key)));
  }

  const removed: string[] = [];
  for (const file of opts.keepMissing ? [] : markdownFiles(outDir)) {
    const meta = front(fs.readFileSync(file, "utf-8"));
    const source = value(meta, "source");
    const id = value(meta, "project_id");
    if (!source || !value(meta, "sql_hash") || value(meta, "status") === "deprecated" || value(meta, "project") !== scan.project) continue;
    // A doc written without an id (non-git run) is not provably ours either.
    if (scan.projectId && id !== scan.projectId) continue;
    const key = path.relative(outDir, file).split(path.sep).join("/").slice(0, -3);
    const keys = present.get(source);
    // Its XML was scanned without it, or is gone.
    if (keys ? !keys.has(key) : !fs.existsSync(path.join(scan.root, source))) removed.push(key);
  }
  return { entries, removed };
}

const sourcePath = (scan: Scan, source: XmlSource): string => path.relative(scan.root, source.file).split(path.sep).join("/");

export function markRemoved(keys: string[], outDir: string): void {
  for (const key of keys) {
    const file = docFile(outDir, key);
    const gone = fs.readFileSync(file, "utf-8").replace(/^---\r?\n/, "---\nstatus: deprecated\n");
    writeAtomic(file, gone.replace(/^reference: .*$/m, 'reference: "caution"'));
  }
}

const slug = (text: string): string => text.trim().toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "");
/** Model text: one line, no HTML comment, no wikilink (OKF links are standard markdown), no U+2028/9 (they split a line for regexes). */
const plainText = (v: string): string => v.replace(/[\u2028\u2029]/g, " ").replace(/\[\[/g, "[ [").replace(/<!--/g, "<! --");
const oneLine = (v: string): string => plainText(v).replace(/\s*\n\s*/g, " ").trim();
const cell = (text: string): string => oneLine(text).replace(/\|/g, "\\|");
const yaml = (v: string): string => JSON.stringify(plainText(v).replace(/\s*\n\s*/g, " "));
const posix = (p: string): string => p.split(path.sep).join("/");

/** A relative markdown link target from one file to another. */
export const href = (from: string, to: string): string => encodeURI(posix(path.relative(path.dirname(from), to))).replace(/\(/g, "%28").replace(/\)/g, "%29").replace(/#/g, "%23");

const tableFile = (outDir: string, name: string): string => path.join(outDir, "_tables", `${safeSegment(name)}.md`);

/** Frontmatter line `name:` set to the already-formatted `text`; added before `updated:` when missing. */
function setLine(doc: string, name: string, text: string): string {
  const line = `${name}: ${text}`;
  const has = new RegExp(`^${name}:.*$`, "m");
  return has.test(front(doc)) ? doc.replace(has, () => line) : doc.replace(/^updated:/m, () => `${line}\nupdated:`);
}

const tagsOf = (kind: string, d?: Enrichment): string[] => ["sql", `sql/${kind}`, ...(d ? [`sql/${slug(d.domain)}/${slug(d.category)}`, `sql/shape/${d.result_shape}`] : [])];

const START = "<!-- gdc:enrich -->";
const END = "<!-- /gdc:enrich -->";

function enrichBlock(d: Enrichment, outDir: string, key: string): string[] {
  const list = (title: string, lines: string[]): string[] => (lines.length ? [`## ${title}`, "", ...lines, ""] : []);
  const similar = (d.similar ?? []).filter((k) => k !== key && docState(outDir, k)).map((k) => `- [${path.posix.basename(k)}](${href(docFile(outDir, key), docFile(outDir, k))}) (${path.posix.dirname(k)})`);
  return [
    START,
    "> [!summary] 용도",
    `> ${cell(d.purpose)}`,
    `> **언제 참고하나:** ${cell(d.search_when)}`,
    "",
    ...list("파라미터", d.params?.length ? ["| 파라미터 | 의미 |", "|---|---|", ...d.params.map((p) => `| \`#{${cell(p.name)}}\` | ${cell(p.meaning)} |`)] : []),
    ...list("작성 포인트", (d.notes ?? []).map((n) => `- ${oneLine(n)}`)),
    ...list("설명상 주의", [...(d.caution ? [d.caution] : []), ...(d.warnings ?? [])].map((w) => `- ${oneLine(w)}`)),
    ...list("유사 SQL", similar),
    END,
  ];
}

const storedLine = (d: Stored): string => `<!-- gdc:desc ${JSON.stringify(d).replace(/>/g, "\\u003e").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029").replace(/\[\[/g, "[\\u005b")} -->`;

function usageLine(u: Usage, scan: Scan, outDir: string, key: string): string {
  const rel = posix(path.relative(scan.root, u.file));
  const how = u.via === "queryId" ? "queryId" : "Mapper 호출";
  const what = `\`${u.method || "?"}\` (${how})`;
  const where = `\`${scan.project}: ${rel}:${u.line}\``;
  // A link that leaves the project would carry this PC's folder layout into the wiki.
  if (path.relative(scan.root, outDir).startsWith("..")) return `- ${where} ${what}`;
  return `- ${where} ${what} [열기](${href(docFile(outDir, key), u.file)}#L${u.line})`;
}

/** Main code line by line; test code one line per file, so it does not bury the real callers. */
function usageLines(usages: Usage[], scan: Scan, outDir: string, key: string): string[] {
  const tests = new Map<string, Usage[]>();
  for (const u of usages) if (u.test) tests.set(u.file, [...(tests.get(u.file) ?? []), u]);
  return [
    ...usages.filter((u) => !u.test).map((u) => usageLine(u, scan, outDir, key)),
    ...[...tests.values()].map((list) => `${usageLine(list[0]!, scan, outDir, key)} · 테스트 ${list.length}곳`),
  ];
}

/** databaseId, then the XML path, then syntax only one database has, then the project's setting. */
function dbmsOf(s: Statement, source: XmlSource, fallback: string): string {
  const declared = s.databaseId?.toLowerCase() ?? "";
  if (declared.startsWith("oracle")) return "oracle";
  if (declared.startsWith("postgres")) return "postgresql";
  if (source.dbms) return source.dbms;
  const text = plain([s.sql, ...s.fragments.map((f) => f.sql)].join("\n"));
  const oracle = /\bSYSDATE\b|\bNVL\s*\(|\bROWNUM\b/i.test(text);
  const postgres = /\bNOW\s*\(\s*\)|::\s*[a-z]|\bON\s+CONFLICT\b|\bLIMIT\b/i.test(text);
  return oracle === postgres ? fallback : oracle ? "oracle" : "postgresql";
}

/** The link to the card of this SQL; written by `writeCards`, kept by every rerun. */
const CARD_LINK = /<!-- gdc:cardlink -->[\s\S]*?<!-- \/gdc:cardlink -->\n?\n?/;

export function setCardLink(outDir: string, key: string, block: string): void {
  const file = docFile(outDir, key);
  const text = readIf(file)?.replace(/\r\n/g, "\n");
  if (text === undefined) return;
  const cleaned = text.replace(CARD_LINK, "");
  const at = cleaned.search(/^## (주의|메모)[ \t]*$/m);
  const next = block && at >= 0 ? `${cleaned.slice(0, at)}${block}\n\n${cleaned.slice(at)}` : cleaned;
  if (next !== text) writeAtomic(file, next);
}

function render(entry: Entry, scan: Scan, outDir: string, old: ReturnType<typeof readDoc>, updated: string): string {
  const { key, statement: s, source } = entry;
  const hash = hashOf(s);
  const oldMeta = front(old.raw ?? "");
  const d = old.stored?.hash === hash ? old.stored : undefined;
  const described = value(oldMeta, "described_hash") === hash;
  const all = [s.sql, ...s.fragments.map((f) => f.sql)].join("\n");
  const tables = tablesOf(all);
  const cautions = [...cautionsOf(s.kind, all), ...s.unresolved.map((id) => `include \`${id}\`를 찾지 못해 SQL이 불완전하다.`)];
  const reference = old.review || cautions.length > 0 || d?.caution ? "caution" : "recommended";
  const list = (name: string, items: string[]): string[] => (items.length ? [`${name}:`, ...items.map((i) => `  - ${yaml(i)}`)] : [`${name}: []`]);
  const meta = [
    "---",
    "type: SQL",
    ...(old.review ? ["review: caution"] : []),
    `title: ${yaml(s.id)}`,
    ...(s.title ? [`xml_title: ${yaml(s.title)}`] : []),
    `description: ${yaml(described ? (value(oldMeta, "description") ?? "") : "")}`,
    `domain: ${yaml(d?.domain ?? "")}`,
    `category: ${yaml(d?.category ?? "")}`,
    `category_name: ${yaml(d?.category_name ?? "")}`,
    `project: ${yaml(source.project)}`,
    `project_id: ${yaml(scan.projectId)}`,
    `module: ${yaml(source.module)}`,
    `dbms: ${yaml(dbmsOf(s, source, scan.dbms))}`,
    `layer: ${yaml(source.layer)}`,
    `query_type: ${s.kind}`,
    `result_shape: ${yaml(d?.result_shape ?? "")}`,
    `reference: ${yaml(reference)}`,
    `mapper: ${source.mapper.namespace}`,
    `statement_id: ${s.id}`,
    `parameter_type: ${yaml(s.parameterType ?? "")}`,
    `result_type: ${yaml(s.resultType ?? "")}`,
    `source: ${yaml(sourcePath(scan, source))}`,
    ...list("tables", tables),
    `search_when: ${yaml(d?.search_when ?? "")}`,
    ...list("tags", tagsOf(s.kind, d)),
    `sql_hash: ${hash}`,
    ...(described ? [`described_hash: ${hash}`] : []),
    ...(d ? [`enriched_hash: ${hash}`] : []),
    `updated: ${updated}`,
    "---",
  ];
  const section = (title: string, lines: string[]): string[] => (lines.length ? [`## ${title}`, "", ...lines, ""] : []);
  const sql = (text: string): string[] => {
    const fence = text.includes("```") ? "````" : "```";
    return [`${fence}${text.includes("</") ? "xml" : "sql"}`, text, fence, ""];
  };

  return [
    ...meta,
    "",
    `# ${s.id}`,
    "",
    ...(d ? [...enrichBlock(d, outDir, key), ""] : []),
    "## SQL",
    "",
    ...sql(s.sql),
    ...s.fragments.flatMap((f) => [`### include: ${f.id}`, "", ...sql(f.sql)]),
    "## 테이블",
    "",
    ...(tables.length ? tables.map((t) => `- [${t}](${href(docFile(outDir, key), tableFile(outDir, t))})`) : ["- 없음"]),
    "",
    "## 사용처",
    "",
    ...(entry.usages.length ? usageLines(entry.usages, scan, outDir, key) : ["- 사용처 없음"]),
    "",
    ...(CARD_LINK.exec(old.raw ?? "")?.[0] ? [CARD_LINK.exec(old.raw ?? "")![0].replace(/\n+$/, ""), ""] : []),
    ...section("주의", cautions.map((w) => `> [!warning] ${cell(w)}\n`)),
    MEMO,
    "",
    ...(old.memo ? [old.memo, ""] : []),
    ...(d ? [storedLine(d), ""] : []),
  ].join("\n");
}

const today = (): string => new Date().toLocaleDateString("sv-SE");

/** Writes the doc only when something besides its date changed. */
function writeDoc(entry: Entry, scan: Scan, outDir: string): void {
  const file = docFile(outDir, entry.key);
  const old = readDoc(file);
  if (old.raw !== undefined && render(entry, scan, outDir, old, value(front(old.raw), "updated") ?? "") === old.raw) return;
  writeAtomic(file, render(entry, scan, outDir, old, today()));
}

export function writeEntries(scan: Scan, entries: Entry[], outDir: string): void {
  writeIfMissing(path.join(outDir, "sqls.base"), BASE);
  // Table docs exist before the SQL docs link to them.
  for (const entry of entries) {
    if (entry.status === "documented") continue;
    for (const table of tablesOf([entry.statement.sql, ...entry.statement.fragments.map((f) => f.sql)].join("\n"))) {
      writeIfMissing(tableFile(outDir, table), tableDoc(table, "", []));
    }
  }
  for (const entry of entries) if (entry.status !== "documented") writeDoc(entry, scan, outDir);
  writeIndexes(outDir);
}

/** The keys of the SQL docs under `under` (a folder or one doc), relative to the wiki. */
export function sqlDocs(outDir: string, under = ""): string[] {
  const full = path.resolve(outDir, under);
  const found = fs.existsSync(full) && fs.statSync(full).isFile() ? [full] : markdownFiles(full);
  return found
    .filter((f) => value(front(fs.readFileSync(f, "utf-8")), "sql_hash"))
    .map((f) => posix(path.relative(outDir, f)).slice(0, -3))
    .sort();
}

const inside = (outDir: string, key: string): boolean => !path.isAbsolute(key) && !key.split(/[\\/]/).includes("..") && path.resolve(outDir, `${key}.md`).startsWith(path.resolve(outDir) + path.sep);

/** What is written for the current SQL; undefined when `key` is not an SQL doc of this wiki. */
export function docState(outDir: string, key: string): { described: boolean; enriched: boolean; deprecated: boolean } | undefined {
  const raw = inside(outDir, key) ? readIf(docFile(outDir, key)) : undefined;
  const meta = front(raw ?? "");
  const hash = value(meta, "sql_hash");
  if (!hash) return undefined;
  return { described: value(meta, "described_hash") === hash, enriched: value(meta, "enriched_hash") === hash, deprecated: value(meta, "status") === "deprecated" };
}

const rawOf = (outDir: string, key: string): string => readDoc(docFile(outDir, key)).raw ?? "";

/** Frontmatter values of an SQL doc. */
export function docFacts(outDir: string, key: string, names: string[]): Record<string, string> {
  const meta = front(rawOf(outDir, key));
  return Object.fromEntries(names.map((n) => [n, value(meta, n) ?? ""]));
}

/** The document as a model should read it: without the memo and the stored JSON. */
export function docBody(outDir: string, key: string): { meta: Record<string, string>; body: string } {
  const raw = rawOf(outDir, key);
  const meta = front(raw);
  const body = raw.slice(raw.indexOf("\n---", 3) + 4).replace(DESC, "").split(/^##[ \t]*메모[ \t]*$/m)[0]!.trim();
  return { meta: Object.fromEntries(["xml_title", "query_type", "dbms", "parameter_type", "result_type"].map((n) => [n, value(meta, n) ?? ""])), body };
}

export interface WikiDoc {
  key: string;
  /** Any frontmatter scalar, "" when absent. */
  meta: (name: string) => string;
  tables: string[];
  /** `## SQL`, with the bodies of its includes. */
  sql: string;
  detail?: Enrichment;
}

/** Every SQL doc of the wiki, read once each. A wiki that does not exist has none. */
export function wikiDocs(outDir: string): WikiDoc[] {
  return markdownFiles(outDir)
    .sort()
    .flatMap((file) => {
      const { raw = "", stored } = readDoc(file);
      const meta = front(raw);
      if (value(meta, "type") !== "SQL") return [];
      const section = /^## SQL[ \t]*\n([\s\S]*?)(?=^## 테이블|^## 사용처|(?![\s\S]))/m.exec(raw)?.[1] ?? "";
      const sql = [...section.matchAll(/^(`{3,})(?:sql|xml)\n([\s\S]*?)\n\1$/gm)].map((m) => m[2]!).join("\n\n");
      return [{ key: posix(path.relative(outDir, file)).slice(0, -3), meta: (name: string) => value(meta, name) ?? "", tables: listOf(meta, "tables"), sql, detail: stored }];
    });
}

export function describeDoc(outDir: string, key: string, description: string): void {
  const file = docFile(outDir, key);
  let doc = readIf(file)!.replace(/\r\n/g, "\n");
  doc = setLine(doc, "description", yaml(oneLine(description)));
  doc = setLine(doc, "described_hash", value(front(doc), "sql_hash")!);
  writeAtomic(file, doc);
}

export function enrichDoc(outDir: string, key: string, detail: Enrichment): void {
  const file = docFile(outDir, key);
  let doc = readIf(file)!.replace(/\r\n/g, "\n");
  const meta = front(doc);
  const hash = value(meta, "sql_hash")!;
  const stored: Stored = { ...detail, hash };
  for (const name of ["domain", "category", "category_name", "result_shape", "search_when"] as const) doc = setLine(doc, name, yaml(detail[name]));
  doc = setLine(doc, "enriched_hash", hash);
  if (detail.caution) doc = setLine(doc, "reference", '"caution"');
  doc = doc.replace(/^tags:\n(?:  - .*\n)*/m, () => `tags:\n${tagsOf(value(meta, "query_type") ?? "", detail).map((t) => `  - ${yaml(t)}`).join("\n")}\n`);
  const block = enrichBlock(detail, outDir, key).join("\n");
  const from = doc.indexOf(START);
  const to = from >= 0 ? doc.indexOf(END, from) : -1;
  doc = to >= 0 ? doc.slice(0, from) + block + doc.slice(to + END.length) : doc.replace(/^## SQL$/m, () => `${block}\n\n## SQL`);
  doc = `${doc.replace(new RegExp(`\\n?${DESC.source}`), "").trimEnd()}\n\n${storedLine(stored)}\n`;
  writeAtomic(file, doc);
}

const INDEX_MARK = "<!-- gdc:index -->";

const tableDoc = (name: string, description: string, lines: string[], memo = ""): string =>
  ["---", "type: SQL Table", `title: ${yaml(name)}`, `description: ${yaml(description)}`, `table_name: ${yaml(name.toUpperCase())}`, "x-gdc: true", "tags:", "  - sql-table", "---", "", `# ${name}`, "", ...(description ? [description, ""] : []), "## 이 테이블을 쓰는 SQL", "", ...lines, "", MEMO, "", ...(memo ? [memo, ""] : [])].join("\n");

const writeIfChanged = (file: string, content: string): void => {
  if (readIf(file) !== content) writeAtomic(file, content);
};

/** The XML, table and root index pages, drawn again from the SQL documents. A page a person wrote stays. */
export function writeIndexes(outDir: string): void {
  const docs = sqlDocs(outDir).map((key) => {
    const meta = front(fs.readFileSync(docFile(outDir, key), "utf-8"));
    return { key, project: value(meta, "project") ?? "", description: value(meta, "description") ?? "", deprecated: value(meta, "status") === "deprecated", tables: listOf(meta, "tables") };
  });
  const ours = (file: string, marker: string): boolean => !fs.existsSync(file) || readIf(file)!.includes(marker);
  const entry = (from: string, d: (typeof docs)[number]): string => `* [${path.posix.basename(d.key)}](${href(from, docFile(outDir, d.key))})${d.description && d.description !== '""' ? ` - ${d.description}` : ""}${d.deprecated ? " (deprecated)" : ""}`;

  const folders = new Map<string, typeof docs>();
  for (const d of docs) folders.set(path.posix.dirname(d.key), [...(folders.get(path.posix.dirname(d.key)) ?? []), d]);
  for (const [folder, list] of folders) {
    const file = path.join(outDir, folder, "index.md");
    if (ours(file, INDEX_MARK)) writeIfChanged(file, [INDEX_MARK, `# ${path.posix.basename(folder)}`, "", ...list.map((d) => entry(file, d)), ""].join("\n"));
  }

  const tables = new Map<string, typeof docs>();
  for (const d of docs) for (const t of d.tables) tables.set(t, [...(tables.get(t) ?? []), d]);
  for (const [name, list] of tables) {
    const file = tableFile(outDir, name);
    if (!ours(file, "x-gdc: true")) continue;
    const old = readDoc(file);
    const lines = [...new Set(list.map((d) => d.project))].sort().flatMap((project) => [`### ${project}`, "", ...list.filter((d) => d.project === project).map((d) => entry(file, d)), ""]);
    writeIfChanged(file, tableDoc(name, value(front(old.raw ?? ""), "description")?.replace(/^""$/, "") ?? "", lines.slice(0, -1), old.memo));
  }

  const root = path.join(outDir, "index.md");
  if (ours(root, INDEX_MARK)) {
    const list = [...folders.keys()].sort().map((f) => `* [${f}](${href(root, path.join(outDir, f, "index.md"))}) - SQL ${folders.get(f)!.length}개`);
    const cards = /<!-- gdc:cards -->[\s\S]*?<!-- \/gdc:cards -->/.exec(readIf(root) ?? "")?.[0];
    writeIfChanged(root, [HOME, "## 목록", "", ...list, "", ...(cards ? [cards, ""] : [])].join("\n"));
  }
}

export function existingCategories(outDir: string): Array<{ domain: string; category: string; category_name: string }> {
  const found = new Map<string, { domain: string; category: string; category_name: string }>();
  for (const file of markdownFiles(outDir)) {
    const meta = front(fs.readFileSync(file, "utf-8"));
    const domain = value(meta, "domain");
    const category = value(meta, "category");
    if (domain && category) found.set(`${domain}/${category}`, { domain, category, category_name: value(meta, "category_name") ?? "" });
  }
  return [...found.values()];
}
