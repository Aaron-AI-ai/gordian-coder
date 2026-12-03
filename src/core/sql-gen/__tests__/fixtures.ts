import * as fs from "node:fs";
import * as path from "node:path";

const TEMPLATES = path.join(import.meta.dir, "../../../../assets/fico-ai/skills/f-sql-query-gen/templates");
export const TEMPLATE_NAMES = ["select-where.sql", "update-where.sql", "insert-values.sql", "delete-where.sql"];

/** A shipped template with its placeholders replaced by real identifiers, as the model should leave it. */
export function fillTemplate(name: string, table = "emp"): string {
  return fs
    .readFileSync(path.join(TEMPLATES, name), "utf-8")
    .replaceAll("table_name", table)
    .replaceAll("column1", "emp_name")
    .replaceAll("column2", "dept_id")
    .replaceAll("column3", "salary")
    .replaceAll("value1", "name")
    .replaceAll("value2", "dept")
    .replaceAll("param1", "name")
    .replaceAll("param2", "dept")
    .replaceAll("param3", "salary");
}
