import { beforeEach, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { describeDoc, docBody, docState, enrichDoc, markRemoved, planEntries, sqlDocs, writeEntries } from "../docs";
import { scanTarget } from "../scan";
import { MAPPER, NS, XML_ORA, XML_PG, project, write } from "./fixtures";

let root: string;
let out: string;
beforeEach(() => {
  root = project();
  out = path.join(root, ".fico/kb/sqls");
});

const PG = "shop/shop-online/postgres/online/OrderMapper";
const read = (key: string, dir = out) => fs.readFileSync(path.join(dir, `${key}.md`), "utf-8");
function run(dir = out) {
  const scan = scanTarget(".", root, dir);
  const plan = planEntries(scan, dir);
  writeEntries(scan, plan.entries, dir);
  markRemoved(plan.removed, dir);
  return { scan, ...plan };
}
const ENRICH = { domain: "od", category: "ord", category_name: "주문", result_shape: "single" as const, purpose: "p\n--> q", search_when: 'say "w"', params: [{ name: "ordNo", meaning: "주문번호" }] };
const files = (dir: string): string[] => (fs.readdirSync(dir, { recursive: true }) as string[]).filter((f) => fs.statSync(path.join(dir, f)).isFile());

describe("links and format", () => {
  test("every markdown link inside the wiki points to a file, and no wikilink is written", () => {
    run();
    describeDoc(out, `${PG}/selectOrder`, "주문 조회");
    enrichDoc(out, `${PG}/selectOrder`, { ...ENRICH, similar: [`${PG.replace("postgres", "oracle")}/selectOrder`] });
    run();
    let links = 0;
    for (const f of files(out).filter((f) => f.endsWith(".md"))) {
      const text = fs.readFileSync(path.join(out, f), "utf-8");
      expect(text).not.toContain("[[");
      for (const m of text.matchAll(/\]\(([^)#]+)(#[^)]*)?\)/g)) {
        links++;
        expect(fs.existsSync(path.resolve(out, path.dirname(f), decodeURI(m[1]!)))).toBe(true);
      }
    }
    expect(links).toBeGreaterThan(8);
    expect(read("index")).toContain('okf_version: "0.3"');
    expect(read(`${PG}/index`)).toContain("[selectOrder](selectOrder.md) - 주문 조회");
    expect(read(`${PG}/index`)).not.toStartWith("---");
    expect(read("_tables/od_tbt_ord")).toContain("type: SQL Table");
    expect(files(out).filter((f) => f.endsWith(".tmp"))).toEqual([]);
  });

  test("usage is written as project path and line", () => {
    run();
    expect(read(`${PG}/selectOrder`)).toContain("`shop: shop-online/src/main/java/a/b/service/OrderService.java:11`");
  });
});

describe("xml title", () => {
  test("a rerun adds it to an existing document without touching the description, and the describer sees it", () => {
    run();
    const key = `${PG}/selectOrder`;
    describeDoc(out, key, "주문 조회");
    enrichDoc(out, key, ENRICH);
    write(root, XML_PG, MAPPER().replace("<select id", '<!-- 주문 "단건" 조회 -->\n  <select id'));
    expect(run().entries.find((e) => e.key === key)!.status).toBe("same");
    expect(read(key)).toContain('xml_title: "주문 \\"단건\\" 조회"');
    expect(docState(out, key)).toMatchObject({ described: true, enriched: true });
    expect(docBody(out, key).meta.xml_title).toBe('주문 "단건" 조회');
  });
});

describe("dbms", () => {
  const dbms = (key: string) => /^dbms: "(.*)"$/m.exec(read(key))![1];
  const xml = (body: string) => write(root, "shop-online/src/main/resources/mapper/Plain.xml", `<mapper namespace="z.Plain">${body}</mapper>`);
  const PLAIN = "shop/shop-online/Plain";

  test("databaseId, then syntax, then a single configured database, else unknown", () => {
    xml('<select id="a" databaseId="oracle">SELECT 1 FROM t</select><select id="b">SELECT nvl(a,0) FROM t</select><select id="c">SELECT a FROM t LIMIT 1</select><select id="d">SELECT \'SYSDATE\' FROM t</select>');
    run();
    expect([dbms(`${PLAIN}/a`), dbms(`${PLAIN}/b`), dbms(`${PLAIN}/c`), dbms(`${PLAIN}/d`)]).toEqual(["oracle", "oracle", "postgresql", "unknown"]);
    write(root, "shop-online/src/main/resources/application.yml", "url: jdbc:oracle:thin:@host\n");
    run();
    expect(dbms(`${PLAIN}/d`)).toBe("oracle");
    write(root, "shop-online/src/main/resources/application-pg.yml", "url: jdbc:postgresql://host/db\n");
    run();
    expect(dbms(`${PLAIN}/d`)).toBe("unknown");
    write(root, ".fico/config/fico_ai.json", '{"sqlWiki":{"dbms":"common"}}');
    run();
    expect(dbms(`${PLAIN}/d`)).toBe("common");
  });
});

describe("projects sharing a wiki", () => {
  const git = (dir: string) => {
    const g = (...a: string[]) => execFileSync("git", ["-C", dir, "-c", "user.email=a@b", "-c", "user.name=a", ...a], { stdio: "pipe" });
    g("init", "-q");
    g("add", "-A");
    g("commit", "-qm", dir);
  };

  test("another repository of the same name gets its own folder and marks nothing", () => {
    git(root);
    run();
    const shared = out;
    root = project();
    write(root, XML_PG, MAPPER("SELECT 2 FROM t_other"));
    fs.rmSync(path.join(root, XML_ORA));
    git(root);
    const second = run(shared);
    expect(second.scan.project).toBe("shop-2");
    expect(second.removed).toEqual([]);
    expect(read(`${PG}/selectOrder`, shared)).toContain("od_tbt_ord");
  });
});

describe("state in the files", () => {
  test("description and detail survive a rerun; changed SQL drops them; memo stays", () => {
    run();
    const key = `${PG}/selectOrder`;
    describeDoc(out, key, '"따옴표" 와\n줄바꿈 $1');
    enrichDoc(out, key, ENRICH);
    fs.writeFileSync(path.join(out, `${key}.md`), read(key).replace("## 메모\n", "## 메모\n\nKEEP\n"));
    expect(docState(out, key)).toMatchObject({ described: true, enriched: true });
    run();
    expect(read(key)).toContain("주문번호");
    expect(read(key)).toContain('description: "\\"따옴표\\" 와 줄바꿈 $1"');
    expect(read(key)).toContain("KEEP");
    write(root, XML_PG, MAPPER("SELECT 9 FROM od_tbt_ord"));
    run();
    expect(docState(out, key)).toMatchObject({ described: false, enriched: false });
    expect(read(key)).not.toContain("주문번호");
    expect(read(key)).toContain("KEEP");
  });

  test("docState knows only SQL docs inside the wiki", () => {
    run();
    expect(docState(out, "../../../settings")).toBeUndefined();
    expect(docState(out, "index")).toBeUndefined();
    expect(sqlDocs(out, `${PG}`).sort()).toEqual([`${PG}/deleteAll`, `${PG}/selectOrder`]);
  });
});

describe("review findings", () => {
  const xml = (body: string) => write(root, "shop-online/src/main/resources/mapper/Plain.xml", `<mapper namespace="z.Plain">${body}</mapper>`);
  const P = "shop/shop-online/Plain";

  test("ids that differ only in case get two files", () => {
    xml('<select id="getX">SELECT 1 FROM t</select><select id="GetX">SELECT 2 FROM t</select>');
    run();
    expect(sqlDocs(out, P).length).toBe(2);
    expect(run().entries.every((e) => e.status === "same")).toBe(true);
  });

  test("a databaseId variant keeps its name when the XML order changes", () => {
    xml('<select id="q" databaseId="oracle">SELECT 1 FROM t</select><select id="q" databaseId="postgresql">SELECT 2 FROM t</select>');
    run();
    const ora = sqlDocs(out, P).find((k) => read(k).includes('dbms: "oracle"'))!;
    fs.writeFileSync(path.join(out, `${ora}.md`), read(ora).replace("## 메모\n", "## 메모\n\nORACLE MEMO\n"));
    xml('<select id="q" databaseId="postgresql">SELECT 2 FROM t</select><select id="q" databaseId="oracle">SELECT 1 FROM t</select>');
    run();
    expect(read(ora)).toContain("ORACLE MEMO");
    expect(read(ora)).toContain('dbms: "oracle"');
  });

  test("a doc without project_id is not deprecated by a git project run", () => {
    run();
    for (const f of files(out).filter((f) => f.startsWith("shop/") && f.endsWith(".md") && !f.endsWith("index.md"))) fs.writeFileSync(path.join(out, f), fs.readFileSync(path.join(out, f), "utf-8").replace(/^project_id: .*$/m, 'project_id: ""'));
    execFileSync("git", ["init", "-q"], { cwd: root });
    execFileSync("git", ["-c", "user.email=a@b", "-c", "user.name=a", "commit", "-q", "--allow-empty", "-m", "x"], { cwd: root });
    write(root, XML_PG, MAPPER().replace(/<delete[^]*?<\/delete>/, ""));
    run();
    expect(docState(out, `${PG}/deleteAll`)!.deprecated).toBe(false);
  });

  test("a changed SQL reports the dropped detail, and a missing end marker does not duplicate the doc", () => {
    run();
    describeDoc(out, `${PG}/selectOrder`, "x");
    enrichDoc(out, `${PG}/selectOrder`, ENRICH);
    write(root, XML_PG, MAPPER("SELECT ord_no FROM od_tbt_ord WHERE ord_no = #{ordNo}"));
    expect(planEntries(scanTarget(".", root, out), out).entries.filter((e) => e.reenrich).map((e) => e.key)).toEqual([`${PG}/selectOrder`]);
    run();
    const file = path.join(out, `${PG}/selectOrder.md`);
    fs.writeFileSync(file, read(`${PG}/selectOrder`).replace("<!-- /gdc:enrich -->", ""));
    enrichDoc(out, `${PG}/selectOrder`, ENRICH);
    expect(read(`${PG}/selectOrder`).match(/^type: SQL$/gm)?.length).toBe(1);
  });

  test("U+2028 and wikilinks in model text stay harmless", () => {
    run();
    describeDoc(out, `${PG}/selectOrder`, "abc\u2028def [[x]]");
    enrichDoc(out, `${PG}/selectOrder`, { ...ENRICH, purpose: "a\u2028b", search_when: "[[wiki]]" });
    run();
    expect(read(`${PG}/selectOrder`)).not.toContain("[[");
    expect(docState(out, `${PG}/selectOrder`)).toMatchObject({ described: true, enriched: true });
    expect(read(`${PG}/index`)).toContain("abc def");
  });
});
