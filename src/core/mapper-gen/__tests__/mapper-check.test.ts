import { describe, expect, test } from "bun:test";
import { type MapperTarget, type QueryType, checkMapperFile } from "../mapper-check";
import { fillTemplate } from "./fixtures";

const BASE = "m-online/src/main/java/x/online";
const MAPPER = `${BASE}/mapper/OrderMapper.java`;
const PARAM = `${BASE}/model/dto/SelectOrdersParameter.java`;
const RESULT = `${BASE}/model/dto/SelectOrdersResult.java`;
const XML = "m-online/src/main/resources/mapper/postgres/online/OrderMapper.xml";

const target = (queryType: QueryType = "select_list", methodName = "selectOrders"): MapperTarget => ({
  queryType,
  methodName,
  mapper: "OrderMapper",
  packagePath: "x.online",
});
const check = (file: string, source: string, t = target(), baseline?: string) => checkMapperFile(file, source, t, baseline).problems;

const XML_TEMPLATE: Record<QueryType, string> = {
  select_one: "MapperXmlSelectOneTemplate.xml",
  select_list: "MapperXmlSelectListTemplate.xml",
  select_paging: "MapperXmlSelectPagingTemplate.xml",
  insert: "MapperXmlInsertTemplate.xml",
  update: "MapperXmlUpdateTemplate.xml",
  delete: "MapperXmlDeleteTemplate.xml",
};
const METHOD: Record<QueryType, string> = {
  select_one: "selectOrderOne",
  select_list: "selectOrders",
  select_paging: "selectOrdersPaging",
  insert: "insertOrder",
  update: "updateOrderByOrderNo",
  delete: "deleteOrderByOrderNo",
};

describe("filled templates pass", () => {
  for (const type of Object.keys(XML_TEMPLATE) as QueryType[]) {
    test(type, () => {
      const m = METHOD[type];
      const t = target(type, m);
      const iface = type === "select_paging" ? "MapperInterfacePagingTemplate.java" : "MapperInterfaceTemplate.java";
      expect(check(MAPPER, fillTemplate(iface, m, type), t)).toEqual([]);
      expect(check(XML, fillTemplate(XML_TEMPLATE[type], m, type), t)).toEqual([]);
      const Method = m[0]!.toUpperCase() + m.slice(1);
      expect(check(`${BASE}/model/dto/${Method}Parameter.java`, fillTemplate("ParameterTemplate.java", m, type), t)).toEqual([]);
      if (type.startsWith("select")) expect(check(`${BASE}/model/dto/${Method}Result.java`, fillTemplate("ResultTemplate.java", m, type), t)).toEqual([]);
    });
  }
});

describe("placeholders", () => {
  test("an unreplaced template placeholder is reported", () => {
    const source = fillTemplate("MapperXmlSelectListTemplate.xml").replace("tb_order", "{tableName}");
    expect(check(XML, source)).toEqual([`${XML}: unreplaced placeholders {tableName}`]);
  });
});

