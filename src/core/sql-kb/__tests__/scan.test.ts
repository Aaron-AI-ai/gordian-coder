import { beforeEach, describe, expect, test } from "bun:test";
import * as path from "node:path";
import { findUsages, scanTarget } from "../scan";
import { MAPPER, NS, XML_PG, project, write } from "./fixtures";

let root: string;
beforeEach(() => {
  root = project();
});

describe("scanTarget", () => {
  test("names project, module, mapper path, dbms and layer", () => {
    const scan = scanTarget(".", root);
    expect(scan.root).toBe(root);
    expect(scan.sources.map((s) => s.dir)).toEqual(["shop/shop-online/oracle/online/OrderMapper", "shop/shop-online/postgres/online/OrderMapper"]);
    expect(scan.sources[1]).toMatchObject({ project: "shop", module: "shop-online", dbms: "postgresql", layer: "online", file: path.join(root, XML_PG) });
  });

  test("skips build output, dot directories and XML that is not a mapper", () => {
    write(root, "shop-online/build/resources/main/mapper/x/A.xml", MAPPER());
    write(root, ".worktree/x/src/main/resources/mapper/A.xml", MAPPER());
    write(root, "shop-online/src/main/resources/logback.xml", "<configuration/>");
    expect(scanTarget(".", root).sources).toHaveLength(2);
  });

  test("one XML or one module keeps the project as root", () => {
    for (const target of [XML_PG, "shop-online"]) {
      const scan = scanTarget(target, root);
      expect(scan.root).toBe(root);
      expect(scan.sources[0]!.dir).toContain("shop/shop-online/");
    }
  });

  test("a broken XML is listed, the rest is still read", () => {
    write(root, "shop-online/src/main/resources/mapper/Broken.xml", '<mapper namespace="x"><select id="a">');
    const scan = scanTarget(".", root);
    expect(scan.sources).toHaveLength(2);
    expect(scan.broken).toEqual([expect.stringContaining("Broken.xml")]);
  });
});

describe("findUsages", () => {
  const ids = [{ namespace: NS, id: "selectOrder" }, { namespace: NS, id: "deleteAll" }];

  test("injected mapper calls and method references, not commented code", () => {
    const usages = findUsages(root, ids);
    expect(usages.get(`${NS}.selectOrder`)!.map((u) => [u.method, u.line, u.via])).toEqual([["find", 11, "mapper"], ["batch", 15, "mapper"]]);
    expect(usages.get(`${NS}.deleteAll`)).toBeUndefined();
  });

  test("queryId strings", () => {
    write(root, "shop-batch/src/main/java/a/Step.java", `class Step {\n  Object reader() {\n    return b.queryId("${NS}.selectOrder");\n  }\n}\n`);
    expect(findUsages(root, ids).get(`${NS}.selectOrder`)).toContainEqual({ file: path.join(root, "shop-batch/src/main/java/a/Step.java"), method: "reader", line: 3, via: "queryId" });
  });

  test("a mapper of the same simple name from another package does not count", () => {
    write(root, "other/src/main/java/x/Other.java", "package x;\nimport x.mapper.OrderMapper;\nclass Other {\n  OrderMapper m;\n  void f() { m.deleteAll(); }\n}\n");
    expect(findUsages(root, ids).get(`${NS}.deleteAll`)).toBeUndefined();
  });
});
