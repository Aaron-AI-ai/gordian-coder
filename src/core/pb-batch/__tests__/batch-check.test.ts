import { describe, expect, test } from "bun:test";
import type { BatchCase, BatchPlanInputs } from "../cases";
import { checkBatchFile, roleOf } from "../batch-check";
import { fillTemplate } from "./fixtures";

const P = "m-batch/src/main/java/x/batch";
const layout = (format: "csv" | "fixed" | "json") => ({
  dto_name: "SampleFileDto",
  format,
  fields: [{ name: "field0", java_type: "String", description: "d", length: 1 }],
});
function inputs(c: BatchCase, extra: Partial<BatchPlanInputs> = {}): BatchPlanInputs {
  return {
    job_name: "SampleJob",
    case: c,
    package_path: "x.batch",
    reader_query_id: "x.batch.mapper.SampleMapper.selectSample",
    writer_statement_id: "x.batch.mapper.SampleMapper.insertSample",
    mapper_method: c === "tasklet-select-db" ? "x.batch.mapper.SampleMapper.selectSample" : "x.batch.mapper.SampleMapper.insertSample",
    db_dto: "x.batch.model.dto.SampleDto",
    layout: c === "chunk-db-to-db" || c === "tasklet-select-db" ? undefined : layout(c.includes("fixed") ? "fixed" : c.includes("json") ? "json" : "csv"),
    files: [],
    ...extra,
  };
}
const check = (file: string, source: string, i: BatchPlanInputs) => checkBatchFile(`${P}/${file}`, source, i);
const ranged = { RangeStartParam: "startLine", RangeEndParam: "endLine", RangeType: "int" };

describe("roleOf", () => {
  test("maps planned paths to roles", () => {
    const i = inputs("chunk-csv-to-db", { parallel: true });
    expect(roleOf(`${P}/chunk/job/SampleJob.java`, i)).toBe("job");
    expect(roleOf(`${P}/chunk/step/SampleStep.java`, i)).toBe("chunk-step");
    expect(roleOf(`${P}/partition/job/ParallelSampleJob.java`, i)).toBe("parallel-job");
    expect(roleOf(`${P}/partition/ParallelSamplePartitioner.java`, i)).toBe("partitioner");
    expect(roleOf(`${P}/model/dto/SampleFileDto.java`, i)).toBe("dto");
    expect(roleOf(`${P}/tasklet/step/SampleTasklet.java`, inputs("tasklet-select-db"))).toBe("tasklet");
    expect(roleOf(`${P}/other/Foo.java`, i)).toBeNull();
  });
});

describe("filled templates pass", () => {
  const steps: Array<[BatchCase, string]> = [
    ["chunk-db-to-db", "ChunkDbToDbStepTemplate.java"],
    ["chunk-csv-to-db", "ChunkCsvToDbStepTemplate.java"],
    ["chunk-db-to-csv", "ChunkDbToCsvStepTemplate.java"],
    ["chunk-fixed-to-db", "ChunkFixedToDbStepTemplate.java"],
    ["chunk-json-to-db", "ChunkJsonToDbStepTemplate.java"],
  ];
  test.each(steps)("%s job and step", (c, template) => {
    expect(check("chunk/job/SampleJob.java", fillTemplate("ChunkJobTemplate.java"), inputs(c))).toEqual([]);
    expect(check("chunk/step/SampleStep.java", fillTemplate(template), inputs(c))).toEqual([]);
  });

  test("parallel job and partitioner", () => {
    const i = inputs("chunk-fixed-to-db", { parallel: true });
    expect(check("partition/job/ParallelSampleJob.java", fillTemplate("ParallelJobTemplate.java", ranged), i)).toEqual([]);
    expect(check("partition/ParallelSamplePartitioner.java", fillTemplate("PartitionerLineTemplate.java"), i)).toEqual([]);
    expect(check("chunk/step/SampleStep.java", fillTemplate("ChunkFixedToDbStepTemplate.java"), i)).toEqual([]);
  });

  test("tasklet jobs and tasklets", () => {
    const sel = inputs("tasklet-select-db");
    expect(check("tasklet/job/SampleJob.java", fillTemplate("TaskletJobTemplate.java"), sel)).toEqual([]);
    expect(check("tasklet/step/SampleTasklet.java", fillTemplate("TaskletSelectDbTemplate.java", { MapperMethod: "selectSample" }), sel)).toEqual([]);
    expect(check("tasklet/step/SampleTasklet.java", fillTemplate("TaskletFixedToDbTemplate.java"), inputs("tasklet-fixed-to-db"))).toEqual([]);
  });

  test("dto", () => {
    expect(check("model/dto/SampleFileDto.java", fillTemplate("FileDtoTemplate.java"), inputs("chunk-fixed-to-db"))).toEqual([]);
  });
});

describe("csv header", () => {
  const csv = (has_header?: boolean) => inputs("chunk-csv-to-db", { layout: { ...layout("csv"), has_header } });
  test("a header line must be skipped when the layout has one", () => {
    const src = fillTemplate("ChunkCsvToDbStepTemplate.java", { HeaderLines: "0" });
    expect(check("chunk/step/SampleStep.java", src, csv(true)).join("\n")).toContain("int lineToSkip = 1;");
    expect(check("chunk/step/SampleStep.java", fillTemplate("ChunkCsvToDbStepTemplate.java", { HeaderLines: "1" }), csv(true))).toEqual([]);
  });
  test("no header means no skip", () => {
    expect(check("chunk/step/SampleStep.java", fillTemplate("ChunkCsvToDbStepTemplate.java", { HeaderLines: "1" }), csv(false)).join("\n")).toContain("int lineToSkip = 0;");
  });
});

