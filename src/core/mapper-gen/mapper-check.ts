/**
 * Mechanical check of generated MyBatis DB access code, with no LLM involved.
 * Encodes the checkable part of the skill's `docs/db-access-verification-rule.md`
 * and the per-query-type rules. Java goes through a real parse; the Mapper XML is
 * checked with regular expressions on the statement it owns.
 *
 * Only the planned method, its DTOs and its XML statement are ours. In a file that
 * existed before the run (`baseline`), the rest only has to survive.
 */

import { parse } from "java-parser";
import {
  type Cst,
  VALUE_CLASS,
  annotationsOf,
  checkNewFile,
  duplicateImports,
  fieldName,
  first,
  has,
  kids,
  methodDeclarator,
  methodName,
  parseError,
  parseUnit,
  requireAnnotations,
  text,
  tokens,
} from "../pb-online/skeleton-check";

export type QueryType = "select_one" | "select_list" | "select_paging" | "insert" | "update" | "delete";
export const QUERY_TYPES: readonly QueryType[] = ["select_one", "select_list", "select_paging", "insert", "update", "delete"];

export interface MapperTarget {
  queryType: QueryType;
  methodName: string;
  /** Mapper interface name, e.g. OrderMapper. */
  mapper: string;
  /** Module base package; the Mapper lives in `.mapper`, the DTOs in `.model.dto`. */
  packagePath: string;
}

export const isSelect = (t: QueryType): boolean => t.startsWith("select");
export const dtoBase = (method: string): string => method.charAt(0).toUpperCase() + method.slice(1);

export const PLACEHOLDER =
  /\{(?:PackagePath|MethodName|methodName|EntityName|CurrentDate|AuthorName|QueryDescription|FieldDescription|FieldType|fieldName|TableDescription|columns|schema|tableName|whereConditions|setClause|values|ReturnType|MapperKoreanName|MapperDescription|ParamDescription|ReturnDescription)\}/g;

const PAGING_FIELDS = new Set(["limit", "offset", "page", "size", "pageNo", "pageSize", "pageNum"]);

function returnType(t: MapperTarget): string {
  const result = `${dtoBase(t.methodName)}Result`;
  if (t.queryType === "select_one") return result;
  return isSelect(t.queryType) ? `List<${result}>` : "Integer";
}

interface ParsedInterface {
  name: string;
  annotations: ReturnType<typeof annotationsOf>;
  methods: Cst[];
  imports: string[];
  firstOffset: number;
}

function parseInterface(source: string): ParsedInterface | null {
  const unit = parse(source) as unknown as Cst;
  const ordinary = first(unit, "ordinaryCompilationUnit");
  const decl = ordinary ? kids(ordinary, "typeDeclaration").flatMap((t) => kids(t, "interfaceDeclaration"))[0] : undefined;
  const normal = decl ? kids(decl, "normalInterfaceDeclaration")[0] : undefined;
  if (!decl || !normal) return null;
  return {
    name: text(first(normal, "typeIdentifier")),
    annotations: annotationsOf(kids(decl, "interfaceModifier")),
    methods: kids(first(normal, "interfaceBody"), "interfaceMemberDeclaration").flatMap((m) => kids(m, "interfaceMethodDeclaration")),
    imports: kids(ordinary, "importDeclaration").map((i) => text(i).replace(/^import/, "").replace(/;$/, "")),
    firstOffset: tokens(decl)[0]!.startOffset,
  };
}

const params = (method: Cst): Cst[] =>
  kids(methodDeclarator(method), "formalParameterList")
    .flatMap((l) => kids(l, "formalParameter"))
    .flatMap((p) => kids(p, "variableParaRegularParameter"));

function requireImports(imports: string[], names: string[], out: string[]): void {
  for (const name of names) if (!imports.some((i) => i.endsWith(`.${name}`))) out.push(`missing import for ${name}`);
}

