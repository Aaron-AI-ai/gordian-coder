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
    write(root, "settings.gradle", "rootProject.name = 'shop'\ninclude 'shop-online', 'shop-batch'\n");
    write(root, "shop-batch/src/main/java/a/Step.java", `class Step {\n  Object reader() {\n    return b.queryId("${NS}.selectOrder");\n  }\n}\n`);
    expect(findUsages(root, ids).get(`${NS}.selectOrder`)).toContainEqual({ file: path.join(root, "shop-batch/src/main/java/a/Step.java"), method: "reader", line: 3, via: "queryId", test: false });
  });

  test("a mapper of the same simple name from another package does not count", () => {
    write(root, "other/src/main/java/x/Other.java", "package x;\nimport x.mapper.OrderMapper;\nclass Other {\n  OrderMapper m;\n  void f() { m.deleteAll(); }\n}\n");
    expect(findUsages(root, ids).get(`${NS}.deleteAll`)).toBeUndefined();
  });
});

describe("only the project's own sources", () => {
  test("copies outside the Gradle modules and bin/ output are neither XML nor usages", () => {
    write(root, "eval/run1/src/main/resources/mapper/A.xml", MAPPER());
    write(root, "shop-online/bin/main/mapper/A.xml", MAPPER());
    write(root, "eval/run1/src/main/java/a/b/mapper/CopyStep.java", `class CopyStep { void f() { q("${NS}.selectOrder"); } }\n`);
    expect(scanTarget(".", root).sources).toHaveLength(2);
    expect(findUsages(root, [{ namespace: NS, id: "selectOrder" }]).get(`${NS}.selectOrder`)).toHaveLength(2);
  });

  test("a folder the user names is read even outside the modules", () => {
    write(root, "docs/ref/A.xml", MAPPER());
    expect(scanTarget("docs/ref", root).sources).toHaveLength(1);
  });

  test("main code is listed before tests", () => {
    write(root, "shop-online/src/aaTest/java/a/b/mapper/T.java", `class T { void t() { q("${NS}.selectOrder"); } }\n`);
    write(root, "shop-online/src/test/java/a/b/mapper/U.java", `class U { void t() { q("${NS}.selectOrder"); } }\n`);
    const files = findUsages(root, [{ namespace: NS, id: "selectOrder" }]).get(`${NS}.selectOrder`)!.map((u) => u.file);
    expect(files.at(-1)).toContain("src/test/");
  });
});

test("an include that points outside the project is not read", () => {
  const outside = path.join(path.dirname(root), `${path.basename(root)}-outside`);
  write(outside, "src/main/resources/mapper/A.xml", MAPPER());
  write(root, "settings.gradle", `rootProject.name = 'shop'\ninclude 'shop-online', '../${path.basename(outside)}'\n`);
  expect(scanTarget(".", root).sources.map((s) => s.dir).filter((d) => d.includes(".."))).toEqual([]);
  expect(scanTarget(".", root).sources).toHaveLength(2);
});
