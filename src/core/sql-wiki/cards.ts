/**
 * Cards: the SQL docs of a wiki grouped by what they do (`card-types.json`, ours), by code alone.
 * A card lists the cases per database; a person picks the standard and writes it under `## 표준`.
 */
import { createHash } from "node:crypto";
import * as fs from "node:fs";
import * as path from "node:path";
import cardTypes from "./card-types.json";
import { docBody, docFacts, href, setCardLink, sqlDocs, writeAtomic } from "./docs";

interface CardType {
  id: string;
  when: string;
  sql?: string;
}
const TYPES = (cardTypes as { types: CardType[] }).types.map((t) => ({ ...t, re: t.sql ? new RegExp(t.sql, "i") : undefined }));

const MIN_CASES = 2;
const SHOWN = 10;
const START = "<!-- gdc:card -->";
const END = "<!-- /gdc:card -->";
const ROOT_START = "<!-- gdc:cards -->";
const ROOT_END = "<!-- /gdc:cards -->";
export const UNDECIDED = "(아직 정하지 않음: 위 사례 중 표준으로 삼을 방식을 여기에 적는다)";

const GROUPS = [
  { name: "공통 (DB 미상 포함)", dbms: ["common", "unknown", ""] },
  { name: "Oracle", dbms: ["oracle"] },
  { name: "PostgreSQL", dbms: ["postgresql"] },
];

const posix = (p: string): string => p.split(path.sep).join("/");
const yaml = (v: string): string => JSON.stringify(v.replace(/[\u2028\u2029\s]+/g, " "));

/** The SQL text of a doc, without leading comments. */
function sqlOf(outDir: string, key: string): { sql: string; queryType: string } {
  const { meta, body } = docBody(outDir, key);
  const sql = /^## SQL\s*\n+```sql\n([\s\S]*?)\n```/m.exec(body)?.[1] ?? "";
  return { sql, queryType: meta.query_type ?? "" };
}

const clean = (sql: string): string => sql.replace(/<!--[\s\S]*?-->/g, "").replace(/--[^\n]*/g, "").trim();