function checkInterface(source: string, t: MapperTarget, baseline: string | undefined, out: string[]): void {
  const iface = parseInterface(source);
  if (!iface) {
    out.push(`no interface found`);
    return;
  }
  const where = `interface ${iface.name}`;
  if (!has(iface.annotations, "Mapper")) out.push(`${where} is missing @Mapper`);
  duplicateImports(iface.imports, out);

  const found = iface.methods.filter((m) => methodName(m) === t.methodName);
  if (found.length === 0) out.push(`method ${t.methodName} was not found`);
  if (found.length > 1) out.push(`method ${t.methodName} is declared ${found.length} times`);
  const method = found[0];
  if (method) {
    const m = `method ${t.methodName}`;
    const want = returnType(t);
    const result = text(first(first(method, "methodHeader"), "result"));
    if (result !== want) out.push(`${m} must return ${want}, found ${result}`);
    const ps = params(method);
    if (ps.some((p) => kids(p, "variableModifier").some((v) => kids(v, "annotation").some((a) => text(first(a, "typeName")) === "Param")))) {
      out.push(`${m} must not use @Param`);
    }
    const param = `${dtoBase(t.methodName)}Parameter`;
    const paging = t.queryType === "select_paging";
    const types = ps.map((p) => text(first(p, "unannType")));
    // The rule fixes the PagingInfo parameter's name, not the DTO parameter's.
    const pagingName = ps[1] ? text(first(ps[1], "variableDeclaratorId")) : "";
    const ok = types.join() === (paging ? `${param},PagingInfo` : param) && (!paging || pagingName === "pagingInfo");
    if (!ok) out.push(`${m} must take (${param} param${paging ? ", PagingInfo pagingInfo" : ""})`);
    if ([result, ...types].some((ty) => /^[a-z]\w*\./.test(ty))) out.push(`${m} uses a fully qualified name; import the type instead`);

    const needed = [param, ...(isSelect(t.queryType) ? [`${dtoBase(t.methodName)}Result`] : [])];
    if (want.startsWith("List<")) needed.push("List");
    if (t.queryType === "select_paging") needed.push("PagingInfo");
    requireImports(iface.imports, needed, out);
  }

  if (baseline === undefined) {
    if (/^ *\t/m.test(source)) out.push("indentation must be 4 spaces, found a tab");
    const head = source.slice(0, iface.firstOffset);
    if (!head.includes("/**")) out.push(`${where} has no Javadoc`);
    else for (const tag of ["@author", "@since"]) if (!head.slice(head.lastIndexOf("/**")).includes(tag)) out.push(`${where} Javadoc is missing ${tag}`);
    return;
  }
  let before: ParsedInterface | null = null;
  try {
    before = parseInterface(baseline);
  } catch {
    // An old file we cannot parse leaves nothing to compare against.
  }
  if (!before) return;
  const now = new Set(iface.methods.map(methodName));
  for (const name of new Set(before.methods.map(methodName))) if (!now.has(name)) out.push(`existing method ${name} was removed`);
  for (const imp of before.imports) if (!iface.imports.includes(imp)) out.push(`existing import ${imp} was removed`);
}

function checkDto(source: string, file: string, t: MapperTarget, out: string[]): void {
  const parsed = parseUnit(source);
  if (!parsed) {
    out.push("no class found");
    return;
  }
  const pkg = /^\s*package\s+([\w.]+)\s*;/m.exec(source)?.[1];
  if (pkg !== `${t.packagePath}.model.dto`) out.push(`package must be ${t.packagePath}.model.dto`);
  requireAnnotations(`class ${parsed.top.name}`, parsed.top.annotations, VALUE_CLASS, out);
  duplicateImports(parsed.imports, out);
  if (t.queryType === "select_paging" && file.endsWith("Parameter.java")) {
    for (const f of parsed.top.fields.map(fieldName)) if (PAGING_FIELDS.has(f)) out.push(`paging Parameter must not have the pagination field ${f}`);
  }
  checkNewFile(source, parsed.top, out);
}

interface Statement {
  tag: string;
  id: string;
  attrs: string;
  body: string;
}

