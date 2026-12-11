import * as fs from "node:fs";
import * as path from "node:path";
import type { QueryType } from "../mapper-check";

const TEMPLATES = path.join(import.meta.dir, "../../../../assets/fico-ai/skills/f-db-access-mapper-gen/templates");

const RETURN: Record<QueryType, (m: string) => string> = {
  select_one: (m) => `${m}Result`,
  select_list: (m) => `List<${m}Result>`,
  select_paging: (m) => `List<${m}Result>`,
  insert: () => "Integer",
  update: () => "Integer",
  delete: () => "Integer",
};

/** A shipped template with every placeholder replaced, as the model should leave it. */
export function fillTemplate(name: string, method = "selectOrders", type: QueryType = "select_list"): string {
  const Method = method[0]!.toUpperCase() + method.slice(1);
  let source = fs
    .readFileSync(path.join(TEMPLATES, name), "utf-8")
    .replaceAll("{PackagePath}", "x.online")
    .replaceAll("{EntityName}", "Order")
    .replaceAll("{MethodName}", Method)
    .replaceAll("{methodName}", method)
    .replaceAll("{ReturnType}", RETURN[type](Method))
    .replaceAll("{FieldType}", "String")
    .replaceAll("{fieldName}", "orderNo")
    .replaceAll("{columns}", "order_no")
    .replaceAll("{schema}", "fico")
    .replaceAll("{tableName}", "tb_order")
    .replaceAll("{whereConditions}", "order_no = #{orderNo}")
    .replaceAll("{setClause}", "order_qty = #{orderQty}")
    .replaceAll("{values}", "#{orderNo}")
    .replace(/(?<!#)\{\w+\}/g, "x");
  // The list template has no java.util.List import when used for select_one-style return types.
  if (source.includes("List<") && !source.includes("import java.util.List;")) source = source.replace("import org.apache", "import java.util.List;\n\nimport org.apache");
  return source;
}
