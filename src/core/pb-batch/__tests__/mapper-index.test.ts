import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import type { BatchPlanInputs } from "../cases";
import { findStatement, hasMapperMethod, mapperProblems } from "../mapper-index";

let cwd: string;
const RES = "m-batch/src/main/resources/mapper";
const NS = "x.batch.mapper.SMapper";

function write(rel: string, content: string): void {
  const abs = path.join(cwd, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content);
}
const xml = (body: string, ns = NS) => `<?xml version="1.0"?>\n<mapper namespace="${ns}">\n${body}\n</mapper>`;
const SELECT = `<select id="selectS" resultType="x.D">SELECT * FROM t</select>`;
const SELECT_RANGED = `<select id="selectS" resultType="x.D">SELECT * FROM t <if test="runEndKey != null">WHERE id BETWEEN #{runStartKey} AND #{runEndKey}</if></select>`;
const INSERT = `<insert id="insertS">INSERT INTO t VALUES (#{a})</insert>`;

beforeEach(() => {
  cwd = fs.mkdtempSync(path.join(os.tmpdir(), "pb-batch-mapper-"));
  write("m-batch/src/main/java/x/batch/mapper/SMapper.java", "package x.batch.mapper;\n\npublic interface SMapper {\n    List<D> selectS(PagingInfo p);\n    int insertS(D d);\n}\n");
});
afterEach(() => fs.rmSync(cwd, { recursive: true, force: true }));

describe("findStatement", () => {
  test("found in every dbms folder", () => {
    write(`${RES}/oracle/batch/S.xml`, xml(SELECT));
    write(`${RES}/postgres/batch/S.xml`, xml(SELECT));
    expect(findStatement(cwd, `${NS}.selectS`)).toMatchObject({ found: true, missingIn: [] });
  });

  test("missing from one dbms folder", () => {
    write(`${RES}/oracle/batch/S.xml`, xml(INSERT));
    write(`${RES}/postgres/batch/S.xml`, xml(SELECT));
    expect(findStatement(cwd, `${NS}.selectS`)).toMatchObject({ found: false, missingIn: ["oracle"] });
  });

  test("a dbms folder without the namespace at all", () => {
    write(`${RES}/oracle/batch/S.xml`, xml(SELECT));
    write(`${RES}/postgres/batch/Other.xml`, xml(SELECT, "x.batch.mapper.Other"));
    expect(findStatement(cwd, `${NS}.selectS`)).toMatchObject({ found: false, missingIn: ["postgres"] });
  });

  test("test resources are not part of the lookup", () => {
    write(`${RES}/postgres/batch/S.xml`, xml(SELECT));
    write(`m-batch/src/test/resources/mapper/oracle/S.xml`, xml(INSERT));
    expect(findStatement(cwd, `${NS}.selectS`)).toMatchObject({ found: true, missingIn: [] });
  });

  test("a mapper folder without dbms subfolders", () => {
    write(`${RES}/S.xml`, xml(SELECT));
    expect(findStatement(cwd, `${NS}.selectS`).found).toBe(true);
  });

  test("absent everywhere", () => {
    write(`${RES}/postgres/batch/S.xml`, xml(SELECT));
    expect(findStatement(cwd, `${NS}.nope`).found).toBe(false);
  });

  test("ignores build output and node_modules", () => {
    write(`m-batch/build/resources/main/mapper/postgres/S.xml`, xml(SELECT));
    write(`node_modules/p/mapper/S.xml`, xml(SELECT));
    expect(findStatement(cwd, `${NS}.selectS`).found).toBe(false);
  });

  test("returns the statement bodies", () => {
    write(`${RES}/postgres/batch/S.xml`, xml(SELECT_RANGED));
    expect(findStatement(cwd, `${NS}.selectS`).bodies[0]).toContain("#{runStartKey}");
  });
});

describe("hasMapperMethod", () => {
  test("a declared method", () => {
    expect(hasMapperMethod(cwd, `${NS}.insertS`)).toBe(true);
  });
  test("an undeclared method or interface", () => {
    expect(hasMapperMethod(cwd, `${NS}.deleteS`)).toBe(false);
    expect(hasMapperMethod(cwd, "x.batch.mapper.Other.insertS")).toBe(false);
  });
});

describe("mapperProblems", () => {
  const dbToDb = (extra: Partial<BatchPlanInputs> = {}): BatchPlanInputs => ({
    job_name: "SJob",
    case: "chunk-db-to-db",
    package_path: "x.batch",
    reader_query_id: `${NS}.selectS`,
    writer_statement_id: `${NS}.insertS`,
    db_dto: "x.D",
    files: [],
    ...extra,
  });

  test("a missing statement points to /f-db-access-mapper-gen", () => {
    write(`${RES}/postgres/batch/S.xml`, xml(SELECT));
    const text = mapperProblems(cwd, dbToDb()).join("\n");
    expect(text).toContain(`${NS}.insertS`);
    expect(text).toContain("/f-db-access-mapper-gen");
  });

  test("a parallel DB reader needs the range keys in every copy", () => {
    write(`${RES}/postgres/batch/S.xml`, xml(`${SELECT}\n${INSERT}`));
    const text = mapperProblems(cwd, dbToDb({ parallel: true })).join("\n");
    expect(text).toContain("runStartKey");
    expect(text).toContain("/f-db-access-mapper-gen");
  });

  test("range keys with a jdbcType or spaces count", () => {
    const sel = `<select id="selectS">SELECT 1 <if test="runEndKey != null">#{ runStartKey ,jdbcType=NUMERIC} #{runEndKey,jdbcType=NUMERIC}</if></select>`;
    write(`${RES}/postgres/batch/S.xml`, xml(`${sel}\n${INSERT}`));
    expect(mapperProblems(cwd, dbToDb({ parallel: true }))).toEqual([]);
  });

  test("complete parallel DB to DB passes", () => {
    write(`${RES}/postgres/batch/S.xml`, xml(`${SELECT_RANGED}\n${INSERT}`));
    expect(mapperProblems(cwd, dbToDb({ parallel: true }))).toEqual([]);
  });

  test("a tasklet checks the mapper method", () => {
    const inputs: BatchPlanInputs = { job_name: "SJob", case: "tasklet-select-db", package_path: "x.batch", mapper_method: `${NS}.nope`, files: [] };
    expect(mapperProblems(cwd, inputs).join("\n")).toContain("/f-db-access-mapper-gen");
    expect(mapperProblems(cwd, { ...inputs, mapper_method: `${NS}.selectS` })).toEqual([]);
  });
});
