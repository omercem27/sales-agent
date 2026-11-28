// Anlama test setinin puanlaması: modelin bir mesajdan anladığını beklenenle karşılaştırır.
// eval/extract-cases.yaml içindeki "expect" yalnızca o örnek için önemli alanları içerir;
// yazılmayan alanlar puanlanmaz.

import type { Understanding } from "../src/types.ts";

export type ExtractCase = {
  id: string;
  context: { our_last?: string; quote: "no_quote" | "active" };
  message: string;
  expect: Record<string, unknown>;
  why: string;
};

export type FieldResult = { field: string; expected: unknown; actual: unknown; ok: boolean };

const sameSet = (a: unknown, b: unknown) => {
  const x = [...((a as unknown[]) ?? [])].map(String).sort();
  const y = [...((b as unknown[]) ?? [])].map(String).sort();
  return x.length === y.length && x.every((v, i) => v === y[i]);
};

function compare(field: string, expected: unknown, actual: unknown): FieldResult {
  const ok = Array.isArray(expected)
    ? sameSet(expected, actual)
    : typeof expected === "boolean"
      ? Boolean(actual) === expected
      : // "null" beklemek: alan hiç doldurulmamış olmalı.
        expected === null
        ? actual === undefined || actual === null
        : expected === actual;
  return { field, expected, actual, ok };
}

/** Beklenen her alan için bir sonuç döndürür. */
export function scoreCase(expect: Record<string, unknown>, u: Understanding): FieldResult[] {
  const results: FieldResult[] = [];
  for (const [field, expected] of Object.entries(expect)) {
    if (field === "questions_count") {
      results.push(compare(field, expected, u.questions.length));
    } else if (field === "facts") {
      for (const [name, value] of Object.entries(expected as Record<string, unknown>)) {
        results.push(compare(`facts.${name}`, value, (u.facts as Record<string, unknown>)[name]));
      }
    } else {
      results.push(compare(field, expected, (u as Record<string, unknown>)[field]));
    }
  }
  return results;
}
