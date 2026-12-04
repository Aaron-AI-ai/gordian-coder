/**
 * Structural check of the files /f-pb-batch-code generates, with no LLM involved.
 * Encodes the mechanical part of the skill's `docs/pb-batch-verification-rule.md`.
 */

import {
  type ClassParts,
  type Cst,
  VALUE_CLASS,
  duplicateImports,
  fieldAnnotations,
  fieldName,
  first,
  has,
  kids,
  methodName,
  parseError,
  parseUnit,
  requireAnnotations,
  text,
  tokens,
} from "../pb-online/skeleton-check";
import { type BatchPlanInputs, CASES, type Datasource, partitionerName, stepName, taskletName } from "./cases";

export type BatchFileRole = "job" | "parallel-job" | "chunk-step" | "tasklet" | "partitioner" | "dto";

const simple = (fq: string): string => fq.trim().slice(fq.trim().lastIndexOf(".") + 1);
const PLACEHOLDER = /\{[A-Z][A-Za-z]*\}/g;

export function roleOf(file: string, inputs: BatchPlanInputs): BatchFileRole | null {
  const f = file.replace(/\\/g, "/");
  const job = inputs.job_name.trim();
  const ends = (suffix: string) => f.endsWith(`/${suffix}`) || f === suffix;
  if (ends(`chunk/job/${job}.java`) || ends(`tasklet/job/${job}.java`)) return "job";
  if (ends(`partition/job/Parallel${job}.java`)) return "parallel-job";
  if (ends(`chunk/step/${stepName(job)}.java`)) return "chunk-step";
  if (ends(`tasklet/step/${taskletName(job)}.java`)) return "tasklet";
  if (ends(`partition/${partitionerName(job)}.java`)) return "partitioner";
  if (inputs.layout && ends(`model/dto/${inputs.layout.dto_name.trim()}.java`)) return "dto";
  return null;
}

/** Source without comments, for string checks that must not match the Javadoc. */
const code = (source: string): string => source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

/** Source text of a node including its comments: the TODO lives in a comment. */
function rawSource(source: string, node: Cst): string {
  const all = tokens(node);
  const last = all[all.length - 1];
  return last ? source.slice(all[0]!.startOffset, last.startOffset + last.image.length) : "";
}

const extendsOf = (decl: Cst): string => text(kids(first(decl, "normalClassDeclaration"), "classExtends")[0] ?? ({ children: {} } as Cst)).replace(/^extends/, "");
const implementsOf = (decl: Cst): string => text(kids(first(decl, "normalClassDeclaration"), "classImplements")[0] ?? ({ children: {} } as Cst));
const constant = (src: string, name: string): string | undefined => new RegExp(`\\b${name}\\s*=\\s*"([^"]*)"`).exec(src)?.[1];
const method = (top: ClassParts, name: string): Cst | undefined => top.methods.find((m) => methodName(m) === name);

function requireTodo(source: string, top: ClassParts, names: string[], cls: string, out: string[]): void {
  const bodies = names.map((n) => method(top, n)).filter((m): m is Cst => !!m).map((m) => rawSource(source, first(m, "methodBody")));
  if (bodies.length > 0 && !bodies.some((b) => b.includes("TODO"))) out.push(`${cls}: the business-logic block must keep its TODO comment`);
}

