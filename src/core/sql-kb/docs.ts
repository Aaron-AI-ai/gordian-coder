/**
 * The knowledge documents. Every SQL doc is rendered whole from the facts (XML, Java) and the
 * stored description; only `## 메모` and frontmatter `review: caution` are read back from the old
 * file. The description rides along as JSON in a trailing comment, so no YAML or section parser.
 */

import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import { cautionsOf, tablesOf } from "./facts";
import type { Statement } from "./mapper-xml";
import { type Scan, type Usage, type XmlSource, findUsages, safeSegment } from "./scan";
import { HOME, BASE } from "./templates";

export const RESULT_SHAPES = ["single", "list", "scalar", "none"] as const;

export interface Description {
  description: string;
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
  patterns?: Array<{ name: string; description?: string; example?: string }>;
  /** Keys of similar statements. */
  similar?: string[];
  tables?: Array<{ name: string; description: string }>;
}

export interface Entry {
  /** `<dir>/<statement id>`: the doc path under the output folder, without `.md`. */
  key: string;
  statement: Statement;
  source: XmlSource;
  usages: Usage[];
  status: "new" | "changed" | "same" | "documented";
}

type Stored = Description & { hash: string };

const hashOf = (s: Statement): string => createHash("sha1").update(JSON.stringify([s.sql, s.fragments])).digest("hex").slice(0, 12);

const docFile = (outDir: string, key: string): string => path.join(outDir, `${key}.md`);

const readIf = (file: string): string | undefined => (fs.existsSync(file) ? fs.readFileSync(file, "utf-8") : undefined);

function writeFile(file: string, content: string): void {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content, "utf-8");
}

const writeIfMissing = (file: string, content: string): void => {
  if (!fs.existsSync(file)) writeFile(file, content);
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
  const at = raw.indexOf(`\n${MEMO}\n`);
  const memo = at < 0 ? "" : raw.slice(at + MEMO.length + 2).replace(DESC, "").trim();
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

export function planEntries(scan: Scan, outDir: string): { entries: Entry[]; removed: string[] } {
  const ids = scan.sources.flatMap((x) => x.mapper.statements.map((s) => ({ namespace: x.mapper.namespace, id: s.id })));
  const usages = findUsages(scan.root, [...new Map(ids.map((i) => [`${i.namespace}.${i.id}`, i])).values()]);
  const manual = handWritten(outDir);
  const entries: Entry[] = [];
  const removed: string[] = [];

  for (const source of scan.sources) {
    const taken = new Set<string>();
    for (const statement of source.mapper.statements) {
      // databaseId variants share an id.
      const base = safeSegment(statement.id);
      let name = base;
      for (let n = 2; taken.has(name); n++) name = `${base}-${n}`;
      taken.add(name);
      const key = `${source.dir}/${name}`;
      const old = readDoc(docFile(outDir, key));
      const status: Entry["status"] =
        old.raw === undefined
          ? manual.has(`${source.mapper.namespace}#${statement.id}`) ? "documented" : "new"
          : old.stored?.hash === hashOf(statement) ? "same" : "changed";
      entries.push({ key, statement, source, usages: usages.get(`${source.mapper.namespace}.${statement.id}`) ?? [], status });
    }
    // ponytail: only XMLs still present are compared; a deleted XML keeps its documents as they are.
    for (const file of markdownFiles(path.join(outDir, source.dir))) {
      const name = path.basename(file, ".md");
      const meta = front(fs.readFileSync(file, "utf-8"));
      if (!taken.has(name) && value(meta, "sql_hash") && value(meta, "status") !== "removed") removed.push(`${source.dir}/${name}`);
    }
  }
  return { entries, removed };
}

export function markRemoved(keys: string[], outDir: string): void {
  for (const key of keys) {
    const file = docFile(outDir, key);
    writeFile(file, fs.readFileSync(file, "utf-8").replace(/^---\r?\n/, "---\nstatus: removed\n"));
  }
}

const slug = (text: string): string => text.trim().toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "");
const patternName = (name: string): string => `ptn-${slug(name).replace(/^ptn-/, "")}`;
const cell = (text: string): string => text.replace(/\|/g, "\\|").replace(/\s*\n\s*/g, " ");
const yaml = (v: string): string => JSON.stringify(v.replace(/\s*\n\s*/g, " "));

