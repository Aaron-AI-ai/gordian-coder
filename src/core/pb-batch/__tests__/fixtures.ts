import * as fs from "node:fs";
import * as path from "node:path";

export const TEMPLATES = path.join(import.meta.dir, "../../../../assets/fico-ai/skills/f-pb-batch-code/templates");

export const TEMPLATE_NAMES = [
  "ChunkJobTemplate.java",
  "ParallelJobTemplate.java",
  "PartitionerLineTemplate.java",
  "PartitionerKeyTemplate.java",
  "ChunkDbToDbStepTemplate.java",
  "ChunkCsvToDbStepTemplate.java",
  "ChunkDbToCsvStepTemplate.java",
  "ChunkFixedToDbStepTemplate.java",
  "ChunkJsonToDbStepTemplate.java",
  "TaskletJobTemplate.java",
  "TaskletFixedToDbTemplate.java",
  "TaskletSelectDbTemplate.java",
  "FileDtoTemplate.java",
] as const;

export const DEFAULTS: Record<string, string> = {
  PackagePath: "x.batch",
  JobName: "SampleJob",
  JobBase: "Sample",
  StepName: "SampleStep",
  StepField: "sampleStep",
  TaskletName: "SampleTasklet",
  PartitionerName: "ParallelSamplePartitioner",
  DtoName: "SampleFileDto",
  DbDto: "x.batch.model.dto.SampleDto",
  DbDtoName: "SampleDto",
  ReaderQueryId: "x.batch.mapper.SampleMapper.selectSample",
  WriterStatementId: "x.batch.mapper.SampleMapper.insertSample",
  ReaderDatasource: "primary",
  WriterDatasource: "primary",
  Datasource: "primary",
  MapperInterface: "x.batch.mapper.SampleMapper",
  MapperSimpleName: "SampleMapper",
  MapperField: "sampleMapper",
  MapperMethod: "insertSample",
  MapperArgs: "",
  ResultType: "SampleDto",
  HeaderLines: "0",
  JavaType: "String",
  Length: "1",
};

/** A shipped template with every placeholder replaced, as the model should leave it. */
export function fillTemplate(name: string, values: Partial<Record<string, string>> = {}): string {
  const all = { ...DEFAULTS, ...values };
  let n = 0;
  return fs
    .readFileSync(path.join(TEMPLATES, name), "utf-8")
    .replace(/\{FieldName\}/g, () => `field${n++}`)
    .replace(/\{([A-Z][A-Za-z]*)\}/g, (_, key: string) => all[key] ?? "x");
}
