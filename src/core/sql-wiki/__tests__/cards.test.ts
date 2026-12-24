import { beforeEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import { UNDECIDED, classify, writeCards } from "../cards";
import { describeDoc, planEntries, writeEntries } from "../docs";
import { scanTarget } from "../scan";
import { project, write } from "./fixtures";

let root: string;
let out: string;
beforeEach(() => {
  root = project();
  out = path.join(root, ".fico/kb/sqls");
});

const read = (file: string) => fs.readFileSync(path.join(out, file), "utf-8");
function collect(xml: Record<string, string>) {
  for (const [file, body] of Object.entries(xml)) write(root, `shop-online/src/main/resources/mapper/${file}.xml`, `<mapper namespace="z.${file.replace(/\W/g, "")}">${body}</mapper>`);
  const scan = scanTarget(".", root, out);
  const plan = planEntries(scan, out);
  writeEntries(scan, plan.entries, out);
  return writeCards(out);
}
const PAGE = (id: string, table: string) => `<select id="${id}">SELECT a FROM ${table} ORDER BY a LIMIT #{size} OFFSET #{offset}</select>`;

describe("classify", () => {
  const cls = (sql: string, type = "select") => classify(sql, type);
  test("by verb, then the first matching type", () => {
    expect(cls("SELECT a FROM t LIMIT 10")).toBe("select/offset-page");
    expect(cls("SELECT a FROM t JOIN u ON t.k = u.k")).toBe("select/join");
    expect(cls("SELECT a FROM t")).toBe("select/single-table");
    expect(cls("-- note\nSELECT COUNT(*) FROM t")).toBe("select/count");
    expect(cls("UPDATE t SET b = b + 1 WHERE a = #{a}", "update")).toBe("update/atomic-increment");
    expect(cls("UPDATE t SET b = 1 WHERE a IN (SELECT a FROM u)", "update")).not.toBe("update/from-join");
    expect(cls("UPDATE t SET b = (SELECT MAX(x) FROM u) WHERE a = 1", "update")).toBe("update/from-join");
    expect(cls("TRUNCATE TABLE t", "delete")).toBe("delete/truncate");
    expect(cls("{CALL p(#{a})}", "select")).toBe("call/procedure");
    expect(cls("WITH x AS (SELECT 1) SELECT * FROM x")).toBe("select/cte");
  });
});

describe("cards", () => {
  test("a type with two or more statements gets a card with a section per database", () => {
    const result = collect({ "postgres/A": PAGE("pa", "t1"), "oracle/B": PAGE("pb", "t2") + '<select id="solo">SELECT a FROM t3</select>' });
    expect(result.cards).toBe(2); // the fixture's own selectOrder and the solo one share "single-table"
    const card = read("cards/select/offset-page/offset-page.md");
    expect(card).toContain("type: SQL Card");
    expect(card).toContain("## PostgreSQL");
    expect(card).toContain("## Oracle");
    expect(card).toContain("```sql");
    expect(fs.existsSync(path.join(out, "cards/delete"))).toBe(false); // one delete only
    expect(read("index.md")).toContain("### 표준을 정해 주세요");
    expect(read("index.md")).toContain("cards/select/offset-page/offset-page.md");
    for (const f of ["cards/select/offset-page/offset-page.md", "cards/index.md", "index.md"]) {
      for (const m of read(f).matchAll(/\]\(([^)#]+)(#[^)]*)?\)/g)) expect(fs.existsSync(path.resolve(out, path.dirname(f), decodeURI(m[1]!)))).toBe(true);
    }
    expect(card).not.toContain("[[");
  });

  test("the standard a person wrote survives, and the card leaves the undecided list", () => {
    collect({ "postgres/A": PAGE("pa", "t1"), "oracle/B": PAGE("pb", "t2") });
    const file = path.join(out, "cards/select/offset-page/offset-page.md");
    fs.writeFileSync(file, fs.readFileSync(file, "utf-8").replace(UNDECIDED, "PostgreSQL은 pa 방식").replace(/\n## 메모\n/, "\n## 메모\n\n내 메모\n"));
    collect({ "postgres/C": PAGE("pc", "t3") });
    const card = read("cards/select/offset-page/offset-page.md");
    expect(card).toContain("PostgreSQL은 pa 방식");
    expect(card).toContain("내 메모");
    expect(card).toContain("사례 3건");
    expect(read("index.md")).not.toContain("### 표준을 정해 주세요");
  });

  test("an unchanged run rewrites nothing; a caution SQL is not counted", () => {
    collect({ "postgres/A": PAGE("pa", "t1"), "oracle/B": PAGE("pb", "t2") });
    const file = path.join(out, "cards/select/offset-page/offset-page.md");
    const before = fs.statSync(file).mtimeMs;
    Bun.sleepSync(20);
    collect({});
    expect(fs.statSync(file).mtimeMs).toBe(before);
    const doc = path.join(out, "shop/shop-online/postgres/A/pa.md");
    fs.writeFileSync(doc, fs.readFileSync(doc, "utf-8").replace('reference: "recommended"', 'reference: "caution"'));
    writeCards(out);
    expect(fs.existsSync(path.join(out, "cards/select/offset-page"))).toBe(false);
    expect(fs.existsSync(path.join(out, "cards/index.md"))).toBe(false);
  });

  test("an SQL doc links to its card, keeps the link on a rerun, and loses it with the card", () => {
    collect({ "postgres/A": PAGE("pa", "t1"), "oracle/B": PAGE("pb", "t2") });
    const doc = "shop/shop-online/postgres/A/pa";
    expect(read(`${doc}.md`)).toContain("## 카드");
    expect(read(`${doc}.md`)).toContain("(../../../../cards/select/offset-page/offset-page.md)");
    expect(read(`${doc}.md`).indexOf("## 카드")).toBeLessThan(read(`${doc}.md`).indexOf("## 메모"));
    const before = fs.statSync(path.join(out, `${doc}.md`)).mtimeMs;
    Bun.sleepSync(20);
    collect({});
    expect(fs.statSync(path.join(out, `${doc}.md`)).mtimeMs).toBe(before);
    describeDoc(out, doc, "페이지 조회");
    collect({});
    expect(read(`${doc}.md`)).toContain("## 카드");
    fs.writeFileSync(path.join(out, `${doc}.md`), read(`${doc}.md`).replace("type: SQL\n", "type: SQL\nreview: caution\n"));
    collect({});
    expect(read(`${doc}.md`)).not.toContain("## 카드");
  });

  test("a described statement shows its description in the card", () => {
    collect({ "postgres/A": PAGE("pa", "t1"), "oracle/B": PAGE("pb", "t2") });
    describeDoc(out, "shop/shop-online/postgres/A/pa", "목록을 페이지로 나눠 조회한다");
    writeCards(out);
    expect(read("cards/select/offset-page/offset-page.md")).toContain("목록을 페이지로 나눠 조회한다");
  });
});
