import { beforeEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import { type Description, applyDescription, markRemoved, planEntries, writeEntries } from "../docs";
import { cautionsOf, tablesOf } from "../facts";
import { findUsages, scanTarget } from "../scan";
import { MAPPER, NS, XML_ORA, XML_PG, project, write } from "./fixtures";

let root: string;
let out: string;
beforeEach(() => {
  root = project();
  out = path.join(root, ".fico/kb/sqls");
});

const xml = (body: string, ns = NS) => `<mapper namespace="${ns}">${body}</mapper>`;
const PG = "shop/shop-online/postgres/online/OrderMapper";
const read = (key: string) => fs.readFileSync(path.join(out, `${key}.md`), "utf-8");
const DESC: Description = { description: "d", domain: "od", category: "ord", category_name: "주문", result_shape: "single", purpose: "p", search_when: "w" };
function run(target = ".") {
  const scan = scanTarget(target, root);
  const plan = planEntries(scan, out);
  writeEntries(scan, plan.entries, out);
  markRemoved(plan.removed, out);
  return { scan, ...plan };
}

describe("one document per XML statement", () => {
  test("test resources are not scanned with the project", () => {
    write(root, "shop-online/src/test/resources/mapper/postgres/online/OrderMapper.xml", MAPPER("SELECT 1 FROM t_testonly"));
    expect(scanTarget(".", root).sources).toHaveLength(2);
  });

  test("XMLs that strip to the same folder get their own", () => {
    write(root, "shop-online/src/main/resources/postgres/online/OrderMapper.xml", MAPPER("SELECT 2 FROM t_other"));
    const dirs = scanTarget(".", root).sources.map((s) => s.dir);
    expect(new Set(dirs).size).toBe(3);
  });

  test("an XML folder next to a folder of the same name can be rerun", () => {
    write(root, "shop-online/src/main/resources/mapper/Foo.xml", xml('<select id="a">SELECT 1 FROM t</select>', "z.Foo"));
    write(root, "shop-online/src/main/resources/mapper/Foo/Bar.xml", xml('<select id="r">SELECT 1 FROM t</select>', "z.Bar"));
    run();
    expect(run().removed).toEqual([]);
  });
});

describe("usages", () => {
  const ids = [{ namespace: NS, id: "selectOrder" }];
  const lines = () => (findUsages(root, ids).get(`${NS}.selectOrder`) ?? []).filter((u) => u.file.endsWith("S.java")).map((u) => u.line);
  const java = (body: string) => write(root, "shop-online/src/main/java/a/b/mapper/S.java", `package a.b.mapper;\nclass S {\n${body}\n}\n`);

  test("a variable of the same name with another type is not this mapper", () => {
    java("  void one(OrderMapper m) { }\n  void two(x.BarMapper m) { m.selectOrder(2); }");
    expect(lines()).toEqual([]);
  });

  test("split lines and getMapper forms", () => {
    java("  OrderMapper mapper;\n  void a() { mapper\n      .selectOrder(1); }\n  void b() { s.getMapper(OrderMapper.class).selectOrder(3); }\n  void c() { var v = s.getMapper(OrderMapper.class);\n    v.selectOrder(4); }");
    expect(lines()).toEqual([5, 6, 8]);
  });

  test("test usages are one line per file in the document", () => {
    write(root, "shop-online/src/test/java/a/b/mapper/T.java", "package a.b.mapper;\nclass T {\n  OrderMapper m;\n  void t() {\n    m.selectOrder(1);\n    m.selectOrder(2);\n  }\n}\n");
    run();
    const doc = read(`${PG}/selectOrder`);
    expect(doc.match(/T\.java/g)!.length).toBeLessThanOrEqual(2);
    expect(doc).toContain("테스트 2곳");
  });
});

describe("tables", () => {
  const cases: Array<[string, string[]]> = [
    ["MERGE INTO t_a a USING t_b b ON (a.id = b.id)", ["t_a", "t_b"]],
    ["DELETE t_a WHERE id = 1", ["t_a"]],
    ["SELECT 1 FROM (SELECT 1 FROM t_a) x, t_b b", ["t_a", "t_b"]],
    ["SELECT 1 FROM ${schema}.t_a JOIN t_b ON 1=1", ["t_a", "t_b"]],
    ["SELECT '--' AS d FROM t_a WHERE x = 'y'", ["t_a"]],
    ["SELECT 1 FROM t_a WHERE a.x IS DISTINCT FROM a.y", ["t_a"]],
    ["WITH r(id, n) AS (SELECT 1 FROM t_a), m AS MATERIALIZED (SELECT 1 FROM r) SELECT 1 FROM m", ["t_a"]],
    ["SELECT 1 FROM ONLY t_a JOIN LATERAL (SELECT 1 FROM t_b) z ON 1=1 FOR  UPDATE OF t_a", ["t_a", "t_b"]],
    ["SELECT 1 FROM generate_series(1, 2) g, TABLE(fn(1))", []],
    ["INSERT INTO t_a (x, y) VALUES (1, 2) ON DUPLICATE KEY UPDATE x = 1", ["t_a"]],
    ["SELECT EXTRACT(YEAR FROM d), SUBSTRING(s FROM 2) FROM (t_a JOIN t_b ON 1=1)", ["t_a", "t_b"]],
  ];
  for (const [sql, tables] of cases) test(sql, () => expect(tablesOf(sql).sort()).toEqual(tables));

  test("trim prefix WHERE is a WHERE", () => {
    expect(cautionsOf("update", 'UPDATE t SET a=1 <trim prefix="WHERE">id=1</trim>')).toEqual([]);
  });
});

describe("includes", () => {
  test("a WHERE or SELECT * inside a fragment counts, another file's fragment is found, a missing one is reported", () => {
    write(root, XML_PG, xml('<sql id="c">WHERE a = 1</sql><update id="u">UPDATE t SET a=1 <include refid="c"/></update><select id="s">SELECT <include refid="common.Frag.cols"/> FROM t</select><select id="m">SELECT a FROM t <include refid="nowhere"/></select>'));
    write(root, XML_ORA, xml('<sql id="cols">*, ${col}</sql>', "common.Frag"));
    run();
    expect(read(`${PG}/u`)).toContain('reference: "recommended"');
    expect(read(`${PG}/s`)).toContain("### include: common.Frag.cols");
    expect(read(`${PG}/s`)).toContain('reference: "caution"');
    expect(read(`${PG}/m`)).toContain("nowhere");
    expect(read(`${PG}/m`)).toContain('reference: "caution"');
  });
});

describe("reruns", () => {
  test("a removed statement and a deleted XML are marked and no longer recommended", () => {
    run();
    write(root, XML_PG, MAPPER().replace(/<delete[\s\S]*<\/delete>/, ""));
    fs.rmSync(path.join(root, XML_ORA));
    expect(run().removed).toHaveLength(3);
    for (const key of [`${PG}/deleteAll`, `${PG.replace("postgres", "oracle")}/selectOrder`]) {
      expect(read(key)).toContain("status: removed");
      expect(read(key)).toContain('reference: "caution"');
    }
    expect(run().removed).toEqual([]);
  });

  test("a memo under a heading with trailing space survives", () => {
    run();
    const file = path.join(out, `${PG}/selectOrder.md`);
    fs.writeFileSync(file, read(`${PG}/selectOrder`).replace("## 메모\n", "## 메모 \n\nKEEP ME\n"));
    write(root, XML_PG, MAPPER("SELECT 9 FROM od_tbt_ord"));
    run();
    expect(read(`${PG}/selectOrder`)).toContain("KEEP ME");
  });

  test("similar links survive a rerun of one XML", () => {
    const { scan, entries } = run();
    const mine = entries.find((e) => e.key === `${PG}/selectOrder`)!;
    const other = `${PG.replace("postgres", "oracle")}/selectOrder`;
    applyDescription(mine, { ...DESC, similar: [other] }, scan, entries, out);
    run(XML_PG);
    expect(read(`${PG}/selectOrder`)).toContain(`[[${other}|selectOrder]]`);
  });
});
