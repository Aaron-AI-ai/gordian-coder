/**
 * MyBatis mapper XML → its statements, with the SQL text verbatim.
 * ponytail: no XML parser. Comments and CDATA are blanked (same length) before tags are
 * matched, so a `<select>` written inside them is not a statement.
 */

export type StatementKind = "select" | "insert" | "update" | "delete";

export interface Statement {
  id: string;
  kind: StatementKind;
  sql: string;
  /** `<sql>` fragments this statement includes. */
  fragments: Array<{ id: string; sql: string }>;
  /** Includes not found in this file; the scan looks for them in the other XMLs. */
  unresolved: string[];
  parameterType?: string;
  resultType?: string;
  databaseId?: string;
  /** The comment right above the tag: the name its developer gave the query. */
  title?: string;
}

export interface MapperXml {
  namespace: string;
  statements: Statement[];
  /** `<sql>` bodies by id. */
  fragments: Map<string, string>;
}

const blank = (xml: string): string => xml.replace(/<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>/g, (m) => " ".repeat(m.length));

const attr = (attrs: string, name: string): string | undefined => new RegExp(`\\b${name}\\s*=\\s*("|')(.*?)\\1`).exec(attrs)?.[2];

/** A lone CDATA wrapper is noise; anything else (dynamic tags) is part of the query. Indentation shared by all lines goes. */
function body(raw: string): string {
  const lone = /^\s*<!\[CDATA\[((?:(?!\]\]>)[\s\S])*)\]\]>\s*$/.exec(raw);
  const lines = (lone ? lone[1]! : raw).replace(/^(?:[ \t]*\r?\n)+/, "").trimEnd().split(/\r?\n/);
  const indent = Math.min(...lines.filter((l) => l.trim()).map((l) => /^[ \t]*/.exec(l)![0].length));
  return lines.map((l) => l.slice(Number.isFinite(indent) ? indent : 0)).join("\n").trim();
}

interface Element {
  tag: string;
  attrs: string;
  inner: string;
  title?: string;
}

/** The comment that ends where the tag starts. One holding a tag is commented-out XML, not a title. */
function titleAbove(before: string): string | undefined {
  const above = before.trimEnd();
  if (!above.endsWith("-->")) return undefined;
  const text = above.slice(above.lastIndexOf("<!--") + 4, -3);
  if (/<\/?\w/.test(text)) return undefined;
  return text.replace(/[=*-]{3,}/g, " ").replace(/\s+/g, " ").trim().slice(0, 200) || undefined;
}

function elements(xml: string, masked: string): Element[] {
  const out: Element[] = [];
  const open = /<(select|insert|update|delete|sql)\b((?:"[^"]*"|'[^']*'|[^>"'])*?)(\/?)>/g;
  for (let m = open.exec(masked); m; m = open.exec(masked)) {
    if (m[3]) continue;
    const start = m.index + m[0].length;
    const close = new RegExp(`</${m[1]}\\s*>`, "g");
    close.lastIndex = start;
    const end = close.exec(masked);
    if (!end) throw new Error(`<${m[1]} ${m[2]!.trim()}> is not closed`);
    out.push({ tag: m[1]!, attrs: xml.slice(m.index, start), inner: xml.slice(start, end.index), title: titleAbove(xml.slice(0, m.index)) });
    open.lastIndex = close.lastIndex;
  }
  return out;
}

export const includesOf = (sql: string): string[] => [...sql.matchAll(/<include\b[^>]*?\brefid\s*=\s*["']([^"']+)["']/g)].map((m) => m[1]!);

export function parseMapperXml(xml: string): MapperXml | null {
  const masked = blank(xml);
  const root = /<mapper\b[^>]*>/.exec(masked);
  const namespace = root ? attr(xml.slice(root.index, root.index + root[0].length), "namespace") : undefined;
  if (!namespace) return null;

  const all = elements(xml, masked);
  const fragments = new Map(all.filter((e) => e.tag === "sql").map((e) => [attr(e.attrs, "id") ?? "", e.inner]));
  const included = (inner: string, seen: Set<string>, unresolved: string[]): Statement["fragments"] =>
    includesOf(inner).flatMap((ref) => {
      const id = ref.startsWith(`${namespace}.`) ? ref.slice(namespace.length + 1) : ref;
      if (seen.has(id)) return [];
      seen.add(id);
      const found = fragments.get(id);
      if (found === undefined) {
        unresolved.push(id);
        return [];
      }
      return [{ id, sql: body(found) }, ...included(found, seen, unresolved)];
    });

  const statements = all
    .filter((e) => e.tag !== "sql" && attr(e.attrs, "id"))
    .map((e): Statement => {
      const unresolved: string[] = [];
      return {
        id: attr(e.attrs, "id")!,
        kind: e.tag as StatementKind,
        sql: body(e.inner),
        fragments: included(e.inner, new Set(), unresolved),
        unresolved,
        parameterType: attr(e.attrs, "parameterType"),
        resultType: attr(e.attrs, "resultType") ?? attr(e.attrs, "resultMap"),
        databaseId: attr(e.attrs, "databaseId"),
        title: e.title,
      };
    });
  return { namespace, statements, fragments: new Map([...fragments].map(([id, inner]) => [id, body(inner)])) };
}
