/**
 * Finds a project's mapper XMLs and the Java code that runs their statements.
 */

import * as fs from "node:fs";
import * as path from "node:path";
import { type MapperXml, parseMapperXml } from "./mapper-xml";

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
  sources: XmlSource[];
  broken: string[];
}

export interface Usage {
  /** Absolute path of the Java file. */
  file: string;
  method: string;
  line: number;
  via: "mapper" | "queryId";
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

export function scanTarget(target: string, cwd: string): Scan {
  const full = path.resolve(cwd, target);
  if (!fs.existsSync(full)) throw new Error(`target does not exist: ${full}`);
  const root = projectRoot(full, cwd);
  const project = projectName(root);
  const files = !fs.statSync(full).isDirectory() ? [full] : full === root ? ownFiles(root, ".xml") : walk(full, ".xml");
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
  return { root, sources, broken };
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

export function findUsages(root: string, ids: Array<{ namespace: string; id: string }>): Map<string, Usage[]> {
  const found = new Map<string, Usage[]>();
  const isTest = (file: string): number => Number(/(?:^|\/)src\/[^/]*test[^/]*\//i.test(posix(path.relative(root, file))));
  // Main code first: it shows how the query is really used.
  for (const file of ownFiles(root, ".java").sort((a, b) => isTest(a) - isTest(b) || a.localeCompare(b))) {
    const java = uncomment(fs.readFileSync(file, "utf-8"));
    const lines = java.split("\n");
    for (const { namespace, id } of ids) {
      const key = `${namespace}.${id}`;
      const patterns: Array<[RegExp, Usage["via"]]> = [];
      if (java.includes(`"${key}"`)) patterns.push([new RegExp(escape(`"${key}"`)), "queryId"]);
      const simple = namespace.slice(namespace.lastIndexOf(".") + 1);
      if (java.includes(simple) && sees(java, namespace)) {
        const names = [...java.matchAll(new RegExp(`(?<![\\w$])(?:${escape(namespace)}|${escape(simple)})\\s+([a-z_$][\\w$]*)\\s*[;=,)]`, "g"))].map((m) => escape(m[1]!));
        if (names.length > 0) patterns.push([new RegExp(`(?<![\\w$])(?:${[...new Set(names)].join("|")})\\s*(?:\\.|::)\\s*${escape(id)}(?![\\w$])`), "mapper"]);
      }
      if (patterns.length === 0) continue;
      lines.forEach((line, i) => {
        for (const [pattern, via] of patterns) {
          if (pattern.test(line)) found.set(key, [...(found.get(key) ?? []), { file, method: enclosing(lines, i), line: i + 1, via }]);
        }
      });
    }
  }
  return found;
}
