import { describe, expect, test } from "bun:test";
import { type BatchPlanInputs, type LayoutField, expectedFileSuffixes, inputProblems, layoutFormat, partitionerName, stepName, taskletName } from "../cases";

const joined = (inputs: Partial<BatchPlanInputs>) => inputProblems(inputs).join("\n");
const layout = (format: "csv" | "fixed" | "json", fields: LayoutField[] = [{ name: "a", java_type: "String", description: "A", length: 3 }]) => ({
  dto_name: "LoadFileDto",
  format,
  fields,
});
const base = { job_name: "LoadJob", package_path: "x.batch", files: ["f.java"] };

describe("names", () => {
  test("step, tasklet and partitioner names come from the job name", () => {
    expect(stepName("TradeBackupJob")).toBe("TradeBackupStep");
    expect(taskletName("FixedDataFileToDbTaskletJob")).toBe("FixedDataFileToDbTasklet");
    expect(taskletName("LoadJob")).toBe("LoadTasklet");
    expect(partitionerName("TradeBackupJob")).toBe("ParallelTradeBackupPartitioner");
  });

  test("layoutFormat is the file side of the case", () => {
    expect(layoutFormat("chunk-db-to-csv")).toBe("csv");
    expect(layoutFormat("tasklet-fixed-to-db")).toBe("fixed");
    expect(layoutFormat("chunk-db-to-db")).toBeNull();
    expect(layoutFormat("tasklet-select-db")).toBeNull();
  });
});

describe("inputProblems", () => {
  test("lists every always-required field", () => {
    const text = joined({});
    for (const f of ["job_name", "case", "package_path", "files"]) expect(text).toContain(f);
  });

  test("an unknown case is rejected", () => {
    expect(joined({ ...base, case: "chunk-db-to-xml" as never })).toContain("case");
  });

  test("the job name must end with Job", () => {
    expect(joined({ ...base, job_name: "TradeBackup", case: "tasklet-select-db", mapper_method: "x.M.m" })).toContain("job_name must end with Job");
  });

  test("parallel is refused when the writer is not the DB", () => {
    const text = joined({ ...base, case: "chunk-db-to-csv", parallel: true, reader_query_id: "x.M.s", db_dto: "x.D", layout: layout("csv") });
    expect(text).toContain("parallel");
  });

  test("db-to-db needs the reader query, the writer statement and the DB DTO", () => {
    const text = joined({ ...base, case: "chunk-db-to-db" });
    for (const f of ["reader_query_id", "writer_statement_id", "db_dto"]) expect(text).toContain(f);
    expect(text).not.toContain("layout");
  });

  test("a tasklet needs the mapper method and no DB DTO", () => {
    const text = joined({ ...base, case: "tasklet-select-db" });
    expect(text).toContain("mapper_method");
    expect(text).not.toContain("db_dto");
  });

  test("a fixed-length layout needs a length on every field", () => {
    const fields = [{ name: "a", java_type: "String", description: "A" }];
    expect(joined({ ...base, case: "chunk-fixed-to-db", reader_query_id: undefined, writer_statement_id: "x.M.i", db_dto: "x.D", layout: layout("fixed", fields) })).toContain("layout.fields[0].length");
  });

  test("the layout format must match the case", () => {
    expect(joined({ ...base, case: "chunk-csv-to-db", writer_statement_id: "x.M.i", db_dto: "x.D", layout: layout("fixed") })).toContain("layout.format");
  });

  test("duplicate layout field names are rejected", () => {
    const fields = [
      { name: "a", java_type: "String", description: "A" },
      { name: "a", java_type: "Long", description: "B" },
    ];
    expect(joined({ ...base, case: "chunk-csv-to-db", writer_statement_id: "x.M.i", db_dto: "x.D", layout: layout("csv", fields) })).toContain("duplicate");
  });

  test("the file DTO may not share the DB DTO's name", () => {
    const l = { ...layout("csv"), dto_name: "D" };
    expect(joined({ ...base, case: "chunk-csv-to-db", writer_statement_id: "x.M.i", db_dto: "x.D", layout: l })).toContain("layout.dto_name");
  });

  test("a CSV reader needs has_header", () => {
    expect(joined({ ...base, case: "chunk-csv-to-db", writer_statement_id: "x.M.i", db_dto: "x.D", layout: layout("csv") })).toContain("layout.has_header");
    expect(joined({ ...base, case: "chunk-db-to-csv", reader_query_id: "x.M.s", db_dto: "x.D", layout: layout("csv") })).not.toContain("has_header");
  });

  test("datasource must be primary or secondary", () => {
    expect(joined({ ...base, case: "tasklet-select-db", mapper_method: "x.M.m", reader_datasource: "tertiary" as never })).toContain("reader_datasource");
  });

  test("a placeholder left in any field is reported", () => {
    expect(joined({ ...base, job_name: "{JobName}", case: "tasklet-select-db", mapper_method: "x.M.m" })).toContain("job_name");
    expect(joined({ ...base, case: "tasklet-select-db", mapper_method: "{Mapper}.m" })).toContain("mapper_method");
  });

  test("complete inputs have no problems", () => {
    expect(inputProblems({ ...base, case: "chunk-csv-to-db", writer_statement_id: "x.M.i", db_dto: "x.D", layout: { ...layout("csv"), has_header: true } })).toEqual([]);
    expect(inputProblems({ ...base, case: "tasklet-select-db", mapper_method: "x.M.m" })).toEqual([]);
  });
});

describe("expectedFileSuffixes", () => {
  const csv = { ...base, case: "chunk-csv-to-db", writer_statement_id: "x.M.i", db_dto: "x.D", layout: layout("csv") } as BatchPlanInputs;

  test("a single chunk job with a file", () => {
    expect(expectedFileSuffixes(csv)).toEqual(["chunk/job/LoadJob.java", "chunk/step/LoadStep.java", "model/dto/LoadFileDto.java"]);
  });

  test("parallel adds the parallel job and the partitioner", () => {
    expect(expectedFileSuffixes({ ...csv, parallel: true })).toEqual([
      "chunk/job/LoadJob.java",
      "chunk/step/LoadStep.java",
      "model/dto/LoadFileDto.java",
      "partition/job/ParallelLoadJob.java",
      "partition/ParallelLoadPartitioner.java",
    ]);
  });

  test("a tasklet select job", () => {
    expect(expectedFileSuffixes({ ...base, job_name: "SelectJob", case: "tasklet-select-db", mapper_method: "x.M.m" } as BatchPlanInputs)).toEqual([
      "tasklet/job/SelectJob.java",
      "tasklet/step/SelectTasklet.java",
    ]);
  });
});