function usageLine(u: Usage, scan: Scan, outDir: string, key: string): string {
  const rel = path.relative(scan.root, u.file).split(path.sep).join("/");
  const how = u.via === "queryId" ? "queryId" : "Mapper 호출";
  const what = `\`${u.method || "?"}\` (${how})`;
  // A link that leaves the project would carry this PC's folder layout into the wiki.
  if (path.relative(scan.root, outDir).startsWith("..")) return `- \`${rel}:${u.line}\` ${what}`;
  const link = path.relative(path.dirname(docFile(outDir, key)), u.file).split(path.sep).join("/");
  return `- [${path.basename(u.file)}:${u.line}](${encodeURI(link)}#L${u.line}) ${what}`;
}

function render(entry: Entry, scan: Scan, known: Set<string>, outDir: string, old: ReturnType<typeof readDoc>, updated: string): string {
  const { key, statement: s, source } = entry;
  const d = old.stored;
  const tables = tablesOf([s.sql, ...s.fragments.map((f) => f.sql)].join("\n"));
  const patterns = [...new Set((d?.patterns ?? []).map((p) => patternName(p.name)))];
  const cautions = [...cautionsOf(s.kind, s.sql), ...(d?.caution ? [d.caution] : [])];
  const reference = old.review || cautions.length > 0 ? "caution" : "recommended";
  const list = (name: string, items: string[]): string[] => (items.length ? [`${name}:`, ...items.map((i) => `  - ${yaml(i)}`)] : [`${name}: []`]);
  const tags = ["sql", `sql/${s.kind}`, ...(d ? [`sql/${slug(d.domain)}/${slug(d.category)}`, `sql/shape/${d.result_shape}`] : [])];
  const meta = [
    "---",
    "type: SQL",
    ...(old.review ? ["review: caution"] : []),
    `title: ${yaml(s.id)}`,
    `description: ${yaml(d?.description ?? "")}`,
    `domain: ${yaml(d?.domain ?? "")}`,
    `category: ${yaml(d?.category ?? "")}`,
    `category_name: ${yaml(d?.category_name ?? "")}`,
    `project: ${yaml(source.project)}`,
    `module: ${yaml(source.module)}`,
    `dbms: ${yaml(source.dbms)}`,
    `layer: ${yaml(source.layer)}`,
    `query_type: ${s.kind}`,
    `result_shape: ${yaml(d?.result_shape ?? "")}`,
    `reference: ${yaml(reference)}`,
    `mapper: ${source.mapper.namespace}`,
    `statement_id: ${s.id}`,
    `parameter_type: ${yaml(s.parameterType ?? "")}`,
    `result_type: ${yaml(s.resultType ?? "")}`,
    `source: ${yaml(path.relative(scan.root, source.file).split(path.sep).join("/"))}`,
    ...list("tables", tables.map((t) => `[[${t}]]`)),
    ...list("patterns", patterns.map((p) => `[[${p}]]`)),
    `search_when: ${yaml(d?.search_when ?? "")}`,
    ...list("tags", tags),
    `sql_hash: ${hashOf(s)}`,
    `described: ${d?.hash === hashOf(s)}`,
    `updated: ${updated}`,
    "---",
  ];
  const section = (title: string, lines: string[]): string[] => (lines.length ? [`## ${title}`, "", ...lines, ""] : []);
  const sql = (text: string): string[] => {
    const fence = text.includes("```") ? "````" : "```";
    return [`${fence}${text.includes("</") ? "xml" : "sql"}`, text, fence, ""];
  };
  const similar = (d?.similar ?? []).filter((k) => known.has(k) && k !== key).map((k) => `- [[${k}|${path.posix.basename(k)}]]`);

  return [
    ...meta,
    "",
    `# ${s.id}`,
    "",
    ...(d ? ["> [!summary] 용도", `> ${cell(d.purpose)}`, `> **언제 참고하나:** ${cell(d.search_when)}`, ""] : []),
    ...section("파라미터", d?.params?.length ? ["| 파라미터 | 의미 |", "|---|---|", ...d.params.map((p) => `| \`#{${cell(p.name)}}\` | ${cell(p.meaning)} |`)] : []),
    "## SQL",
    "",
    ...sql(s.sql),
    ...s.fragments.flatMap((f) => [`### include: ${f.id}`, "", ...sql(f.sql)]),
    "## 테이블",
    "",
    ...(tables.length ? tables.map((t) => `- [[${t}]]`) : ["- 없음"]),
    "",
    "## 사용처",
    "",
    ...(entry.usages.length ? entry.usages.map((u) => usageLine(u, scan, outDir, key)) : ["- 사용처 없음"]),
    "",
    ...section("작성 포인트", (d?.notes ?? []).map((n) => `- ${n}`)),
    ...section("주의", [...cautions, ...(d?.warnings ?? [])].map((w) => `> [!warning] ${cell(w)}\n`)),
    ...section("적용 패턴", patterns.map((p) => `- [[${p}]]`)),
    ...section("유사 SQL", similar),
    MEMO,
    "",
    ...(old.memo ? [old.memo, ""] : []),
    ...(d ? [`<!-- gdc:desc ${JSON.stringify(d).replace(/>/g, "\\u003e")} -->`, ""] : []),
  ].join("\n");
}

