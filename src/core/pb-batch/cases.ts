/**
 * The /f-pb-batch-code case table, naming rules and plan input checks. Pure: no file system.
 */

export const BATCH_CASES = [
  "chunk-db-to-db",
  "chunk-csv-to-db",
  "chunk-db-to-csv",
  "chunk-fixed-to-db",
  "chunk-json-to-db",
  "tasklet-fixed-to-db",
  "tasklet-select-db",
] as const;
export type BatchCase = (typeof BATCH_CASES)[number];
export type FileFormat = "csv" | "fixed" | "json";
export const DATASOURCES = ["primary", "secondary"] as const;
export type Datasource = (typeof DATASOURCES)[number];

export interface CaseSpec {
  kind: "chunk" | "tasklet";
  reader: "db" | FileFormat;
  writer: "db" | "csv" | "none";
  parallel: boolean;
}

export const CASES: Record<BatchCase, CaseSpec> = {
  "chunk-db-to-db": { kind: "chunk", reader: "db", writer: "db", parallel: true },
  "chunk-csv-to-db": { kind: "chunk", reader: "csv", writer: "db", parallel: true },
  "chunk-db-to-csv": { kind: "chunk", reader: "db", writer: "csv", parallel: false },
  "chunk-fixed-to-db": { kind: "chunk", reader: "fixed", writer: "db", parallel: true },
  "chunk-json-to-db": { kind: "chunk", reader: "json", writer: "db", parallel: true },
  "tasklet-fixed-to-db": { kind: "tasklet", reader: "fixed", writer: "db", parallel: false },
  "tasklet-select-db": { kind: "tasklet", reader: "db", writer: "none", parallel: false },
};

export interface LayoutField {
  name: string;
  java_type: string;
  description: string;
  length?: number;
}

export interface Layout {
  dto_name: string;
  format: FileFormat;
  source?: string;
  has_header?: boolean;
  fields: LayoutField[];
}

export interface BatchPlanInputs {
  job_name: string;
  case: BatchCase;
  parallel?: boolean;
  package_path: string;
  reader_query_id?: string;
  writer_statement_id?: string;
  mapper_method?: string;
  db_dto?: string;
  reader_datasource?: Datasource;
  writer_datasource?: Datasource;
  layout?: Layout;
  files: string[];
}

const jobBase = (job: string): string => job.replace(/Job$/, "");
export const stepName = (job: string): string => `${jobBase(job)}Step`;
export const taskletName = (job: string): string => (jobBase(job).endsWith("Tasklet") ? jobBase(job) : `${jobBase(job)}Tasklet`);
export const partitionerName = (job: string): string => `Parallel${jobBase(job)}Partitioner`;
export const isBatchCase = (value: unknown): value is BatchCase => BATCH_CASES.includes(value as BatchCase);

/** The file side of a case, or null when no file is read or written. */
export function layoutFormat(c: BatchCase): FileFormat | null {
  const spec = CASES[c];
  if (spec.reader !== "db") return spec.reader;
  return spec.writer === "csv" ? "csv" : null;
}

const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "");
const blankOrPlaceholder = (v: unknown): boolean => !str(v) || /[{}]/.test(str(v));

