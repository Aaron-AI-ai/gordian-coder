import { describe, expect, test } from "bun:test";
import { cautionsOf, tablesOf } from "../facts";
import { parseMapperXml } from "../mapper-xml";

const XML = `<?xml version="1.0"?>
<!DOCTYPE mapper PUBLIC "-//mybatis.org//DTD Mapper 3.0//EN" "x.dtd">
<mapper namespace="a.b.OrderMapper">
  <!-- <select id="ghost">SELECT 1</select> -->
  <sql id="cols">ord_no, acnt_no</sql>
  <select id="selectA" parameterType="a.P" resultType="a.R">
    <![CDATA[
      SELECT ord_no /* <delete id="ghost2"> */ FROM od_tbt_ord
    ]]>
  </select>
  <select id="selectB" resultMap="m">
    SELECT <include refid="cols"/> FROM od_tbt_ord
    <if test="a != null and a > 0">AND a = #{a}</if>
  </select>
  <update id="upd">UPDATE od_tbt_ord SET a = 1</update>
</mapper>`;

describe("parseMapperXml", () => {
  const mapper = parseMapperXml(XML)!;

  test("takes real statements only", () => {
    expect(mapper.namespace).toBe("a.b.OrderMapper");
    expect(mapper.statements.map((s) => [s.kind, s.id])).toEqual([["select", "selectA"], ["select", "selectB"], ["update", "upd"]]);
    expect(mapper.statements[0]).toMatchObject({ parameterType: "a.P", resultType: "a.R" });
  });

  test("unwraps a lone CDATA and keeps the text verbatim", () => {
    expect(mapper.statements[0]!.sql).toBe('SELECT ord_no /* <delete id="ghost2"> */ FROM od_tbt_ord');
  });

  test("keeps dynamic tags and attaches included fragments", () => {
    const b = mapper.statements[1]!;
    expect(b.sql).toContain('<if test="a != null and a > 0">AND a = #{a}</if>');
    expect(b.sql).toStartWith('SELECT <include refid="cols"/>');
    expect(b.fragments).toEqual([{ id: "cols", sql: "ord_no, acnt_no" }]);
  });

  test("null without a namespace, throws on an unclosed statement", () => {
    expect(parseMapperXml("<configuration/>")).toBeNull();
    expect(() => parseMapperXml('<mapper namespace="a"><select id="x">SELECT 1</mapper>')).toThrow();
  });
});

describe("facts", () => {
  test("tables from joins, comma lists, writes and subqueries, without CTEs and dual", () => {
    const sql = `WITH t AS (SELECT 1 FROM HR.EMP) SELECT * FROM t, dual, "Dept" d
      LEFT JOIN brn b ON 1=1 WHERE x IN (SELECT y FROM sub_tb) -- FROM commented
      /* JOIN hidden */`;
    expect(tablesOf(sql).sort()).toEqual(["brn", "dept", "emp", "sub_tb"]);
    expect(tablesOf("INSERT INTO a_tb (x) VALUES (1)")).toEqual(["a_tb"]);
    expect(tablesOf("SELECT EXTRACT(YEAR FROM reg_dt) FROM c_tb FOR UPDATE")).toEqual(["c_tb"]);
    expect(tablesOf("<![CDATA[DELETE FROM d_tb]]>")).toEqual(["d_tb"]);
  });

  test("cautions", () => {
    expect(cautionsOf("select", "SELECT a FROM t WHERE a = #{a}")).toEqual([]);
    expect(cautionsOf("select", "SELECT * FROM t WHERE a = ${a}")).toHaveLength(2);
    expect(cautionsOf("update", "UPDATE t SET a = 1")).toHaveLength(1);
  });
});
