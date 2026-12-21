import { isAbsolute, relative } from "node:path";
import type { Diagnostic } from "./parse";

export interface FileErrors {
  file: string;
  errors: Diagnostic[];
}

/** One entry per file — the unit one fixer owns — most errors first, then by path. */
export function groupByFile(diags: Diagnostic[], cwd: string): FileErrors[] {
  const by = new Map<string, Diagnostic[]>();
  for (const d of diags) {
    const rel = isAbsolute(d.file) ? relative(cwd, d.file) : d.file;
    const name = rel.startsWith("..") ? d.file : rel;
    (by.get(name) ?? by.set(name, []).get(name)!).push(d);
  }
  return [...by.entries()]
    .map(([file, errors]) => ({ file, errors: errors.sort((a, b) => a.line - b.line) }))
    .sort((a, b) => b.errors.length - a.errors.length || a.file.localeCompare(b.file));
}