function layoutProblems(layout: Layout | undefined, want: FileFormat, readsCsv: boolean, dbDto: string): string[] {
  if (!layout || typeof layout !== "object") return [`layout: the ${want} file layout (dto_name, fields) is required`];
  const out: string[] = [];
  if (blankOrPlaceholder(layout.dto_name)) out.push("layout.dto_name: the new file DTO class name is required");
  else if (dbDto && str(layout.dto_name) === dbDto.slice(dbDto.lastIndexOf(".") + 1)) out.push(`layout.dto_name must differ from the DB DTO ${dbDto}: the file DTO is a new class`);
  if (readsCsv && typeof layout.has_header !== "boolean") out.push("layout.has_header: whether the CSV's first line is a header (true/false); ask the user if unknown");
  if (layout.format !== want) out.push(`layout.format must be "${want}" for this case`);
  const fields = Array.isArray(layout.fields) ? layout.fields : [];
  if (fields.length === 0) out.push("layout.fields: at least one field is required");
  const seen = new Set<string>();
  fields.forEach((f, i) => {
    for (const key of ["name", "java_type", "description"] as const) {
      if (blankOrPlaceholder(f?.[key])) out.push(`layout.fields[${i}].${key} is required`);
    }
    if (want === "fixed" && !(typeof f?.length === "number" && f.length > 0)) out.push(`layout.fields[${i}].length must be > 0 for a fixed-length file`);
    const name = str(f?.name);
    if (name && seen.has(name)) out.push(`layout.fields[${i}].name: duplicate field name ${name}`);
    seen.add(name);
  });
  return out;
}

/** Missing or wrong plan inputs as lines for the model; empty when the inputs are complete. */
export function inputProblems(inputs: Partial<BatchPlanInputs> | undefined): string[] {
  const i = inputs ?? {};
  const out: string[] = [];
  if (blankOrPlaceholder(i.job_name)) out.push("job_name: the Job class name; only the user can give this");
  else if (!/^[A-Z]\w*Job$/.test(str(i.job_name))) out.push("job_name must end with Job and be a Java class name (e.g. TradeBackupJob)");
  if (blankOrPlaceholder(i.package_path)) out.push("package_path: base package of the -batch module, from the project");
  const files = Array.isArray(i.files) ? i.files.filter((f) => !blankOrPlaceholder(f)) : [];
  if (files.length === 0 || files.length !== (i.files?.length ?? 0)) out.push("files: every file to create, as project-relative paths");
  for (const ds of ["reader_datasource", "writer_datasource"] as const) {
    if (i[ds] !== undefined && !DATASOURCES.includes(i[ds] as Datasource)) out.push(`${ds} must be "primary" or "secondary"`);
  }
  if (!isBatchCase(i.case)) {
    out.push(`case: one of ${BATCH_CASES.join(", ")}; if the request does not decide it, ask the user`);
    return out;
  }
  const spec = CASES[i.case];
  if (i.parallel && !spec.parallel) out.push(`parallel is only for chunk cases whose writer is the DB, not ${i.case}`);
  const need = (field: keyof BatchPlanInputs, why: string) => {
    if (blankOrPlaceholder(i[field])) out.push(`${field}: ${why}`);
  };
  if (spec.kind === "chunk") {
    if (spec.reader === "db") need("reader_query_id", "the select's full id {namespace}.{id}; let the user choose from the project's Mapper XML");
    if (spec.writer === "db") need("writer_statement_id", "the insert/update's full id {namespace}.{id}; let the user choose from the project's Mapper XML");
    if (spec.reader === "db" || spec.writer === "db") need("db_dto", "fully qualified DB DTO class the query uses");
  } else {
    need("mapper_method", "{MapperInterface FQN}.{method}; let the user choose from the project's Mapper interfaces");
  }
  const format = layoutFormat(i.case);
  if (format) out.push(...layoutProblems(i.layout, format, spec.reader === "csv", str(i.db_dto)));
  return out;
}

/** Package-relative paths of the files a complete plan creates, in a stable order. */
export function expectedFileSuffixes(inputs: BatchPlanInputs): string[] {
  const job = str(inputs.job_name);
  const spec = CASES[inputs.case];
  const dto = layoutFormat(inputs.case) && inputs.layout ? [`model/dto/${str(inputs.layout.dto_name)}.java`] : [];
  if (spec.kind === "tasklet") return [`tasklet/job/${job}.java`, `tasklet/step/${taskletName(job)}.java`, ...dto];
  const files = [`chunk/job/${job}.java`, `chunk/step/${stepName(job)}.java`, ...dto];
  if (inputs.parallel) files.push(`partition/job/Parallel${job}.java`, `partition/${partitionerName(job)}.java`);
  return files;
}