/** Verb folder and type id of one statement. */
export function classify(sql: string, queryType: string): string {
  const text = clean(sql);
  const first = /^[{(\s]*(\w+)/.exec(text)?.[1]?.toUpperCase() ?? "";
  const verb = first === "TRUNCATE" ? "delete" : ["BEGIN", "DECLARE", "CALL", "EXEC"].includes(first) || /^\{\s*(\?\s*=\s*)?CALL/i.test(text) ? "call" : ["SELECT", "INSERT", "UPDATE", "DELETE", "MERGE"].includes(first) ? first.toLowerCase() : queryType || "select";
  const found = TYPES.filter((t) => t.id.startsWith(`${verb}/`)).find((t) => !t.re || t.re.test(text));
  return found?.id ?? `${verb}/other`;
}

interface Case {
  key: string;
  id: string;
  title: string;
  description: string;
  dbms: string;
  project: string;
  sql: string;
}

function collect(outDir: string): Map<string, Case[]> {
  const byType = new Map<string, Case[]>();
  for (const key of sqlDocs(outDir)) {
    const f = docFacts(outDir, key, ["status", "reference", "review", "project", "mapper", "statement_id", "dbms", "description", "title"]);
    if (f.status === "deprecated" || f.reference === "caution" || f.review === "caution") continue;
    const { sql, queryType } = sqlOf(outDir, key);
    if (!sql) continue;
    const type = classify(sql, queryType);
    byType.set(type, [...(byType.get(type) ?? []), { key, id: `${f.project}|${f.mapper}|${f.statement_id}`, title: f.title, description: f.description, dbms: f.dbms, project: f.project, sql }]);
  }
  return byType;
}

/** One statement counts once, however many database variants it has. */
const statements = (cases: Case[]): number => new Set(cases.map((c) => c.id)).size;

const representative = (cases: Case[]): Case => [...cases].sort((a, b) => Number(!a.description) - Number(!b.description) || a.sql.length - b.sql.length || a.key.localeCompare(b.key))[0]!;

const cardFile = (outDir: string, type: string): string => path.join(outDir, "cards", type.split("/")[0]!, type.split("/")[1]!, `${type.split("/")[1]}.md`);

/** What a person wrote below the generated part is kept. */
function tailOf(file: string): string {
  const old = fs.existsSync(file) ? fs.readFileSync(file, "utf-8").replace(/\r\n/g, "\n") : "";
  const at = old.indexOf("\n## 표준");
  return at >= 0 ? old.slice(at + 1) : `## 표준\n\n${UNDECIDED}\n\n## 메모\n`;
}

const standardOf = (tail: string): string => (/^## 표준[ \t]*\n([\s\S]*?)(?=^## |$(?![\s\S]))/m.exec(tail)?.[1] ?? "").trim();
const undecided = (tail: string): boolean => standardOf(tail) === "" || standardOf(tail) === UNDECIDED;

function renderCard(outDir: string, type: string, when: string, cases: Case[]): { text: string; hash: string; refs: string } {
  const file = cardFile(outDir, type);
  const hash = createHash("sha1").update(JSON.stringify(cases.map((c) => [c.key, c.sql, c.description]).sort())).digest("hex").slice(0, 12);
  const link = (c: Case): string => `[${c.title}](${href(file, path.join(outDir, `${c.key}.md`))}) (${c.project})`;
  const refsFile = path.join(path.dirname(file), "references", "cases.md");
  const sections = GROUPS.flatMap((g) => {
    const list = cases.filter((c) => g.dbms.includes(c.dbms));
    if (list.length === 0) return [];
    const rep = representative(list);
    return [
      `## ${g.name}`,
      "",
      `사례 ${statements(list)}건, 프로젝트 ${new Set(list.map((c) => c.project)).size}개.`,
      "",
      "### 대표 사례",
      "",
      `${link(rep)}${rep.description ? ` - ${rep.description.replace(/\s+/g, " ")}` : ""}`,
      "",
      "```sql",
      rep.sql.split("\n").slice(0, 40).join("\n"),
      "```",
      "",
      "### 사례",
      "",
      ...list.slice(0, SHOWN).map((c) => `- ${link(c)}`),
      ...(list.length > SHOWN ? [`- 그 밖 ${list.length - SHOWN}건: [전체 목록](${href(file, refsFile)})`] : []),
      "",
    ];
  });
  const [verb, name] = type.split("/");
  const text = [
    "---",
    "type: SQL Card",
    `title: ${yaml(name!)}`,
    `description: ${yaml(when)}`,
    `card_type: ${yaml(type)}`,
    `cases_hash: ${hash}`,
    "tags:",
    "  - sql-card",
    `  - ${yaml(`sql/${verb}`)}`,
    "---",
    "",
    START,
    `# ${name} - ${when}`,
    "",
    `사례 ${statements(cases)}건. 분류는 플러그인의 \`card-types.json\`이 코드로 정한다. \`caution\`과 \`deprecated\` SQL은 센 것에서 뺐다.`,
    "",
    ...sections,
    END,
    "",
  ].join("\n");
  const refs = ["---", "type: SQL Card Cases", `title: ${yaml(`${name} 전체 사례`)}`, "---", "", `# ${name} 전체 사례`, "", ...GROUPS.flatMap((g) => {
    const list = cases.filter((c) => g.dbms.includes(c.dbms));
    return list.length ? [`## ${g.name}`, "", ...list.map((c) => `- [${c.title}](${href(refsFile, path.join(outDir, `${c.key}.md`))}) (${c.project})`), ""] : [];
  })].join("\n");
  return { text, hash, refs };
}

const same = (file: string, text: string): boolean => fs.existsSync(file) && fs.readFileSync(file, "utf-8") === text;

/** Writes `cards/` from the SQL docs; only cards whose cases changed are rewritten. */
export function writeCards(outDir: string): { cards: number; undecided: string[] } {
  const made: Array<{ type: string; when: string; count: number; undecided: boolean }> = [];
  const linked = new Map<string, string>();
  for (const [type, cases] of [...collect(outDir)].sort()) {
    if (statements(cases) < MIN_CASES) continue;
    const when = TYPES.find((t) => t.id === type)?.when ?? "그 밖";
    const file = cardFile(outDir, type);
    const tail = tailOf(file);
    const { text, refs } = renderCard(outDir, type, when, cases);
    const full = `${text}${tail}`;
    if (!same(file, full)) writeAtomic(file, full);
    const refsFile = path.join(path.dirname(file), "references", "cases.md");
    if (!same(refsFile, refs)) writeAtomic(refsFile, refs);
    made.push({ type, when, count: statements(cases), undecided: undecided(tail) });
    for (const c of cases) {
      const target = cardFile(outDir, type);
      linked.set(c.key, `<!-- gdc:cardlink -->\n## 카드\n\n- [${type}](${href(path.join(outDir, `${c.key}.md`), target)}) - ${when}\n<!-- /gdc:cardlink -->`);
    }
  }

  // A card that lost its cases: dropped if nobody chose a standard, else kept and marked.
  const keep = new Set(made.map((m) => cardFile(outDir, m.type)));
  const cardsDir = path.join(outDir, "cards");
  for (const file of fs.existsSync(cardsDir) ? (fs.readdirSync(cardsDir, { recursive: true }) as string[]).map((f) => path.join(cardsDir, f)) : []) {
    if (!file.endsWith(".md") || keep.has(file) || path.basename(path.dirname(file)) === "references" || path.basename(file) === "index.md") continue;
    const text = fs.readFileSync(file, "utf-8");
    if (!text.includes(START)) continue;
    if (undecided(tailOf(file))) fs.rmSync(path.dirname(file), { recursive: true, force: true });
    else if (!text.includes("status: deprecated")) writeAtomic(file, text.replace(/^---\n/, "---\nstatus: deprecated\n"));
  }

  const index = path.join(cardsDir, "index.md");
  const line = (m: (typeof made)[number]): string => `* [${m.type}](${href(index, cardFile(outDir, m.type))}) - ${m.when}, 사례 ${m.count}건${m.undecided ? " (표준 미정)" : ""}`;
  if (made.length > 0) {
    const body = ["---", "type: SQL Card Index", 'title: "카드"', "---", "", "# 카드", "", ...made.map(line), ""].join("\n");
    if (!same(index, body)) writeAtomic(index, body);
  } else fs.rmSync(index, { force: true });
  for (const key of sqlDocs(outDir)) setCardLink(outDir, key, linked.get(key) ?? "");
  patchRoot(outDir, made, index);
  return { cards: made.length, undecided: made.filter((m) => m.undecided).map((m) => m.type) };
}

/** The cards part of the root index, between its own markers; the rest of the page is left alone. */
function patchRoot(outDir: string, made: Array<{ type: string; when: string; count: number; undecided: boolean }>, index: string): void {
  const root = path.join(outDir, "index.md");
  if (!fs.existsSync(root)) return;
  const text = fs.readFileSync(root, "utf-8");
  if (!text.includes("<!-- gdc:index -->")) return;
  const open = made.filter((m) => m.undecided);
  const block =
    made.length === 0
      ? ""
      : [
          ROOT_START,
          "## 카드",
          "",
          `SQL을 하는 일별로 모은 카드 ${made.length}개: [카드 목록](${href(root, index)})`,
          ...(open.length
            ? ["", "### 표준을 정해 주세요", "", ...open.map((m) => `* [${m.type}](${href(root, cardFile(outDir, m.type))}) - ${m.when}`), "", '에이전트에게 이렇게 말하면 된다: "카드의 `## 표준`을 채워 줘. Oracle은 ○○ 사례, PostgreSQL은 △△ 사례로 정한다."']
            : []),
          ROOT_END,
        ].join("\n");
  const re = new RegExp(`${ROOT_START}[\\s\\S]*?${ROOT_END}\\n?`);
  const next = re.test(text) ? text.replace(re, block ? `${block}\n` : "") : block ? `${text.trimEnd()}\n\n${block}\n` : text;
  if (next !== text) writeAtomic(root, next);
}