function checkJob(src: string, decl: Cst, top: ClassParts, inputs: BatchPlanInputs, out: string[]): void {
  const job = inputs.job_name.trim();
  const cls = `class ${top.name}`;
  if (extendsOf(decl) !== "BaseJob") out.push(`${cls} must extend BaseJob`);
  if (constant(src, "JOB_NAME") !== job) out.push(`${cls}: JOB_NAME must be "${job}"`);
  if (!method(top, "job")) out.push(`${cls} is missing job()`);
  if (!method(top, "step")) out.push(`${cls} is missing step()`);
  if (CASES[inputs.case].kind === "chunk") {
    const step = stepName(job);
    if (!new RegExp(`@Qualifier\\(\\s*${step}\\.STEP_BEAN_NAME\\s*\\)`).test(src)) out.push(`${cls} must inject the step with @Qualifier(${step}.STEP_BEAN_NAME)`);
  } else {
    const tasklet = taskletName(job);
    if (!top.fields.some((f) => text(first(f, "unannType")) === tasklet)) out.push(`${cls} must inject ${tasklet}`);
    if (!/getStep\(\s*STEP_NAME\s*,/.test(src)) out.push(`${cls}: step() must return getStep(STEP_NAME, tasklet)`);
  }
}

function checkParallelJob(src: string, decl: Cst, top: ClassParts, inputs: BatchPlanInputs, out: string[]): void {
  const job = inputs.job_name.trim();
  const cls = `class ${top.name}`;
  if (extendsOf(decl) !== "BaseJob") out.push(`${cls} must extend BaseJob`);
  if (constant(src, "JOB_NAME") !== `Parallel${job}`) out.push(`${cls}: JOB_NAME must be "Parallel${job}"`);
  if (!new RegExp(`\\.partitioner\\(\\s*${job}\\.STEP_NAME\\s*,`).test(src)) out.push(`${cls}: the manager step must call .partitioner(${job}.STEP_NAME, ...)`);
  const step = stepName(job);
  if (!new RegExp(`@Qualifier\\(\\s*${step}\\.STEP_BEAN_NAME\\s*\\)`).test(src)) out.push(`${cls} must inject the worker step with @Qualifier(${step}.STEP_BEAN_NAME)`);
}

function requireDatasources(cls: string, src: string, suffix: string, want: Datasource[], out: string[]): void {
  const used = new Set([...src.matchAll(new RegExp(`@Qualifier\\(\\s*"(\\w+)${suffix}"\\s*\\)`, "g"))].map((m) => m[1]!));
  for (const ds of want) if (!used.has(ds)) out.push(`${cls} must use @Qualifier("${ds}${suffix}") as planned`);
  for (const ds of used) if (!want.includes(ds as Datasource)) out.push(`${cls} uses ${ds}${suffix}, but the plan has ${want.map((d) => `${d}${suffix}`).join(", ")}`);
}

function checkChunkStep(source: string, src: string, decl: Cst, top: ClassParts, inputs: BatchPlanInputs, out: string[]): void {
  const spec = CASES[inputs.case];
  const cls = `class ${top.name}`;
  const db = simple(inputs.db_dto ?? "");
  const file = inputs.layout?.dto_name.trim() ?? "";
  const [inT, outT] = [spec.reader === "db" ? db : file, spec.writer === "db" ? db : file];
  if (extendsOf(decl).replace(/\s/g, "") !== `BaseChunk<${inT},${outT}>`) out.push(`${cls} must extend BaseChunk<${inT}, ${outT}>`);
  if (!constant(src, "STEP_BEAN_NAME") && !/\bSTEP_BEAN_NAME\s*=/.test(src)) out.push(`${cls} is missing the STEP_BEAN_NAME constant`);
  for (const name of ["execute", "step"]) if (!method(top, name)) out.push(`${cls} is missing ${name}()`);
  if (spec.reader === "db" && !src.includes(`.queryId("${inputs.reader_query_id?.trim()}")`)) out.push(`${cls}: the reader must use .queryId("${inputs.reader_query_id?.trim()}")`);
  if (spec.writer === "db" && !src.includes(`.statementId("${inputs.writer_statement_id?.trim()}")`)) out.push(`${cls}: the writer must use .statementId("${inputs.writer_statement_id?.trim()}")`);
  const want: Datasource[] = [];
  if (spec.reader === "db") want.push(inputs.reader_datasource ?? "primary");
  if (spec.writer === "db") want.push(inputs.writer_datasource ?? "primary");
  requireDatasources(cls, src, "SqlSessionFactory", [...new Set(want)], out);
  if (inputs.parallel && !/stepExecutionContext\[runStart\w+\]/.test(src)) out.push(`${cls}: a parallel worker step must read its range from stepExecutionContext[runStart...] / [runEnd...]`);
  if (spec.reader === "csv") {
    const skip = inputs.layout?.has_header ? 1 : 0;
    if (!new RegExp(`\\bint\\s+lineToSkip\\s*=\\s*${skip}\\s*;`).test(src)) {
      out.push(`${cls}: the CSV reader must start with int lineToSkip = ${skip}; (has_header=${!!inputs.layout?.has_header}; setLinesToSkip replaces BaseCsvFileReader's own skip)`);
    }
  }
  requireTodo(source, top, ["execute"], cls, out);
}

export const taskletDatasource = (inputs: BatchPlanInputs): Datasource =>
  (CASES[inputs.case].writer === "db" ? inputs.writer_datasource : inputs.reader_datasource) ?? "primary";

function checkTasklet(source: string, src: string, decl: Cst, top: ClassParts, inputs: BatchPlanInputs, out: string[]): void {
  const cls = `class ${top.name}`;
  const fixed = CASES[inputs.case].reader === "fixed";
  const base = fixed ? `FixedDataFileReadTasklet<${inputs.layout?.dto_name.trim()}>` : "BaseTasklet";
  if (extendsOf(decl).replace(/\s/g, "") !== base) out.push(`${cls} must extend ${base}`);
  if (!method(top, "execute")) out.push(`${cls} is missing execute(StepContribution, ChunkContext)`);
  if (fixed && !method(top, "process")) out.push(`${cls} is missing process(${inputs.layout?.dto_name.trim()} data)`);
  const ds = taskletDatasource(inputs);
  requireDatasources(cls, src, "SqlSession", [ds], out);
  const mapper = inputs.mapper_method?.trim() ?? "";
  const iface = simple(mapper.slice(0, mapper.lastIndexOf(".")));
  const call = simple(mapper);
  if (!src.includes(`getMapper(${iface}.class)`)) out.push(`${cls} must get the Mapper with sqlSession.getMapper(${iface}.class)`);
  if (!new RegExp(`\\.${call}\\(`).test(src)) out.push(`${cls} must call the planned Mapper method ${call}()`);
  requireTodo(source, top, ["execute", "process"], cls, out);
}

function checkPartitioner(decl: Cst, top: ClassParts, out: string[]): void {
  if (!implementsOf(decl).replace(/^implements/, "").split(",").some((t) => simple(t.replace(/<.*$/, "")) === "Partitioner")) out.push(`class ${top.name} must implement Partitioner`);
  if (!method(top, "partition")) out.push(`class ${top.name} is missing partition(int gridSize)`);
}

function checkDto(top: ClassParts, inputs: BatchPlanInputs, out: string[]): void {
  const cls = `class ${top.name}`;
  requireAnnotations(cls, top.annotations, VALUE_CLASS, out);
  const want = (inputs.layout?.fields ?? []).map((f) => f.name.trim());
  const got = top.fields.map(fieldName);
  if (want.join(",") !== got.join(",")) out.push(`${cls}: fields must be ${want.join(", ")} in layout order, found ${got.join(", ")}`);
  if (inputs.layout?.format === "fixed") {
    for (const f of top.fields) if (!has(fieldAnnotations(f), "FixedData")) out.push(`${cls}: field ${fieldName(f)} is missing @FixedData(length)`);
  }
}

/** Problems in one generated file; empty when it passes. `file` only decides the role. */
export function checkBatchFile(file: string, source: string, inputs: BatchPlanInputs): string[] {
  const left = [...new Set(source.match(PLACEHOLDER) ?? [])];
  if (left.length > 0) return [`${file}: unreplaced placeholders ${left.join(" ")}`];
  const role = roleOf(file, inputs);
  if (!role) return [];
  let parsed: ReturnType<typeof parseUnit>;
  try {
    parsed = parseUnit(source);
  } catch (err) {
    return [`${file}: Java parse error: ${parseError(err)}`];
  }
  if (!parsed) return [`${file}: Java parse error: no class declaration`];
  const { top, decl, imports } = parsed;
  const src = code(source);
  const out: string[] = [];
  duplicateImports(imports, out);
  switch (role) {
    case "job":
      checkJob(src, decl, top, inputs, out);
      break;
    case "parallel-job":
      checkParallelJob(src, decl, top, inputs, out);
      break;
    case "chunk-step":
      checkChunkStep(source, src, decl, top, inputs, out);
      break;
    case "tasklet":
      checkTasklet(source, src, decl, top, inputs, out);
      break;
    case "partitioner":
      checkPartitioner(decl, top, out);
      break;
    case "dto":
      checkDto(top, inputs, out);
      break;
  }
  return out.map((p) => `${file}: ${p}`);
}
