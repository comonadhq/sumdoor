const MONTHS = ["01", "02", "03", "04", "05", "06", "07", "08", "09", "10", "11", "12"] as const;

export type Month = (typeof MONTHS)[number];

/** The calendar months outside which no occurrence of a commitment is expected (ADR 0012 D1). */
export type CadenceHint =
  | { readonly every: "month"; readonly count: number; readonly starts: Month }
  | { readonly months: readonly Month[] };

export type HintResult<T> =
  { readonly ok: true; readonly value: T } | { readonly ok: false; readonly problem: string };

const refuse = (problem: string) => ({ ok: false, problem }) as const;

const isMonth = (value: unknown): value is Month => MONTHS.some((month) => month === value);

function hasExactly(value: object, keys: readonly string[]): boolean {
  const present = Object.keys(value);
  return present.length === keys.length && keys.every((key) => present.includes(key));
}

export function parseCadenceHint(value: unknown): HintResult<CadenceHint> {
  if (typeof value !== "object" || value === null) return refuse("a cadence hint is an object");
  if ("months" in value && hasExactly(value, ["months"])) {
    const { months } = value;
    if (!Array.isArray(months) || !months.every(isMonth)) {
      return refuse('months is a list of "01" to "12"');
    }
    if (months.length < 1 || months.length > 11) return refuse("months holds 1 to 11 months");
    if (months.some((month, index) => index > 0 && month <= (months[index - 1] ?? ""))) {
      return refuse("months are ascending, each once");
    }
    return { ok: true, value: { months } };
  }
  if (
    "every" in value &&
    "count" in value &&
    "starts" in value &&
    hasExactly(value, ["every", "count", "starts"])
  ) {
    const { every, count, starts } = value;
    if (every !== "month") return refuse('every is "month"');
    if (typeof count !== "number" || !Number.isInteger(count) || count < 2 || count > 11) {
      return refuse("count is a whole number from 2 to 11");
    }
    if (!isMonth(starts)) return refuse('starts is "01" to "12"');
    return { ok: true, value: { every, count, starts } };
  }
  return refuse("a cadence hint holds either every, count and starts, or months, and no other key");
}

export function parsePayeeHints(value: unknown): HintResult<readonly string[]> {
  if (!Array.isArray(value)) return refuse("payee hints are a list");
  const hints: string[] = [];
  for (const hint of value) {
    if (typeof hint !== "string") return refuse("a payee hint is text");
    if (hint !== hint.trim() || hint !== hint.toLowerCase()) {
      return refuse(`"${hint}" is not lower case and trimmed`);
    }
    if (hint.length < 3 || hint.length > 40) return refuse(`"${hint}" is not 3 to 40 characters`);
    if (hints.includes(hint)) return refuse(`"${hint}" is there twice`);
    hints.push(hint);
  }
  return { ok: true, value: hints };
}
