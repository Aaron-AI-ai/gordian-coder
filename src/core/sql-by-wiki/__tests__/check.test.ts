import { describe, expect, test } from "bun:test";
import { checkStatements, statementKey, statementsOf, styleProblems } from "../check";
import { QUERY_TYPES } from "../workflow";

const check = (sql: string, tables = ["a", "b"]) => checkStatements(sql, tables, QUERY_TYPES);

describe("checkStatements", () => {
  test.each([
    ["join, subquery and aggregate", "SELECT x.k, SUM(y.v) FROM a x JOIN (SELECT k, v FROM b WHERE v > 0) y ON x.k = y.k WHERE 1=1 AND x.k = #{k} GROUP BY x.k"],
    ["CTE", "WITH RECURSIVE t AS (SELECT k FROM a WHERE k = #{k} UNION ALL SELECT b.k FROM b JOIN t ON b.p = t.k) SELECT k FROM t WHERE 1=1"],
    ["set operation", "SELECT k FROM a WHERE 1=1 UNION ALL SELECT k FROM b WHERE 1 = 1"],
    ["parenthesised set operation", "(SELECT k FROM a WHERE 1=1) UNION (SELECT k FROM b WHERE 1=1)"],
    ["insert select without 1=1", "INSERT INTO a (k) SELECT k FROM b WHERE k = #{k}"],
    ["upsert", "INSERT INTO a (k, v) VALUES (#{k}, #{v}) ON CONFLICT (k) DO UPDATE SET v = EXCLUDED.v"],
    ["update with a subquery that has 1=1", "UPDATE a SET v = 1 WHERE k IN (SELECT k FROM b WHERE 1=1)"],
    ["merge", "MERGE INTO a t USING (SELECT #{k} k FROM dual) s ON (t.k = s.k) WHEN MATCHED THEN UPDATE SET t.v = 1 WHEN NOT MATCHED THEN INSERT (k) VALUES (s.k)"],
    ["a LIKE parameter and another continue key", "SELECT k FROM a WHERE 1=1 AND h LIKE #{initH} AND (m, h) >= (#{m}, #{h})"],
    ["a LIKE parameter also tested for a value", "SELECT k FROM a WHERE 1=1 AND (#{h} = '' OR #{h} <> '%' OR h LIKE #{h}) AND v > 0"],
    ["a LIKE inside a compared subquery", "SELECT k FROM a WHERE 1=1 AND v > (SELECT MAX(v) FROM b WHERE h LIKE #{h})"],
    ["semicolon and dashes in text", "SELECT k FROM a WHERE 1=1 AND v = 'x;--y' /* ; */ -- ;\n"],
  ])("accepts %s", (_name, sql) => expect(check(sql)).toEqual([]));

  test.each([
    ["1=1 only in a subquery", "SELECT k FROM a WHERE k IN (SELECT k FROM b WHERE 1=1)", "outer SELECT"],
    ["1=1 only in a comment", "SELECT k FROM a WHERE k = 1 /* WHERE 1=1 */", "outer SELECT"],
    ["one branch without 1=1", "SELECT k FROM a WHERE 1=1 UNION SELECT k FROM b", "outer SELECT"],
    ["update without its own WHERE", "UPDATE a SET v = (SELECT v FROM b WHERE k = 1)", "WHERE"],
    ["delete with 1=1", "DELETE FROM a WHERE 1=1", "1=1"],
    ["merge on 1=1", "MERGE INTO a t USING b s ON (1=1) WHEN MATCHED THEN UPDATE SET v = 1", "ON condition"],
    ["a write hidden in a CTE", "WITH d AS (DELETE FROM a RETURNING k) SELECT k FROM d WHERE 1=1", "own statement"],
    ["DDL", "DROP TABLE a", "Only"],
    ["select star", "SELECT * FROM a WHERE 1=1", "SELECT *"],
    ["unplanned table in a comma list", "SELECT x.k FROM a x, c y WHERE 1=1", "Table c"],
    ["string substitution", "SELECT k FROM a WHERE 1=1 ORDER BY ${c}", "${}"],
    ["mapper tags", '<select id="x">SELECT k FROM a WHERE 1=1</select>', "XML"],
    ["a LIKE parameter reused in a continue key", "SELECT k FROM a WHERE 1=1 AND h LIKE /*!type char(20)*/ #{h} AND (m, h, k) >= (#{m}, /*!종합*/ #{h}, #{k})", "#{h}"],
    ["the same with the wildcard added and OR branches", "SELECT k FROM a WHERE 1=1 AND h LIKE RTRIM(#{h}) || '%' AND ((h = RTRIM(#{h}) AND k > #{k}) OR h > RTRIM(#{h}))", "#{h}"],
    ["the same with the key on the left", "SELECT k FROM a WHERE 1=1 AND h LIKE #{h} AND (#{m}, #{h}) < (m, h)", "#{h}"],
    ["nothing", " -- only a comment", "no SQL"],
  ])("refuses %s", (_name, sql, message) => expect(check(sql).join("\n")).toContain(message));

  test("an upsert, not a plain insert, fulfils a planned merge", () => {
    const upsert = "INSERT INTO a (k, v) VALUES (#{k}, #{v}) ON CONFLICT (k) DO UPDATE SET v = EXCLUDED.v";
    expect(checkStatements(upsert, ["a"], ["merge"])).toEqual([]);
    expect(checkStatements("INSERT INTO a (k) VALUES (#{k})", ["a"], ["merge"]).join()).toContain("not in the plan");
  });

  test("a kind that was not planned is refused", () => {
    expect(checkStatements("DELETE FROM a WHERE k = 1", ["a"], ["select"]).join()).toContain("not in the plan");
  });
});

test("a statement keeps its key when spaced or commented differently, not when a literal differs", () => {
  const [a, b] = statementsOf("SELECT k /* x;y */ FROM a\n WHERE v='1' ;\nDELETE FROM a WHERE k = 1;");
  expect(b).toStartWith("DELETE");
  expect(statementKey(a!)).toBe(statementKey("SELECT k FROM a WHERE v = '1';"));
  expect(statementKey(a!)).not.toBe(statementKey("SELECT k FROM a WHERE v = '2'"));
});

describe("styleProblems", () => {
  const HOUSE = "SELECT K FROM A WHERE K = RTRIM(/*!type char(20)*/ /*!계좌번호*/ #{k})";
  test("parameter comments and upper case follow the reference", () => {
    expect(styleProblems("SELECT K FROM A WHERE 1=1 AND K = /*!type char(20)*/ /*!계좌번호*/ #{k}", [HOUSE])).toEqual([]);
    expect(styleProblems("select k from a where 1=1 and k = #{k}", [HOUSE])).toHaveLength(3);
  });
  test("the comma goes where every reference puts it", () => {
    const trailing = "SELECT A, /* a */\n  B\nFROM T";
    const leading = "SELECT A\n  , B\nFROM T";
    expect(styleProblems(leading, [trailing])).toEqual(["Style: the referenced SQL puts the comma at the end of the line."]);
    expect(styleProblems(trailing, [trailing])).toEqual([]);
    expect(styleProblems(leading, [trailing, leading])).toEqual([]);
  });

  test("asks nothing the references do not do", () => {
    expect(styleProblems("SELECT K FROM A WHERE K = #{k}", ["SELECT K FROM A WHERE K = #{k}"])).toEqual([]);
    expect(styleProblems("select k from a where k = #{k}", [])).toEqual([]);
    expect(styleProblems("SELECT K FROM A", [HOUSE])).toEqual([]);
  });
});