function statements(xml: string): Statement[] {
  const bare = xml.replace(/<!--[\s\S]*?-->/g, "");
  return [...bare.matchAll(/<(select|insert|update|delete)\b([^>]*)>([\s\S]*?)<\/\1\s*>/g)].map((m) => ({
    tag: m[1]!,
    attrs: m[2]!,
    body: m[3]!,
    id: /\bid\s*=\s*"([^"]*)"/.exec(m[2]!)?.[1] ?? "",
  }));
}

const attr = (attrs: string, name: string): string | undefined => new RegExp(`\\b${name}\\s*=\\s*"([^"]*)"`).exec(attrs)?.[1];

function checkXml(source: string, t: MapperTarget, baseline: string | undefined, out: string[]): void {
  const namespace = /<mapper\b[^>]*\bnamespace\s*=\s*"([^"]*)"/.exec(source)?.[1];
  const wantNs = `${t.packagePath}.mapper.${t.mapper}`;
  if (namespace !== wantNs) out.push(`namespace must be ${wantNs}`);

  const all = statements(source);
  const counts = new Map<string, number>();
  for (const s of all) counts.set(s.id, (counts.get(s.id) ?? 0) + 1);
  for (const [id, n] of counts) if (n > 1) out.push(`duplicate statement id="${id}"`);

  const s = all.find((x) => x.id === t.methodName);
  if (!s) {
    out.push(`no statement with id="${t.methodName}"`);
  } else {
    const where = `id="${t.methodName}"`;
    const tag = t.queryType.split("_")[0]!;
    if (s.tag !== tag) out.push(`${where} must be a <${tag}>, found <${s.tag}>`);
    const dto = `${t.packagePath}.model.dto.${dtoBase(t.methodName)}`;
    if (attr(s.attrs, "parameterType") !== `${dto}Parameter`) out.push(`${where} parameterType must be ${dto}Parameter`);
    if (isSelect(t.queryType) && attr(s.attrs, "resultType") !== `${dto}Result`) out.push(`${where} resultType must be ${dto}Result`);
    if (!/<!\[CDATA\[[\s\S]*\]\]>/.test(s.body)) out.push(`${where} SQL must be inside <![CDATA[ ]]>`);
    if (!/\/\*[\s\S]*?\*\//.test(s.body)) out.push(`${where} SQL needs a /* description */ comment`);
    if (s.body.includes("${")) out.push(`${where} uses \${}; bind with #{}`);
    if (t.queryType === "select_paging" && /\b(?:LIMIT|OFFSET)\b/i.test(s.body.replace(/\/\*[\s\S]*?\*\//g, ""))) {
      out.push(`${where} must not contain LIMIT/OFFSET; the framework pages it`);
    }
  }

  if (baseline === undefined) return;
  const now = new Set(all.map((x) => x.id));
  for (const id of new Set(statements(baseline).map((x) => x.id))) if (id && !now.has(id)) out.push(`existing statement id="${id}" was removed`);
}

/**
 * `file` is project-relative with forward slashes. `baseline` is the file's content before
 * the run, undefined for a new file. Problems are prefixed with the file.
 */
export function checkMapperFile(file: string, source: string, t: MapperTarget, baseline?: string): { problems: string[] } {
  const base = dtoBase(t.methodName);
  const kind = file.endsWith(`/${t.mapper}.xml`)
    ? "xml"
    : file.endsWith(`/mapper/${t.mapper}.java`)
      ? "interface"
      : file.endsWith(`/model/dto/${base}Parameter.java`) || file.endsWith(`/model/dto/${base}Result.java`)
        ? "dto"
        : null;
  if (!kind) return { problems: [] };

  const left = [...new Set(source.match(PLACEHOLDER) ?? [])];
  if (left.length > 0) return { problems: [`${file}: unreplaced placeholders ${left.join(" ")}`] };

  const out: string[] = [];
  if (kind === "xml") checkXml(source, t, baseline, out);
  else {
    try {
      if (kind === "interface") checkInterface(source, t, baseline, out);
      else checkDto(source, file, t, out);
    } catch (err) {
      return { problems: [`${file}: does not parse as Java: ${parseError(err)}`] };
    }
  }
  return { problems: out.map((p) => `${file}: ${p}`) };
}
