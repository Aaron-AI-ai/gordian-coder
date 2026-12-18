import { beforeEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { type Description, applyDescription, existingCategories, markRemoved, planEntries, writeEntries } from "../docs";
import { scanTarget } from "../scan";
import { MAPPER, NS, XML_PG, project, write } from "./fixtures";

let root: string;
let out: string;
beforeEach(() => {
  root = project();
  out = path.join(root, ".fico/kb/sqls");
});

const PG = "shop/shop-online/postgres/online/OrderMapper/selectOrder";
const read = (key: string, dir = out) => fs.readFileSync(path.join(dir, `${key}.md`), "utf-8");
const DESC: Description = {
  description: "주문번호로 주문을 조회한다.",
  domain: "od",
  category: "ord",
  category_name: "주문",
  result_shape: "single",
  purpose: "주문 단건 조회 --> 화면 상세",
  search_when: "주문번호로 주문 한 건이 필요할 때",
  params: [{ name: "ordNo", meaning: "주문번호" }],
  patterns: [{ name: "PK 단건/../x", description: "PK로 한 건" }],
  similar: ["shop/shop-online/oracle/online/OrderMapper/selectOrder", "nope"],
  tables: [{ name: "od_tbt_ord", description: "주문" }],
};

function run(dir = out) {
  const scan = scanTarget(".", root);
  const plan = planEntries(scan, dir);
  writeEntries(scan, plan.entries, dir);
  markRemoved(plan.removed, dir);
  return { scan, ...plan };
}
const describeAll = (dir = out) => {
  const { scan, entries } = run(dir);
  for (const e of entries) applyDescription(e, DESC, scan, entries, dir);
};
const statuses = () => [...new Set(run().entries.map((e) => e.status))];

describe("documents", () => {
  test("skeleton has the SQL, tables and usage links, for both dbms copies", () => {
    expect(run().entries.map((e) => e.status)).toEqual(["new", "new", "new", "new"]);
    for (const key of [PG, PG.replace("postgres", "oracle")]) {
      const doc = read(key);
      expect(doc).toContain("SELECT ord_no FROM od_tbt_ord WHERE 1=1 AND ord_no = #{ordNo}");
      expect(doc).toContain('described: false');
      expect(doc).toContain("[[od_tbt_ord]]");
      expect(doc).toContain("OrderService.java#L11");
      expect(doc).toContain("`find`");
    }
    expect(read(PG.replace("selectOrder", "deleteAll"))).toContain("사용처 없음");
    expect(read(PG.replace("selectOrder", "deleteAll"))).toContain('reference: "caution"');
    for (const f of ["sqls-home.md", "sqls.base", "_tables/od_tbt_ord.md", "shop/shop-online/postgres/online/OrderMapper/OrderMapper.index.md"]) {
      expect(fs.existsSync(path.join(out, f))).toBe(true);
    }
  });

  test("a description is kept on rerun and filled into table and pattern docs", () => {
    describeAll();
    expect(statuses()).toEqual(["same"]);
    const doc = read(PG);
    expect(doc).toContain("주문 단건 조회 --> 화면 상세");
    expect(doc).toContain('description: "주문번호로 주문을 조회한다."');
    expect(doc).toContain("[[shop/shop-online/oracle/online/OrderMapper/selectOrder|selectOrder]]");
    expect(doc.split("<!-- gdc:desc")[0]).not.toContain("nope");
    expect(doc).toContain("[[ptn-pk-단건-x]]");
    expect(read("_patterns/ptn-pk-단건-x")).toContain("PK로 한 건");
    expect(read("_tables/od_tbt_ord")).toContain('description: "주문"');
    expect(existingCategories(out)).toEqual([{ domain: "od", category: "ord", category_name: "주문" }]);
  });

  test("changed SQL needs a new description; memo and review survive", () => {
    describeAll();
    const file = path.join(out, `${PG}.md`);
    fs.writeFileSync(file, read(PG).replace("## 메모\n", "## 메모\n\n확인 필요\n").replace("type: SQL\n", "type: SQL\nreview: caution\n"));
    write(root, XML_PG, MAPPER("SELECT ord_no, acnt_no FROM od_tbt_ord WHERE 1=1 AND ord_no = #{ordNo}"));
    const changed = run().entries.filter((e) => e.status === "changed").map((e) => e.key);
    expect(changed).toEqual([PG]);
    const doc = read(PG);
    expect(doc).toContain("acnt_no");
    expect(doc).toContain("확인 필요");
    expect(doc).toContain("review: caution");
    expect(doc).toContain('reference: "caution"');
    expect(doc).toContain("described: false");
  });

  test("an unchanged run rewrites nothing", () => {
    describeAll();
    const before = fs.statSync(path.join(out, `${PG}.md`)).mtimeMs;
    Bun.sleepSync(20);
    run();
    expect(fs.statSync(path.join(out, `${PG}.md`)).mtimeMs).toBe(before);
  });

  test("a statement a hand-written doc already covers gets no second doc", () => {
    write(out, "ac/SelectOrder.md", `---\ntype: SQL\nmapper: ${NS}\nstatement_id: selectOrder\n---\nhand\n`);
    const { entries } = run();
    expect(entries.filter((e) => e.status === "documented")).toHaveLength(2);
    expect(fs.existsSync(path.join(out, `${PG}.md`))).toBe(false);
  });

  test("a statement gone from the XML is marked, not deleted", () => {
    run();
    write(root, XML_PG, MAPPER().replace(/<delete[\s\S]*<\/delete>/, ""));
    const gone = PG.replace("selectOrder", "deleteAll");
    expect(run().removed).toEqual([gone]);
    expect(read(gone)).toContain("status: removed");
  });

  test("outside the project, usages are project paths without links", () => {
    const outside = fs.mkdtempSync(path.join(os.tmpdir(), "sqlwiki-out-"));
    run(outside);
    const doc = read(PG, outside);
    expect(doc).toContain("shop-online/src/main/java/a/b/service/OrderService.java:11");
    expect(doc).not.toContain(root);
    expect(doc).not.toContain("](");
  });
});

describe("names from the source never leave the output folder", () => {
  test("project name and repeated statement ids with path characters", () => {
    write(root, "settings.gradle", "rootProject.name = '../../escape'\n");
    write(root, XML_PG, `<mapper namespace="${NS}"><select id="../../../x">SELECT a FROM t</select><select id="../../../x">SELECT b FROM t</select></mapper>`);
    const { entries } = run();
    for (const e of entries) {
      expect(path.resolve(out, `${e.key}.md`).startsWith(out + path.sep)).toBe(true);
      expect(e.key.split("/")).not.toContain("..");
    }
  });
});
