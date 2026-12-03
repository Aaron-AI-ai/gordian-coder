/**
 * Structural check of a generated FICO PB queue daemon service and its VOs, with no LLM involved.
 * Encodes the mechanical part of the skill's `docs/pb-daemon-verification-rule.md`.
 * The daemon command only creates new files, so every file is checked in full.
 */

import {
  type ClassParts,
  type Cst,
  VALUE_CLASS,
  checkNewFile,
  checkVoField,
  duplicateImports,
  fieldAnnotations,
  fieldName,
  first,
  get,
  kids,
  methodAnnotations,
  methodDeclarator,
  methodName,
  parseError,
  parseUnit,
  requireAnnotations,
  text,
  tokens,
} from "../pb-online/skeleton-check";

const SERVICE_IMPORTS = [
  "PBDaemonService",
  "DaemonContext",
  "DaemonServiceResult",
  "Service",
  "RequiredArgsConstructor",
  "Slf4j",
  "ConditionalOnProperty",
  "Transactional",
];

function requireImports(imports: string[], names: string[], out: string[]): void {
  for (const name of names) if (!imports.some((i) => i.endsWith(`.${name}`))) out.push(`missing import for ${name}`);
}

/** Source text of a node including its comments: the TODO lives in a comment. */
function rawSource(source: string, node: Cst): string {
  const all = tokens(node);
  const last = all[all.length - 1];
  return last ? source.slice(all[0]!.startOffset, last.startOffset + last.image.length) : "";
}

function checkService(source: string, decl: Cst, top: ClassParts, id: string, imports: string[], out: string[]): void {
  const cls = `class ${top.name}`;
  requireAnnotations(cls, top.annotations, ["Slf4j", "Service", "RequiredArgsConstructor", "ConditionalOnProperty"], out);
  const cond = get(top.annotations, "ConditionalOnProperty");
  if (cond) {
    if (cond.attrs.get("name") !== '"daemon.queue.enabled"') out.push(`${cls}: @ConditionalOnProperty name must be "daemon.queue.enabled"`);
    if (cond.attrs.get("havingValue") !== '"true"') out.push(`${cls}: @ConditionalOnProperty havingValue must be "true"`);
  }

  const normal = first(decl, "normalClassDeclaration");
  const ext = kids(normal, "classExtends")[0];
  if (!ext || text(ext) !== `extendsPBDaemonService<${id}In,${id}Out>`) out.push(`${cls} must extend PBDaemonService<${id}In, ${id}Out>`);

  const method = top.methods.find((m) => methodName(m) === "doExecute");
  if (!method) {
    out.push(`${cls} is missing doExecute(${id}In input, DaemonContext context)`);
  } else {
    const where = "method doExecute";
    requireAnnotations(where, methodAnnotations(method), ["Override", "Transactional"], out);
    if (!kids(method, "methodModifier").some((m) => "Protected" in m.children)) out.push(`${where} must be protected`);
    const result = text(first(first(method, "methodHeader"), "result"));
    if (result !== `DaemonServiceResult<${id}Out>`) out.push(`${where} must return DaemonServiceResult<${id}Out>, found ${result}`);
    const params = kids(methodDeclarator(method), "formalParameterList")
      .flatMap((l) => kids(l, "formalParameter"))
      .flatMap((p) => kids(p, "variableParaRegularParameter"))
      .map((p) => text(first(p, "unannType")));
    if (params.join(",") !== `${id}In,DaemonContext`) out.push(`${where} must take (${id}In input, DaemonContext context)`);
    if (!rawSource(source, first(method, "methodBody")).includes("TODO")) out.push(`${where} must keep the TODO business-logic comment`);
  }

  requireImports(imports, SERVICE_IMPORTS, out);
}

function checkVo(top: ClassParts, imports: string[], out: string[]): void {
  requireAnnotations(`class ${top.name}`, top.annotations, ["Data", "NoArgsConstructor"], out);
  if (top.fields.some((f) => fieldName(f) === "inner") || top.classes.some((c) => c.name === "Inner")) {
    out.push(`class ${top.name} must not use the online Inner wrapper; declare the fields on the VO itself`);
  }

  const nestedNames = new Set(top.classes.map((c) => c.name));
  const opts = { requireSchema: false };
  for (const field of top.fields) checkVoField(top.name, field, nestedNames, out, opts);
  for (const cls of top.classes) {
    requireAnnotations(`class ${cls.name}`, cls.annotations, VALUE_CLASS, out);
    for (const field of cls.fields) checkVoField(cls.name, field, nestedNames, out, opts);
  }

  const used = new Set([...top.fields, ...top.classes.flatMap((c) => c.fields)].flatMap(fieldAnnotations).map((a) => a.name));
  const required: string[] = [];
  if (used.has("FixedData")) required.push("FixedData", "FixedData.PAD_TYPE");
  if (used.has("FixedVo")) required.push("FixedVo");
  if (used.has("FixedList")) required.push("FixedList");
  requireImports(imports, required, out);
}

/** `file` uses forward slashes. Problems are prefixed with the file. */
export function checkDaemon(file: string, source: string, programId: string): { problems: string[] } {
  const kind = file.endsWith("Service.java") ? "service" : file.includes("/model/vo/") && file.endsWith(".java") ? "vo" : null;
  if (!kind) return { problems: [] };

  let parsed: ReturnType<typeof parseUnit>;
  try {
    parsed = parseUnit(source);
  } catch (err) {
    return { problems: [`${file}: does not parse as Java: ${parseError(err)}`] };
  }
  if (!parsed) return { problems: [`${file}: no class found`] };

  const { top, decl, imports } = parsed;
  const out: string[] = [];
  duplicateImports(imports, out);
  if (kind === "service") checkService(source, decl, top, programId, imports, out);
  else checkVo(top, imports, out);
  checkNewFile(source, top, out);
  return { problems: out.map((p) => `${file}: ${p}`) };
}
