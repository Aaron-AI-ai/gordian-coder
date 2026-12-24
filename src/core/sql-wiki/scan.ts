/**
 * Finds a project's mapper XMLs and the Java code that runs their statements.
 */

import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { type MapperXml, includesOf, parseMapperXml } from "./mapper-xml";

export interface XmlSource {
  /** Absolute path of the XML. */
  file: string;
  /** Folder of its documents: `<project>/<module>/<path under resources/mapper>/<XML name>`. */
  dir: string;
  project: string;
  module: string;
  dbms: string;
  layer: string;
  mapper: MapperXml;
}

export interface Scan {
  /** The project root: usages are searched here and `source` paths are relative to it. */
  root: string;
  /** Folder name of this project in the wiki. */
  project: string;
  /** First commit of the repository; empty outside git. */
  projectId: string;
  /** Database of statements that do not show one themselves. */
  dbms: string;
  sources: XmlSource[];
  broken: string[];
}

export interface Usage {
  /** Absolute path of the Java file. */
  file: string;
  method: string;
  line: number;
  via: "mapper" | "queryId";
  test: boolean;
}

const SKIP = new Set(["build", "bin", "target", "out", "node_modules"]);
const LAYERS = ["online", "batch", "daemon", "bsm"];

function walk(dir: string, ext: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!entry.name.startsWith(".") && !SKIP.has(entry.name)) walk(full, ext, out);
    } else if (entry.name.endsWith(ext)) out.push(full);
  }
  return out;
}

const posix = (p: string): string => p.split(path.sep).join("/");

const settingsFile = (dir: string): string | undefined =>
  ["settings.gradle", "settings.gradle.kts"].map((f) => path.join(dir, f)).find((f) => fs.existsSync(f));

/**
 * The project's own files under its root: `src/` and the modules settings.gradle includes.
 * Copies kept elsewhere (samples, evaluation output) would otherwise count as sources.
 * Without any include, the whole root.
 */