const today = (): string => new Date().toLocaleDateString("sv-SE");

/** Writes the doc only when something besides its date changed. */
function writeDoc(entry: Entry, scan: Scan, known: Set<string>, outDir: string, old: ReturnType<typeof readDoc>): void {
  const file = docFile(outDir, entry.key);
  if (old.raw !== undefined && render(entry, scan, known, outDir, old, value(front(old.raw), "updated") ?? "") === old.raw) return;
  writeFile(file, render(entry, scan, known, outDir, old, today()));
}

const tableDoc = (name: string, description: string): string =>
  ["---", "type: Table", `title: ${name}`, `description: ${yaml(description)}`, `table_name: ${name.toUpperCase()}`, "tags:", "  - sql-table", "---", "", `# ${name}`, "", description, "", "## 이 테이블을 쓰는 SQL", "", "![[sqls.base#이 문서를 참조하는 SQL]]", ""].join("\n");

export function writeEntries(scan: Scan, entries: Entry[], outDir: string): void {
  writeIfMissing(path.join(outDir, "sqls-home.md"), HOME);
  writeIfMissing(path.join(outDir, "sqls.base"), BASE);
  const known = new Set(entries.map((e) => e.key));
  for (const entry of entries) {
    if (entry.status === "documented") continue;
    writeDoc(entry, scan, known, outDir, readDoc(docFile(outDir, entry.key)));
    const s = entry.statement;
    for (const table of tablesOf([s.sql, ...s.fragments.map((f) => f.sql)].join("\n"))) {
      writeIfMissing(path.join(outDir, "_tables", `${table}.md`), tableDoc(table, ""));
    }
    const name = path.posix.basename(entry.source.dir);
    writeIfMissing(
      path.join(outDir, entry.source.dir, `${name}.index.md`),
      ["---", "type: Index", `title: ${name}`, `description: ${yaml(`${entry.source.mapper.namespace}의 SQL`)}`, "tags:", "  - sql-index", "---", "", `# ${name}`, "", `\`${entry.source.mapper.namespace}\``, "", "![[sqls.base#같은 폴더 SQL]]", ""].join("\n"),
    );
  }
}

export function applyDescription(entry: Entry, description: Description, scan: Scan, entries: Entry[], outDir: string): void {
  const old = readDoc(docFile(outDir, entry.key));
  old.stored = { ...description, hash: hashOf(entry.statement) };
  writeDoc(entry, scan, new Set(entries.map((e) => e.key)), outDir, old);

  for (const p of description.patterns ?? []) {
    const name = patternName(p.name);
    if (name === "ptn-" || !p.description) continue;
    writeIfMissing(
      path.join(outDir, "_patterns", `${name}.md`),
      ["---", "type: Pattern", `title: ${name}`, `description: ${yaml(p.description)}`, "tags:", "  - sql-pattern", "---", "", `# ${p.name}`, "", p.description, "", ...(p.example ? ["```sql", p.example, "```", ""] : []), "## 이 패턴을 쓰는 SQL", "", "![[sqls.base#이 문서를 참조하는 SQL]]", ""].join("\n"),
    );
  }
  const used = new Set(tablesOf([entry.statement.sql, ...entry.statement.fragments.map((f) => f.sql)].join("\n")));
  for (const t of description.tables ?? []) {
    const name = t.name.trim().toLowerCase();
    const file = path.join(outDir, "_tables", `${name}.md`);
    // Only our own empty stub is filled; a described or hand-written table doc stays.
    if (used.has(name) && t.description && readIf(file) === tableDoc(name, "")) writeFile(file, tableDoc(name, t.description));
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
