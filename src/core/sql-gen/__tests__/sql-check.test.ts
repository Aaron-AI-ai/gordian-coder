import { describe, expect, test } from "bun:test";
import { checkSql } from "../sql-check";
import { TEMPLATE_NAMES, fillTemplate } from "./fixtures";

const TABLES = ["emp"];
const check = (sql: string, tables = TABLES) => checkSql(sql, tables).join("\n");

describe("templates", () => {
  test.each(TEMPLATE_NAMES)("filled %s has no problems", (name) => {
    expect(checkSql(fillTemplate(name), TABLES)).toEqual([]);
  });

  test("the unfilled templates are caught by the placeholder check", () => {
    for (const name of TEMPLATE_NAMES) expect(check(fillTemplate(name).replaceAll("emp", "table_name"))).toContain("table_name");
  });

  test("several statements separated by ; are all checked", () => {
    const sql = `${fillTemplate("select-where.sql")};\n${fillTemplate("delete-where.sql")};`;
    expect(checkSql(sql, TABLES)).toEqual([]);
    expect(check(`${sql}\nUPDATE emp SET a = #{a}`)).toContain("WHERE");
  });
});

describe("DDL", () => {
  test.each(["DROP TABLE emp", "truncate table emp", "ALTER TABLE emp ADD x int", "CREATE TABLE emp (a int)"])("%s", (sql) => {
    expect(check(sql)).toContain("DDL");
  });
  test("a column named like DDL inside a DML is fine", () => {
    expect(check("UPDATE emp SET created = #{c} WHERE id = #{id}")).toBe("");
  });
});

describe("${}", () => {
  test("literal substitution is refused, #{} is fine", () => {
    expect(check("SELECT a FROM emp WHERE 1=1 AND b = ${b}")).toContain("${");
    expect(check("SELECT a FROM emp WHERE 1=1 AND b = #{b}")).toBe("");
  });
});

describe("SELECT", () => {
  test("SELECT * and alias.* are refused, COUNT(*) is fine", () => {
    expect(check("SELECT * FROM emp WHERE 1=1")).toContain("SELECT *");
    expect(check("SELECT e.* FROM emp e WHERE 1=1")).toContain("SELECT *");
    expect(check("SELECT DISTINCT * FROM emp WHERE 1=1")).toContain("SELECT *");
    expect(check("SELECT COUNT(*) FROM emp WHERE 1=1")).toBe("");
  });
  test("a SELECT without WHERE 1=1 is refused", () => {
    expect(check("SELECT a FROM emp")).toContain("1=1");
    expect(check("SELECT a FROM emp WHERE a = #{a}")).toContain("1=1");
    expect(check("SELECT a FROM emp WHERE 1 = 1 AND a = #{a}")).toBe("");
  });
  test("comments and CDATA are ignored", () => {
    expect(check("-- SELECT * FROM x\n/* DROP TABLE y */ SELECT a FROM emp WHERE 1=1")).toBe("");
    expect(check("<![CDATA[ SELECT a FROM emp WHERE 1=1 ]]>")).toBe("");
  });
  test("EXTRACT ... FROM and FOR UPDATE are not table references", () => {
    expect(check("SELECT EXTRACT(YEAR FROM hired) FROM emp WHERE 1=1 FOR UPDATE NOWAIT")).toBe("");
  });
});

describe("UPDATE / DELETE", () => {
  test("without WHERE is refused", () => {
    expect(check("UPDATE emp SET a = #{a}")).toContain("WHERE");
    expect(check("DELETE FROM emp")).toContain("WHERE");
  });
  test("with 1=1 is refused", () => {
    expect(check("UPDATE emp SET a = #{a} WHERE 1=1")).toContain("1=1");
    expect(check("DELETE FROM emp WHERE 1 = 1 AND id = #{id}")).toContain("1=1");
  });
});

describe("tables", () => {
  test("a table outside the plan is refused in FROM, JOIN, INTO and UPDATE", () => {
    expect(check("SELECT a FROM dept WHERE 1=1")).toContain("dept");
    expect(check("SELECT a FROM emp e JOIN dept d ON d.id = e.dept_id WHERE 1=1")).toContain("dept");
    expect(check("INSERT INTO dept(a) VALUES (#{a})")).toContain("dept");
    expect(check("UPDATE dept SET a = #{a} WHERE id = #{id}")).toContain("dept");
  });
  test("schema prefix, quotes and case are ignored", () => {
    expect(check('SELECT a FROM HR."EMP" e WHERE 1=1')).toBe("");
    expect(check("SELECT a FROM emp WHERE 1=1", ["HR.Emp"])).toBe("");
  });
  test("a CTE name is not a table", () => {
    expect(check("WITH t AS (SELECT a FROM emp WHERE 1=1) SELECT a FROM t WHERE 1=1")).toBe("");
  });
});

describe("placeholders", () => {
  test.each(["table_name", "column1", "value1", "param1"])("%s left over is refused", (word) => {
    expect(check(`UPDATE emp SET ${word} = #{x} WHERE id = #{id}`)).toContain(word);
  });
  test("a longer identifier containing one is fine", () => {
    expect(check("UPDATE emp SET my_column10 = #{x} WHERE id = #{id}")).toBe("");
  });
});
