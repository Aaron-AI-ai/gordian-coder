/** Per-field Okapi BM25 over whole tokens, shared by the framework KB and the SQL wiki search. */

const K1 = 1.2;
const B = 0.75;

export interface FieldTerms {
  tf: Map<string, number>;
  length: number;
}

/**
 * Lowercased tokens of `text`: each identifier whole AND, when camelCase, its
 * parts, acronym prefixes included (PBTransactionAspect → pb, transaction,
 * aspect) — "SimpleDateFormat" meets both the identifier and prose about dates,
 * while "format" no longer matches inside "FormatterUtils". Hangul words also
 * yield bigrams so 트랜잭션 meets 트랜잭션을.
 */
export function tokens(text: string): string[] {
  const out: string[] = [];
  for (const raw of text.split(/[^\p{L}\p{N}]+/u)) {
    const whole = raw.toLowerCase();
    if (whole.length >= 2) out.push(whole);
    const parts = raw
      .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
      .replace(/([A-Z])([A-Z][a-z])/g, "$1 $2") // acronym prefix: PBTransaction → PB Transaction
      .toLowerCase()
      .split(" ");
    if (parts.length > 1) for (const p of parts) if (p.length >= 2) out.push(p);
    if (whole.length > 2 && /\p{Script=Hangul}/u.test(whole)) {
      for (let i = 0; i + 2 <= whole.length; i++) out.push(whole.slice(i, i + 2));
    }
  }
  return out;
}

export function fieldTerms(text: string): FieldTerms {
  const list = tokens(text);
  const tf = new Map<string, number>();
  for (const t of list) tf.set(t, (tf.get(t) ?? 0) + 1);
  return { tf, length: list.length };
}

/**
 * The score of each document for `query`, in the given order; 0 when nothing matches. Each field
 * saturates on its own before weighting, so a name match does not drown under body mentions.
 */
export function bm25Scores<F extends string>(docs: Record<F, FieldTerms>[], weights: Record<F, number>, query: string): number[] {
  const words = [...new Set(tokens(query))];
  const fields = Object.keys(weights) as F[];
  const avgLength = Object.fromEntries(fields.map((f) => [f, docs.reduce((sum, d) => sum + d[f].length, 0) / docs.length || 1])) as Record<F, number>;
  // a document "has" a word when any field does
  const idf = new Map(
    words.map((w) => {
      const n = docs.filter((d) => fields.some((f) => d[f].tf.has(w))).length;
      return [w, Math.log(1 + (docs.length - n + 0.5) / (n + 0.5))] as const;
    }),
  );
  return docs.map((doc) => {
    let score = 0;
    for (const field of fields) {
      const { tf, length } = doc[field];
      const norm = K1 * (1 - B + (B * length) / avgLength[field]);
      for (const w of words) {
        const f = tf.get(w);
        if (f) score += weights[field] * idf.get(w)! * ((f * (K1 + 1)) / (f + norm));
      }
    }
    return score;
  });
}
