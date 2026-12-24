import { beforeEach, describe, expect, test } from "bun:test";
import * as fs from "node:fs";
import * as path from "node:path";
import { describeDoc, enrichDoc, planEntries, writeEntries } from "../docs";
import { scanTarget } from "../scan";
import { rankDocs, searchWiki, sqlByKey } from "../search";
import { wikiDocs } from "../docs";
import { project, write } from "./fixtures";

const XML = (db: string, name: string) => `shop-online/src/main/resources/mapper/${db}/online/${name}.xml`;
const mapper = (name: string, title: string, sql: string, tag = "select") => `<mapper namespace="m.${name}">\n<!-- ${title} -->\n<${tag} id="sel">${sql}</${tag}>\n</mapper>`;
const key = (db: string, name: string) => `shop/shop-online/${db}/online/${name}/sel`;
let root: string;
let out: string;

const build = () => {
  const scan = scanTarget(".", root, out);
  writeEntries(scan, planEntries(scan, out).entries, out);
};

beforeEach(() => {
  root = project();
  out = path.join(root, ".fico/kb/sqls");
  write(root, XML("postgres", "Doc"), mapper("Doc", "금융거래목적확인서 미징수 계좌 조회", "SELECT a FROM lmt_acnt WHERE k = #{k}"));
  write(root, XML("postgres", "Fund"), mapper("Fund", "펀드 잔고 조회", "SELECT b FROM fund_bal WHERE k = #{k}"));
  write(root, XML("oracle", "Fund"), mapper("Fund", "펀드 잔고 조회", "SELECT b FROM fund_bal WHERE k = #{k} AND ROWNUM = 1"));
  write(root, XML("postgres", "Bad"), mapper("Bad", "펀드 전체 조회", "SELECT * FROM fund_bal"));
  write(root, XML("postgres", "FundUpd"), mapper("FundUpd", "펀드 잔고 변경", "UPDATE fund_bal SET b = #{b} WHERE k = #{k}", "update"));
  build();
});

const keys = (input: Parameters<typeof rankDocs>[1]) => rankDocs(wikiDocs(out), input).map((d) => d.key);

describe("sql wiki search", () => {
  test("the XML title finds a query whose description is wrong", () => {
    describeDoc(out, key("postgres", "Doc"), "펀드 확인서 등록 계좌를 조회한다");
    expect(keys({ query: "금융거래목적확인서 안 낸 계좌" })[0]).toBe(key("postgres", "Doc"));
  });

  test("tables alone are enough, whatever their schema and case", () => {
    expect(keys({ query: "zzz", tables: ['FICO."LMT_ACNT"'] })).toEqual([key("postgres", "Doc")]);
  });

  test("the asked database and kind come first; caution SQL never comes", () => {
    const pg = keys({ query: "펀드 잔고", dbms: "postgresql", query_type: "select" });
    expect(pg[0]).toBe(key("postgres", "Fund"));
    expect(pg).toContain(key("oracle", "Fund"));
    expect(pg).not.toContain(key("postgres", "Bad"));
    expect(keys({ query: "펀드 잔고", dbms: "oracle" })[0]).toBe(key("oracle", "Fund"));
    expect(keys({ query: "펀드 잔고", dbms: "postgresql", query_type: "update" })[0]).toBe(key("postgres", "FundUpd"));
  });

  test("the result carries SQL and writing points, marks another database and hides the stored JSON", () => {
    enrichDoc(out, key("oracle", "Fund"), { domain: "f", category: "bal", category_name: "잔고", result_shape: "single", purpose: "p", search_when: "s", notes: ["ROWNUM으로 한 건만"] });
    const { text, keys: found } = searchWiki(root, { query: "펀드 잔고", dbms: "postgresql", query_type: "select" });
    expect(found).toContain(key("oracle", "Fund"));
    expect(text).toContain("SELECT b FROM fund_bal WHERE k = #{k}");
    expect(text).toContain("ROWNUM으로 한 건만");
    expect(text).toContain("변환 필요");
    expect(text).not.toContain("gdc:desc");
  });

  test("no wiki and no match both say to go on without it", () => {
    expect(searchWiki(root, { query: "zzz" })).toMatchObject({ keys: [], text: expect.stringContaining("schema alone") });
    fs.rmSync(out, { recursive: true });
    expect(searchWiki(root, { query: "펀드" }).keys).toEqual([]);
  });

  test("sqlByKey returns the text of known keys only", () => {
    expect(sqlByKey(root, [key("postgres", "Doc"), "nope"])).toEqual([{ key: key("postgres", "Doc"), sql: "SELECT a FROM lmt_acnt WHERE k = #{k}" }]);
  });
});
