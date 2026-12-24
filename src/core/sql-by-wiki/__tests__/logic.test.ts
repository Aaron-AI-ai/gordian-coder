import { describe, expect, test } from "bun:test";
import type { TableSchema } from "../../sql-gen/engine";
import { logicProblems, partialKeyNotices } from "../logic";

const ACNT: TableSchema = {
  table_name: "bm_tbm_acnt",
  primary_key: ["acnt_no", "brn_no"],
  columns: [
    { name: "acnt_no", type: "CHAR(20)", nullable: false },
    { name: "brn_no", type: "CHAR(3)", nullable: false },
    { name: "rmnno", type: "CHAR(24)", nullable: true },
  ],
};
const pg = (sql: string, schemas: TableSchema[] = [ACNT]) => logicProblems(sql, "postgresql", schemas);

describe("continue key", () => {
  const joined = "SELECT A FROM T WHERE 1=1 AND A || B >= #{a} || #{b} ORDER BY A, B";
  test("columns joined with || are refused on PostgreSQL only", () => {
    expect(pg(joined).join()).toContain("`||`");
    expect(logicProblems(joined, "oracle", [])).toEqual([]);
  });
  test("a row key must follow ORDER BY in order and direction", () => {
    expect(pg("SELECT A FROM T WHERE 1=1 AND (A, B) >= (#{a}, #{b}) ORDER BY A, B")).toEqual([]);
    expect(pg("SELECT A FROM T WHERE 1=1 AND (A, B) >= (#{a}, #{b}) ORDER BY B, A").join()).toContain("same order");
    expect(pg("SELECT A FROM T WHERE 1=1 AND (A, B) >= (#{a}, #{b}) ORDER BY A DESC, B DESC").join()).toContain("ASC");
    expect(pg("SELECT A FROM T WHERE 1=1 AND (A, B) <= (#{a}, #{b}) ORDER BY A DESC, B DESC")).toEqual([]);
    expect(pg("SELECT A FROM T WHERE 1=1 AND (A, B) > (#{a}, #{b})").join()).toContain("needs an ORDER BY");
  });
  test("a column fixed by = may stay out of the key", () => {
    expect(pg("SELECT A FROM T WHERE 1=1 AND C = #{c} AND (A, B) > (#{a}, #{b}) ORDER BY C, A, B")).toEqual([]);
  });
});

describe("LEFT JOIN", () => {
  test("a condition on the joined table in WHERE is refused, in ON it is fine", () => {
    expect(pg("SELECT A.X FROM T A LEFT JOIN U B ON A.K = B.K WHERE 1=1 AND B.NM = #{nm}").join()).toContain("LEFT JOIN");
    expect(pg("SELECT A.X FROM T A LEFT JOIN U B ON A.K = B.K AND B.NM = #{nm} WHERE 1=1 AND A.X = #{x}")).toEqual([]);
    expect(pg("SELECT A.X FROM T A LEFT JOIN U B ON A.K = B.K WHERE 1=1 AND B.NM IS NULL")).toEqual([]);
  });
});

describe("NULL", () => {
  test("= NULL is refused, SET x = NULL is not", () => {
    expect(pg("SELECT A FROM T WHERE 1=1 AND A = NULL").join()).toContain("IS NULL");
    expect(pg("UPDATE T SET A = NULL WHERE 1=1 AND K = #{k}")).toEqual([]);
  });
  test("NOT IN over a nullable column is refused unless NULL is filtered", () => {
    expect(pg("SELECT acnt_no FROM T WHERE 1=1 AND acnt_no NOT IN (SELECT rmnno FROM bm_tbm_acnt)").join()).toContain("NOT EXISTS");
    expect(pg("SELECT acnt_no FROM T WHERE 1=1 AND acnt_no NOT IN (SELECT rmnno FROM bm_tbm_acnt WHERE rmnno IS NOT NULL)")).toEqual([]);
    expect(pg("SELECT acnt_no FROM T WHERE 1=1 AND acnt_no NOT IN (SELECT brn_no FROM bm_tbm_acnt)")).toEqual([]);
  });
  test("NOT IN looks at the column of the table in the subquery, not a column of that name elsewhere", () => {
    const cnfdoc: TableSchema = { table_name: "ac_tbm_fntd_cnfdoc", primary_key: ["rmnno"], columns: [{ name: "rmnno", type: "CHAR(24)", nullable: false }] };
    expect(pg("SELECT acnt_no FROM T WHERE 1=1 AND rmnno NOT IN (SELECT RMNNO FROM fico.AC_TBM_FNTD_CNFDOC WHERE usage_tp = '1')", [ACNT, cnfdoc])).toEqual([]);
    expect(pg("SELECT acnt_no FROM T WHERE 1=1 AND rmnno NOT IN (SELECT rmnno FROM unknown_tbl)", [ACNT])).toEqual([]);
  });
});

describe("partial primary key", () => {
  test("UPDATE or DELETE without every key column is told", () => {
    expect(partialKeyNotices("UPDATE bm_tbm_acnt SET rmnno = #{r} WHERE 1=0 OR acnt_no = #{a}", [ACNT]).join()).toContain("brn_no");
    expect(partialKeyNotices("DELETE FROM bm_tbm_acnt WHERE acnt_no = #{a} AND brn_no = #{b}", [ACNT])).toEqual([]);
    expect(partialKeyNotices("SELECT acnt_no FROM bm_tbm_acnt WHERE acnt_no = #{a}", [ACNT])).toEqual([]);
  });
});
