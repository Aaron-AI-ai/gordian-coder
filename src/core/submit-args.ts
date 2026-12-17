/**
 * Validation for the arguments of model-facing submit tools. Weak models send
 * an array or object as a JSON string; OpenCode passes it through unchecked.
 */
import { z } from "zod";

/** Top-level keys that arrived as a string where the schema wants a container. */
function stringified(error: z.ZodError): string[] {
  return error.issues.flatMap((i) =>
    i.code === "invalid_type" && i.received === "string" && (i.expected === "array" || i.expected === "object") && i.path.length === 1
      ? [String(i.path[0])]
      : []
  );
}

/** `schema.safeParse`, after parsing any container the model sent as a JSON string. */
export function safeParseSubmit<S extends z.ZodTypeAny>(schema: S, payload: unknown): z.SafeParseReturnType<z.input<S>, z.output<S>> {
  const first = schema.safeParse(payload);
  if (first.success) return first;
  const copy = { ...(payload as Record<string, unknown>) };
  let changed = false;
  for (const key of stringified(first.error)) {
    try {
      copy[key] = JSON.parse(copy[key] as string);
      changed = true;
    } catch {
      // ponytail: no JSON repair — guessing where a quote ends can silently
      // drop findings. submitErrorText tells the model to resend instead.
    }
  }
  return changed ? schema.safeParse(copy) : first;
}

/** One line per problem, plus the way out of a broken JSON string. */
export function submitErrorText(error: z.ZodError, payload: unknown): string {
  const issues = error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
  const broken = stringified(error).filter((key) => {
    try {
      JSON.parse((payload as Record<string, string>)[key]!);
      return false;
    } catch {
      return true;
    }
  });
  if (!broken.length) return issues;
  const names = broken.map((k) => `\`${k}\``).join(", ");
  return `${issues}. ${names} arrived as a string that is not valid JSON, usually because quotes or newlines inside code were not escaped. Pass ${names} as a real JSON value, not a quoted string.`;
}