describe("Mapper interface", () => {
  const ok = fillTemplate("MapperInterfaceTemplate.java");

  test("missing @Mapper", () => {
    expect(check(MAPPER, ok.replace("@Mapper\n", ""))).toContain(`${MAPPER}: interface OrderMapper is missing @Mapper`);
  });

  test("missing method", () => {
    expect(check(MAPPER, ok.replaceAll("selectOrders(", "selectOrderz("))).toContain(`${MAPPER}: method selectOrders was not found`);
  });

  test("wrong return type for the query type", () => {
    expect(check(MAPPER, ok.replace("List<SelectOrdersResult> selectOrders", "SelectOrdersResult selectOrders"))).toContain(
      `${MAPPER}: method selectOrders must return List<SelectOrdersResult>, found SelectOrdersResult`,
    );
    const ins = fillTemplate("MapperInterfaceTemplate.java", "insertOrder", "insert").replace("Integer insertOrder", "void insertOrder");
    expect(check(MAPPER, ins, target("insert", "insertOrder"))).toContain(`${MAPPER}: method insertOrder must return Integer, found void`);
  });

  test("parameter must be the Parameter DTO, no @Param, no Map", () => {
    const param = ok.replace("selectOrders(SelectOrdersParameter param)", 'selectOrders(@Param("p") SelectOrdersParameter param)');
    expect(check(MAPPER, param)).toContain(`${MAPPER}: method selectOrders must not use @Param`);
    const str = ok.replace("selectOrders(SelectOrdersParameter param)", "selectOrders(String orderNo)");
    expect(check(MAPPER, str)).toContain(`${MAPPER}: method selectOrders must take (SelectOrdersParameter param)`);
    const map = ok.replace("selectOrders(SelectOrdersParameter param)", "selectOrders(Map<String, Object> param)");
    expect(check(MAPPER, map)).toContain(`${MAPPER}: method selectOrders must take (SelectOrdersParameter param)`);
  });

  test("paging needs PagingInfo pagingInfo as the second parameter", () => {
    const t = target("select_paging", "selectOrdersPaging");
    const paging = fillTemplate("MapperInterfacePagingTemplate.java", "selectOrdersPaging", "select_paging");
    expect(check(MAPPER, paging.replace("PagingInfo pagingInfo)", "PagingInfo paging)"), t)).toContain(
      `${MAPPER}: method selectOrdersPaging must take (SelectOrdersPagingParameter param, PagingInfo pagingInfo)`,
    );
  });

  test("missing and duplicate imports", () => {
    expect(check(MAPPER, ok.replace("import x.online.model.dto.SelectOrdersResult;\n", ""))).toContain(`${MAPPER}: missing import for SelectOrdersResult`);
    expect(check(MAPPER, ok.replace("import java.util.List;\n", "import java.util.List;\nimport java.util.List;\n"))).toContain(
      `${MAPPER}: duplicate import java.util.List`,
    );
  });

  test("fully qualified names are refused", () => {
    const fq = ok.replace("List<SelectOrdersResult> selectOrders", "java.util.List<SelectOrdersResult> selectOrders");
    expect(check(MAPPER, fq)).toContain(`${MAPPER}: method selectOrders uses a fully qualified name; import the type instead`);
  });

  test("method declared twice", () => {
    const twice = ok.replace("    List<SelectOrdersResult> selectOrders(SelectOrdersParameter param);", "    List<SelectOrdersResult> selectOrders(SelectOrdersParameter param);\n\n    List<SelectOrdersResult> selectOrders(SelectOrdersParameter param);");
    expect(check(MAPPER, twice)).toContain(`${MAPPER}: method selectOrders is declared 2 times`);
  });

  test("tab indentation and missing Javadoc tags on a new file", () => {
    expect(check(MAPPER, ok.replace("    List<Select", "\tList<Select"))).toContain(`${MAPPER}: indentation must be 4 spaces, found a tab`);
    expect(check(MAPPER, ok.replace(" * @author FICO AI\n", ""))).toContain(`${MAPPER}: interface OrderMapper Javadoc is missing @author`);
  });

  test("existing file: earlier methods must be kept; header and tabs of old code are not ours", () => {
    const before = `package x.online.mapper;

import org.apache.ibatis.annotations.Mapper;

@Mapper
public interface OrderMapper {
\tlong countOrders(CountOrdersParameter param);
}
`;
    const kept = before.replace("public interface OrderMapper {", "public interface OrderMapper {\n    List<SelectOrdersResult> selectOrders(SelectOrdersParameter param);")
      .replace("import org.apache.ibatis.annotations.Mapper;", "import java.util.List;\n\nimport org.apache.ibatis.annotations.Mapper;\nimport x.online.model.dto.SelectOrdersParameter;\nimport x.online.model.dto.SelectOrdersResult;");
    expect(check(MAPPER, kept, target(), before)).toEqual([]);
    const dropped = kept.replace("\tlong countOrders(CountOrdersParameter param);\n", "");
    expect(check(MAPPER, dropped, target(), before)).toContain(`${MAPPER}: existing method countOrders was removed`);
  });

  test("a file that does not parse is reported", () => {
    expect(check(MAPPER, "public interface {")[0]).toStartWith(`${MAPPER}: does not parse as Java`);
  });
});