describe("broken files are reported", () => {
  const has = (problems: string[], part: string) => expect(problems.join("\n")).toContain(part);
  const job = () => fillTemplate("ChunkJobTemplate.java");
  const step = () => fillTemplate("ChunkDbToDbStepTemplate.java");
  const db = inputs("chunk-db-to-db");

  test("a placeholder left", () => has(check("chunk/job/SampleJob.java", job().replace('"SampleJob"', '"{JobName}"'), db), "unreplaced placeholder"));
  test("job does not extend BaseJob", () => has(check("chunk/job/SampleJob.java", job().replace("extends BaseJob", ""), db), "BaseJob"));
  test("JOB_NAME differs", () => has(check("chunk/job/SampleJob.java", job().replace('JOB_NAME = "SampleJob"', 'JOB_NAME = "OtherJob"'), db), "JOB_NAME"));
  test("job wires another step", () => has(check("chunk/job/SampleJob.java", job().replace("@Qualifier(SampleStep.STEP_BEAN_NAME)", "@Qualifier(OtherStep.STEP_BEAN_NAME)"), db), "SampleStep.STEP_BEAN_NAME"));
  test("parallel job name", () =>
    has(check("partition/job/ParallelSampleJob.java", fillTemplate("ParallelJobTemplate.java", ranged).replace('"ParallelSampleJob"', '"SampleJob"'), { ...db, parallel: true }), "ParallelSampleJob"));
  test("parallel job partitions another step", () =>
    has(check("partition/job/ParallelSampleJob.java", fillTemplate("ParallelJobTemplate.java", ranged).replace(".partitioner(SampleJob.STEP_NAME", ".partitioner(OtherJob.STEP_NAME"), { ...db, parallel: true }), "SampleJob.STEP_NAME"));
  test("step types", () => has(check("chunk/step/SampleStep.java", step().replace("BaseChunk<SampleDto, SampleDto>", "BaseChunk<Object, SampleDto>"), db), "BaseChunk<SampleDto, SampleDto>"));
  test("step without STEP_BEAN_NAME", () => has(check("chunk/step/SampleStep.java", step().replaceAll("STEP_BEAN_NAME", "BEAN"), db), "STEP_BEAN_NAME"));
  test("step without execute", () => has(check("chunk/step/SampleStep.java", step().replace("execute(SampleDto data)", "run(SampleDto data)"), db), "execute"));
  test("wrong query id", () => has(check("chunk/step/SampleStep.java", step().replace("SampleMapper.selectSample", "SampleMapper.selectOther"), db), "queryId"));
  test("wrong statement id", () => has(check("chunk/step/SampleStep.java", step().replace("SampleMapper.insertSample", "SampleMapper.insertOther"), db), "statementId"));
  test("datasource differs from the plan", () => has(check("chunk/step/SampleStep.java", step(), { ...db, writer_datasource: "secondary" }), "secondarySqlSessionFactory"));
  test("parallel step without range", () => has(check("chunk/step/SampleStep.java", step().replaceAll("stepExecutionContext[runStartKey]", "jobParameters[a]"), { ...db, parallel: true }), "stepExecutionContext"));
  test("step without TODO", () => has(check("chunk/step/SampleStep.java", step().replace("// TODO:", "//"), db), "TODO"));
  test("tasklet base class", () => has(check("tasklet/step/SampleTasklet.java", fillTemplate("TaskletSelectDbTemplate.java", { MapperMethod: "selectSample" }).replace("extends BaseTasklet", ""), inputs("tasklet-select-db")), "BaseTasklet"));
  test("fixed tasklet without process", () =>
    has(check("tasklet/step/SampleTasklet.java", fillTemplate("TaskletFixedToDbTemplate.java").replace("void process(SampleFileDto data)", "void handle(SampleFileDto data)"), inputs("tasklet-fixed-to-db")), "process"));
  test("tasklet calls another mapper method", () =>
    has(check("tasklet/step/SampleTasklet.java", fillTemplate("TaskletSelectDbTemplate.java", { MapperMethod: "selectOther" }), inputs("tasklet-select-db")), "selectSample"));
  test("partitioner not implementing Partitioner", () =>
    has(check("partition/ParallelSamplePartitioner.java", fillTemplate("PartitionerLineTemplate.java").replace("implements Partitioner", ""), { ...db, parallel: true }), "Partitioner"));
  test("dto field without FixedData", () => has(check("model/dto/SampleFileDto.java", fillTemplate("FileDtoTemplate.java").replace("@FixedData(1)", ""), inputs("chunk-fixed-to-db")), "@FixedData"));
  test("dto fields differ from the layout", () => has(check("model/dto/SampleFileDto.java", fillTemplate("FileDtoTemplate.java").replace("field0", "other"), inputs("chunk-fixed-to-db")), "field0"));
  test("duplicate import", () => has(check("chunk/job/SampleJob.java", job().replace("import org.springframework.batch.core.Job;", "import org.springframework.batch.core.Job;\nimport org.springframework.batch.core.Job;"), db), "duplicate import"));
  test("unparsable source", () => has(check("chunk/job/SampleJob.java", "class {", db), "parse"));
});
