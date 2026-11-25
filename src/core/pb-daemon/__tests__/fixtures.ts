import * as fs from "node:fs";
import * as path from "node:path";

const TEMPLATES = path.join(import.meta.dir, "../../../../assets/fico-ai/skills/f-pb-fixed-daemon-code/templates");

/** A shipped template with every placeholder replaced, as the model should leave it. */
export function fillTemplate(name: string, id = "SONAS003"): string {
  let n = 0;
  return fs
    .readFileSync(path.join(TEMPLATES, name), "utf-8")
    .replaceAll("{PackagePath}", "x.daemon")
    .replaceAll("{ServiceId}{FieldName}", `${id}Item`)
    .replaceAll("{ServiceId}", id)
    .replaceAll("{JavaType}", "String")
    .replaceAll("{PadType}", "RIGHT")
    .replaceAll("{PadChar}", " ")
    .replace(/\{FieldName\}/g, () => `field${n++}`)
    .replace(/\{(Length|Size|InBytes|OutBytes)\}/g, "1")
    .replace(/\{\w+\}/g, "x");
}