describe("DTO", () => {
  const param = fillTemplate("ParameterTemplate.java");

  test("package must be model.dto", () => {
    expect(check(PARAM, param.replace("package x.online.model.dto;", "package x.online.model.vo;"))).toContain(`${PARAM}: package must be x.online.model.dto`);
  });

  test("lombok annotations", () => {
    expect(check(RESULT, fillTemplate("ResultTemplate.java").replace("@Builder\n", ""))).toContain(`${RESULT}: class SelectOrdersResult is missing @Builder`);
  });

  test("paging parameter has no pagination fields", () => {
    const t = target("select_paging", "selectOrdersPaging");
    const file = `${BASE}/model/dto/SelectOrdersPagingParameter.java`;
    const source = fillTemplate("ParameterTemplate.java", "selectOrdersPaging", "select_paging").replace("private String orderNo;", "private String orderNo;\n    private Integer offset;");
    expect(check(file, source, t)).toContain(`${file}: paging Parameter must not have the pagination field offset`);
  });

  test("other DTOs in model/dto are not ours", () => {
    expect(check(`${BASE}/model/dto/OtherResult.java`, "garbage")).toEqual([]);
  });
});

describe("Mapper XML", () => {
  const ok = fillTemplate("MapperXmlSelectListTemplate.xml");

  test("namespace", () => {
    expect(check(XML, ok.replace('namespace="x.online.mapper.OrderMapper"', 'namespace="x.online.OrderMapper"'))).toContain(
      `${XML}: namespace must be x.online.mapper.OrderMapper`,
    );
  });

  test("statement missing, duplicated or with the wrong tag", () => {
    expect(check(XML, ok.replace('id="selectOrders"', 'id="selectOrderz"'))).toContain(`${XML}: no statement with id="selectOrders"`);
    expect(check(XML, ok.replaceAll("<select ", "<update ").replace("</select>", "</update>"))).toContain(`${XML}: id="selectOrders" must be a <select>, found <update>`);
    const twice = ok.replace("</mapper>", `${ok.slice(ok.indexOf("    <select"), ok.indexOf("</mapper>"))}</mapper>`);
    expect(check(XML, twice)).toContain(`${XML}: duplicate statement id="selectOrders"`);
  });

  test("types, CDATA, comment, ${}", () => {
    expect(check(XML, ok.replace('parameterType="x.online.model.dto.SelectOrdersParameter"', 'parameterType="SelectOrdersParameter"'))).toContain(
      `${XML}: id="selectOrders" parameterType must be x.online.model.dto.SelectOrdersParameter`,
    );
    expect(check(XML, ok.replace('resultType="x.online.model.dto.SelectOrdersResult"', 'resultType="map"'))).toContain(
      `${XML}: id="selectOrders" resultType must be x.online.model.dto.SelectOrdersResult`,
    );
    expect(check(XML, ok.replace("<![CDATA[", "").replace("]]>", ""))).toContain(`${XML}: id="selectOrders" SQL must be inside <![CDATA[ ]]>`);
    expect(check(XML, ok.replace(/\/\* .* \*\//, ""))).toContain(`${XML}: id="selectOrders" SQL needs a /* description */ comment`);
    expect(check(XML, ok.replace("#{orderNo}", "${orderNo}"))).toContain(`${XML}: id="selectOrders" uses \${}; bind with #{}`);
  });

  test("paging SQL has no LIMIT/OFFSET", () => {
    const t = target("select_paging", "selectOrdersPaging");
    const source = fillTemplate("MapperXmlSelectPagingTemplate.xml", "selectOrdersPaging", "select_paging").replace("    ]]>", "        LIMIT 10\n    ]]>");
    expect(check(XML, source, t)).toContain(`${XML}: id="selectOrdersPaging" must not contain LIMIT/OFFSET; the framework pages it`);
  });

  test("existing statements must be kept", () => {
    const before = ok.replace('id="selectOrders"', 'id="countOrders"');
    const added = before.replace("</mapper>", `${ok.slice(ok.indexOf("    <select"), ok.indexOf("</mapper>"))}</mapper>`);
    expect(check(XML, added, target(), before)).toEqual([]);
    expect(check(XML, ok, target(), before)).toContain(`${XML}: existing statement id="countOrders" was removed`);
  });
});