function ownFiles(root: string, ext: string): string[] {
  const settings = settingsFile(root);
  const text = settings ? fs.readFileSync(settings, "utf-8").replace(/\/\/[^\n]*/g, "") : "";
  const modules = [...text.matchAll(/^\s*include\b[\s(]*((?:["'][^"']+["'][\s,]*)+)/gm)]
    .flatMap((m) => [...m[1]!.matchAll(/["']([^"']+)["']/g)].map((q) => q[1]!.replace(/^:/, "").replace(/:/g, "/")));
  if (modules.length === 0) return walk(root, ext);
  // An include may not lead out of the project: its files would be read and written into the wiki.
  const inside = (d: string): boolean => !/^(\.\.(\/|$)|\/)/.test(posix(path.relative(root, d))) && !path.isAbsolute(path.relative(root, d));
  const dirs = ["src", ...modules].map((d) => path.resolve(root, d)).filter((d) => inside(d) && fs.existsSync(d));
  return [...new Set(dirs.flatMap((d) => walk(d, ext)))];
}

/** Nearest Gradle root above the target; else cwd when the target is inside it; else the target's folder. */
function projectRoot(target: string, cwd: string): string {
  const start = fs.statSync(target).isDirectory() ? target : path.dirname(target);
  for (let dir = start; dir !== path.dirname(dir); dir = path.dirname(dir)) if (settingsFile(dir)) return dir;
  return path.relative(cwd, start).startsWith("..") ? start : cwd;
}

/** A name taken from a source file becomes one folder or file name, never a path. */
export const safeSegment = (name: string): string => name.replace(/[\\/:*?"<>|]/g, "_").replace(/^\.+$/, "_");

function projectName(root: string): string {
  const settings = settingsFile(root);
  const name = settings ? /rootProject\.name\s*=\s*["']([^"']+)["']/.exec(fs.readFileSync(settings, "utf-8"))?.[1] : undefined;
  return safeSegment(name ?? path.basename(root));
}

function describeXml(root: string, project: string, file: string, mapper: MapperXml): XmlSource {
  const rel = posix(path.relative(root, file));
  const src = `/${rel}`.indexOf("/src/");
  const module = src > 0 ? rel.slice(0, src - 1) : "";
  const under = /(?:^|\/)resources\/(?:mapper\/)?(.*)$/.exec(rel)?.[1] ?? (module ? rel.slice(module.length + 1) : rel);
  const dir = [project, ...`${module}/${under.replace(/\.xml$/, "")}`.split("/").filter(Boolean).map(safeSegment)].join("/");
  const parts = under.toLowerCase().split("/").slice(0, -1);
  const dbms = parts.includes("oracle") ? "oracle" : parts.some((p) => p.startsWith("postgres")) ? "postgresql" : "";
  const layer = LAYERS.find((l) => parts.includes(l)) ?? LAYERS.find((l) => module.endsWith(`-${l}`)) ?? "";
  return { file, dir, project, module, dbms, layer, mapper };
}

const isTest = (root: string, file: string): boolean => /(?:^|\/)src\/[^/]*test[^/]*\//i.test(posix(path.relative(root, file)));

/** `<include refid="other.namespace.id"/>`: fill it in from the XML that has it. */
function resolveIncludes(sources: XmlSource[]): void {
  const all = new Map<string, { namespace: string; sql: string }>(sources.flatMap((s) => [...s.mapper.fragments].map(([id, sql]) => [`${s.mapper.namespace}.${id}`, { namespace: s.mapper.namespace, sql }] as const)));
  for (const statement of sources.flatMap((s) => s.mapper.statements)) {
    const queue = statement.unresolved.splice(0);
    const seen = new Set(queue);
    for (const id of queue) {
      const found = all.get(id);
      if (!found) {
        statement.unresolved.push(id);
        continue;
      }
      statement.fragments.push({ id, sql: found.sql });
      for (const ref of includesOf(found.sql)) {
        const next = all.has(ref) ? ref : `${found.namespace}.${ref}`;
        if (!seen.has(next)) queue.push((seen.add(next), next));
      }
    }
  }
}

const readIf = (file: string): string => (fs.existsSync(file) ? fs.readFileSync(file, "utf-8") : "");

function firstCommit(root: string): string {
  try {
    return execFileSync("git", ["-C", root, "rev-list", "--max-parents=0", "HEAD"], { stdio: ["ignore", "pipe", "ignore"] }).toString().trim().split("\n").sort()[0]!.slice(0, 12);
  } catch {
    return "";
  }
}

/** `project_id`s of the documents under `<outDir>/<name>`. */
export function projectIds(outDir: string, name: string): Set<string> {
  const dir = path.join(outDir, name);
  if (!fs.existsSync(dir)) return new Set();
  return new Set(walk(dir, ".md").flatMap((f) => /^project_id:[ \t]*"?([0-9a-f]+)"?[ \t]*$/m.exec(fs.readFileSync(f, "utf-8"))?.[1] ?? []));
}

/** `name`, or `name-2`… when the wiki already holds another repository under it. */
function folderFor(outDir: string, name: string, id: string): string {
  for (let n = 1; ; n++) {
    const candidate = n === 1 ? name : `${name}-${n}`;
    const ids = projectIds(outDir, candidate);
    if (!id || ids.size === 0 || ids.has(id)) return candidate;
  }
}

/** Set by hand, or the only kind of JDBC URL in the settings; nothing but the kind is kept. */
function defaultDbms(root: string): string {
  try {
    const set = JSON.parse(readIf(path.join(root, ".fico/config/fico_ai.json")))?.sqlWiki?.dbms;
    if (["oracle", "postgresql", "common"].includes(set)) return set;
  } catch {
    // no settings file, or not JSON
  }
  const text = [".yml", ".yaml", ".properties"].flatMap((ext) => ownFiles(root, ext)).map(readIf).join("\n");
  const kinds = [...new Set([...text.matchAll(/jdbc:(?:log4jdbc:)?(oracle|postgresql):/g)].map((m) => m[1]!))];
  return kinds.length === 1 ? kinds[0]! : "unknown";
}

export function scanTarget(target: string, cwd: string, outDir?: string): Scan {
  const full = path.resolve(cwd, target);
  if (!fs.existsSync(full)) throw new Error(`target does not exist: ${full}`);
  const root = projectRoot(full, cwd);
  const projectId = firstCommit(root);
  const name = projectName(root);
  const project = outDir ? folderFor(outDir, name, projectId) : name;
  const files = !fs.statSync(full).isDirectory() ? [full] : full === root ? ownFiles(root, ".xml").filter((f) => !isTest(root, f)) : walk(full, ".xml");
  const sources: XmlSource[] = [];
  const broken: string[] = [];
  for (const file of files.sort()) {
    try {
      const mapper = parseMapperXml(fs.readFileSync(file, "utf-8"));
      if (mapper) sources.push(describeXml(root, project, file, mapper));
    } catch (error) {
      broken.push(`${posix(path.relative(root, file))}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  // `resources/x.xml` and `resources/mapper/x.xml` name the same folder.
  const taken = new Set<string>();
  for (const source of sources) {
    let dir = source.dir;
    for (let n = 2; taken.has(dir.toLowerCase()); n++) dir = `${source.dir}-${n}`;
    taken.add(dir.toLowerCase());
    source.dir = dir;
  }
  resolveIncludes(sources);
  return { root, project, projectId, dbms: defaultDbms(root), sources, broken };
}

/** Comments become spaces; newlines and string literals stay, so line numbers and queryIds survive. */
const uncomment = (java: string): string =>
  java.replace(/("(?:[^"\\\n]|\\.)*")|\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, (m, str: string | undefined) => str ?? m.replace(/[^\n]/g, " "));

const escape = (s: string): string => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// ponytail: the nearest method-like header above the line; a Java parser if this ever names the wrong one.
const METHOD = /^\s*(?:(?:public|protected|private|static|final|synchronized|abstract|default)\s+)*(?:<[^>]+>\s*)?(?!(?:return|new|else|throw)\b)[\w$][\w$.<>\[\], ?]*\s+([\w$]+)\s*\(/;

function enclosing(lines: string[], index: number): string {
  for (let i = index; i >= 0; i--) {
    const name = METHOD.exec(lines[i]!)?.[1];
    if (name) return name;
  }
  return "";
}

/** True when a plain `Simple` in this file means `fqn`. */
function sees(java: string, fqn: string): boolean {
  const pkg = fqn.slice(0, fqn.lastIndexOf("."));
  const simple = fqn.slice(pkg.length + 1);
  const imported = new RegExp(`^\\s*import\\s+([\\w.]+)\\.${escape(simple)}\\s*;`, "m").exec(java)?.[1];
  if (imported) return imported === pkg;
  return new RegExp(`^\\s*(?:package\\s+${escape(pkg)}\\s*;|import\\s+${escape(pkg)}\\.\\*\\s*;)`, "m").test(java);
}

/** Offsets where the statement is run through its mapper interface. */
function mapperCalls(java: string, namespace: string, id: string): number[] {
  const simple = namespace.slice(namespace.lastIndexOf(".") + 1);
  if (!java.includes(simple) || !java.includes(id) || !sees(java, namespace)) return [];
  const type = `(?:${escape(namespace)}|${escape(simple)})`;
  const call = `\\s*(?:\\.|::)\\s*${escape(id)}(?![\\w$])`;
  const chained = `getMapper\\s*\\(\\s*${type}\\.class\\s*\\)`;
  const offsets = [...java.matchAll(new RegExp(`${chained}${call}`, "g"))].map((m) => m.index + m[0].lastIndexOf(id));

  const names = new Set([
    ...[...java.matchAll(new RegExp(`(?<![\\w$])${type}\\s+([a-z_$][\\w$]*)\\s*[;=,):]`, "g"))].map((m) => m[1]!),
    ...[...java.matchAll(new RegExp(`\\bvar\\s+([a-z_$][\\w$]*)\\s*=[^;]*${chained}`, "g"))].map((m) => m[1]!),
  ]);
  for (const name of names) {
    // Every declaration of this name in the file, whatever its type: the nearest one above the call decides.
    const declared = [...java.matchAll(new RegExp(`(?<![\\w$.])((?:[a-z_$][\\w$]*\\.)*[A-Z][\\w$.]*(?:<[^<>()]*>)?|var)\\s+${escape(name)}\\s*(?=[;=,):])(?=([^;]*))`, "g"))].map((m) => ({
      at: m.index,
      ours: m[1] === simple || m[1] === namespace || (m[1] === "var" && new RegExp(chained).test(m[2]!)),
    }));
    for (const m of java.matchAll(new RegExp(`(?<![\\w$])${escape(name)}${call}`, "g"))) {
      const nearest = declared.filter((d) => d.at < m.index).at(-1) ?? declared[0];
      if (nearest?.ours) offsets.push(m.index + m[0].lastIndexOf(id));
    }
  }
  return offsets;
}

export function findUsages(root: string, ids: Array<{ namespace: string; id: string }>): Map<string, Usage[]> {
  const found = new Map<string, Usage[]>();
  // Main code first: it shows how the query is really used.
  const files = ownFiles(root, ".java").sort((a, b) => Number(isTest(root, a)) - Number(isTest(root, b)) || a.localeCompare(b));
  for (const file of files) {
    const java = uncomment(fs.readFileSync(file, "utf-8"));
    const lines = java.split("\n");
    const lineOf = (offset: number): number => java.slice(0, offset).split("\n").length;
    for (const { namespace, id } of ids) {
      const key = `${namespace}.${id}`;
      const hits = new Map<number, Usage["via"]>();
      for (let at = java.indexOf(`"${key}"`); at >= 0; at = java.indexOf(`"${key}"`, at + 1)) hits.set(lineOf(at), "queryId");
      for (const at of mapperCalls(java, namespace, id)) hits.set(lineOf(at), "mapper");
      for (const [line, via] of [...hits].sort((a, b) => a[0] - b[0])) {
        found.set(key, [...(found.get(key) ?? []), { file, method: enclosing(lines, line - 1), line, via, test: isTest(root, file) }]);
      }
    }
  }
  return found;
}
