/**
 * Looks up MyBatis statements and Mapper interface methods in the project, so the plan cannot
 * reference a query that does not exist. Regex over the XML text: no XML parser dependency.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { type BatchPlanInputs, CASES } from "./cases";

const SKIP_DIRS = new Set(["node_modules", "build", "target", "out", "bin", ".git", ".gradle", ".idea", ".fico", ".opencode"]);
const MAPPER_GEN = "/f-db-access-mapper-gen";

function walk(dir: string, accept: (file: string) => boolean, out: string[] = []): string[] {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    const abs = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (!SKIP_DIRS.has(e.name)) walk(abs, accept, out);
    } else if (accept(abs)) out.push(abs);
  }
  return out;
}

interface MapperXml {
  /** The `.../mapper` directory the XML lives under (project-relative). */
  root: string;
  /** DBMS folder right under `mapper/` (e.g. "oracle"), or "" when the XML is not in one. */
  dbms: string;
  namespace: string;
  statements: Map<string, string>;
}

/** The first `mapper` directory under src/main/resources is the root; the folder right under it is the DBMS. */
function placeOf(cwd: string, file: string): { root: string; dbms: string } {
  const parts = path.relative(cwd, file).split(path.sep);
  const res = parts.findIndex((p, i) => p === "resources" && parts[i - 1] === "main" && parts[i - 2] === "src");
  const at = parts.indexOf("mapper", res + 1);
  if (at < 0 || at >= parts.length - 1) return { root: parts.slice(0, -1).join("/"), dbms: "" };
  return { root: parts.slice(0, at + 1).join("/"), dbms: at + 2 < parts.length ? parts[at + 1]! : "" };
}

// ponytail: rescans the project on every plan submit; cache per cwd if plans get slow on big repos.
function readMapperXmls(cwd: string): MapperXml[] {
  const out: MapperXml[] = [];
  const isMainResource = (f: string) => f.split(path.sep).join("/").includes("/src/main/resources/") && f.endsWith(".xml");
  for (const file of walk(cwd, isMainResource)) {
    const source = fs.readFileSync(file, "utf-8");
    const ns = /<mapper\s+namespace\s*=\s*"([^"]+)"/.exec(source)?.[1];
    if (!ns) continue;
    const statements = new Map<string, string>();
    for (const m of source.matchAll(/<(select|insert|update|delete)\s[^>]*?\bid\s*=\s*"([^"]+)"[^>]*>([\s\S]*?)<\/\1>/g)) statements.set(m[2]!, m[3]!);
    out.push({ ...placeOf(cwd, file), namespace: ns.trim(), statements });
  }
  return out;
}

export interface StatementLookup {
  found: boolean;
  /** DBMS folders that hold the namespace but not this statement. */
  missingIn: string[];
  bodies: string[];
}

const splitFq = (fq: string): [string, string] => {
  const at = fq.trim().lastIndexOf(".");
  return [fq.trim().slice(0, at), fq.trim().slice(at + 1)];
};

/**
 * `fqId` = "{namespace}.{id}". Found only when every DBMS folder of the mapper root that holds the
 * namespace has the statement: a DBMS without it fails when the job runs under that profile.
 */
export function findStatement(cwd: string, fqId: string): StatementLookup {
  const [ns, id] = splitFq(fqId);
  const xmls = readMapperXmls(cwd);
  const roots = new Set(xmls.filter((x) => x.namespace === ns).map((x) => x.root));
  const have = new Set<string>();
  const all = new Set<string>();
  const bodies: string[] = [];
  for (const x of xmls) {
    if (!roots.has(x.root)) continue;
    all.add(x.dbms);
    const body = x.namespace === ns ? x.statements.get(id) : undefined;
    if (body === undefined) continue;
    have.add(x.dbms);
    bodies.push(body);
  }
  const missingIn = [...all].filter((d) => !have.has(d)).sort();
  return { found: have.size > 0 && missingIn.length === 0, missingIn, bodies };
}

/** `fqMethod` = "{Mapper interface FQN}.{method}". */
export function hasMapperMethod(cwd: string, fqMethod: string): boolean {
  const [iface, method] = splitFq(fqMethod);
  if (!iface || !method) return false;
  const suffix = `${iface.replace(/\./g, "/")}.java`;
  const files = walk(cwd, (f) => f.split(path.sep).join("/").endsWith(`/${suffix}`));
  const decl = new RegExp(`\\b${method.replace(/[^\w$]/g, "")}\\s*\\(`);
  return files.some((f) => decl.test(fs.readFileSync(f, "utf-8")));
}

function statementProblem(cwd: string, field: string, fqId: string): { problem?: string; lookup: StatementLookup } {
  const lookup = findStatement(cwd, fqId);
  if (lookup.found) return { lookup };
  const where = lookup.missingIn.length > 0 ? ` (missing in mapper/${lookup.missingIn.join(", mapper/")})` : "";
  return {
    lookup,
    problem: `${field}: ${fqId} is not in the project's Mapper XML${where}. Let the user choose an existing one, or tell them to create it first with ${MAPPER_GEN}, and END YOUR TURN.`,
  };
}

/** Plan problems about the Mapper references of the case; empty when they all exist. */
export function mapperProblems(cwd: string, inputs: BatchPlanInputs): string[] {
  const spec = CASES[inputs.case];
  const out: string[] = [];
  if (spec.kind === "tasklet") {
    if (inputs.mapper_method && !hasMapperMethod(cwd, inputs.mapper_method)) {
      out.push(`mapper_method: ${inputs.mapper_method} is not declared in the project's Mapper interface. Let the user choose an existing method, or tell them to create it first with ${MAPPER_GEN}, and END YOUR TURN.`);
    }
    return out;
  }
  if (spec.reader === "db" && inputs.reader_query_id) {
    const { problem, lookup } = statementProblem(cwd, "reader_query_id", inputs.reader_query_id);
    if (problem) out.push(problem);
    else if (inputs.parallel && !lookup.bodies.every((b) => /#\{\s*runStartKey\b/.test(b) && /#\{\s*runEndKey\b/.test(b))) {
      out.push(`reader_query_id: a parallel DB reader needs #{runStartKey} and #{runEndKey} in ${inputs.reader_query_id} for every DBMS (wrap them in <if test="runEndKey != null">). Tell the user to add the range condition with ${MAPPER_GEN}, or plan without parallel, and END YOUR TURN.`);
    }
  }
  if (spec.writer === "db" && inputs.writer_statement_id) {
    const { problem } = statementProblem(cwd, "writer_statement_id", inputs.writer_statement_id);
    if (problem) out.push(problem);
  }
  return out;
}
