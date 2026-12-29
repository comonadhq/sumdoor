import { z } from "zod";

// Source: ADR 0011 D5.
export const MAX_LIST_RESPONSE_CHARS = 25_000;
const TRUNCATION_HINT_WITH_CURSOR =
  "Result truncated to fit the MCP response limit. Narrow filters or repeat with a smaller limit.";
const TRUNCATION_HINT_WITHOUT_CURSOR =
  "Result truncated to fit the MCP response limit. Narrow filters to retrieve fewer rows.";
const CURSOR_KEYS = ["nextCursor", "nextAfterId"] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function holdsNextCursor(value: unknown): boolean {
  if (!isRecord(value)) return false;
  return CURSOR_KEYS.some(
    (key) => Object.hasOwn(value, key) || (isRecord(value.data) && Object.hasOwn(value.data, key)),
  );
}

function truncationMeta(value: unknown, returnedItems: number) {
  return {
    truncated: true,
    hasNextPage: true,
    returnedItems,
    hint: holdsNextCursor(value) ? TRUNCATION_HINT_WITH_CURSOR : TRUNCATION_HINT_WITHOUT_CURSOR,
  };
}

function unwrapSchema(schema: unknown): unknown {
  if (
    schema instanceof z.ZodOptional ||
    schema instanceof z.ZodNullable ||
    schema instanceof z.ZodDefault ||
    schema instanceof z.ZodReadonly ||
    schema instanceof z.ZodCatch
  ) {
    return unwrapSchema(schema.unwrap());
  }
  if (schema instanceof z.ZodLazy) {
    return unwrapSchema(schema.def.getter());
  }
  if (schema instanceof z.ZodPipe) {
    return unwrapSchema(schema.def.in);
  }
  return schema;
}

function projectObjectFromUnion(
  value: Record<string, unknown>,
  options: readonly unknown[],
): Record<string, unknown> {
  const unwrappedOptions = options.map(unwrapSchema);
  for (const option of unwrappedOptions) {
    if (option instanceof z.ZodType && option.safeParse(value).success) {
      const projected = projectKnownKeys(value, option);
      return isRecord(projected) ? projected : {};
    }
  }
  const merged: Record<string, unknown> = {};
  for (const option of unwrappedOptions) {
    if (option instanceof z.ZodObject) {
      for (const [key, fieldSchema] of Object.entries(option.shape)) {
        if (Object.hasOwn(value, key) && !Object.hasOwn(merged, key)) {
          merged[key] = projectKnownKeys(value[key], fieldSchema);
        }
      }
    }
  }
  return merged;
}

function projectKnownKeys(value: unknown, schema: unknown): unknown {
  if (value === null || value === undefined) return value;
  const unwrapped = unwrapSchema(schema);
  if (unwrapped instanceof z.ZodObject) {
    if (!isRecord(value)) return value;
    const out: Record<string, unknown> = {};
    for (const [key, fieldSchema] of Object.entries(unwrapped.shape)) {
      if (Object.hasOwn(value, key)) {
        out[key] = projectKnownKeys(value[key], fieldSchema);
      }
    }
    return out;
  }
  if (unwrapped instanceof z.ZodArray) {
    return Array.isArray(value)
      ? value.map((item) => projectKnownKeys(item, unwrapped.element))
      : value;
  }
  if (unwrapped instanceof z.ZodTuple && Array.isArray(value)) {
    const items = unwrapped.def.items;
    return items.map((itemSchema, index) => projectKnownKeys(value[index], itemSchema));
  }
  if (unwrapped instanceof z.ZodRecord && isRecord(value)) {
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
      out[key] = projectKnownKeys(entry, unwrapped.def.valueType);
    }
    return out;
  }
  if (unwrapped instanceof z.ZodIntersection) {
    const left = projectKnownKeys(value, unwrapped.def.left);
    const right = projectKnownKeys(value, unwrapped.def.right);
    if (isRecord(left) && isRecord(right)) {
      return { ...left, ...right };
    }
    return left;
  }
  if (unwrapped instanceof z.ZodDiscriminatedUnion) {
    if (!isRecord(value)) return value;
    const discKey = unwrapped.def.discriminator;
    const discValue = value[discKey];
    for (const option of unwrapped.def.options) {
      const candidate = unwrapSchema(option);
      if (candidate instanceof z.ZodObject) {
        const discField = candidate.shape[discKey];
        if (discField instanceof z.ZodType && discField.safeParse(discValue).success) {
          return projectKnownKeys(value, candidate);
        }
      }
    }
    return {};
  }
  if (unwrapped instanceof z.ZodUnion) {
    if (!isRecord(value)) return value;
    return projectObjectFromUnion(value, unwrapped.def.options);
  }
  return value;
}

// Source: ADR 0011 D5 (parse against output schema; on failure keep only declared schema keys).
export function sanitizeOutput(value: unknown, outputSchema: z.ZodType | null): unknown {
  if (outputSchema === null) return value;
  const parsed = outputSchema.safeParse(value);
  if (parsed.success) return parsed.data;
  return projectKnownKeys(value, outputSchema);
}

function safeJsonLength(value: unknown): number | null {
  try {
    const serialized = JSON.stringify(value);
    return serialized === undefined ? 0 : serialized.length;
  } catch {
    return null;
  }
}

type NestedList = {
  readonly items: readonly unknown[];
  readonly key: string;
  readonly parent: Record<string, unknown>;
};

function clearedCursor(record: Record<string, unknown>) {
  const cleared: Record<string, null> = {};
  for (const key of CURSOR_KEYS) {
    if (Object.hasOwn(record, key)) cleared[key] = null;
  }
  return cleared;
}

function listsOf(parent: Record<string, unknown>): readonly NestedList[] {
  return Object.entries(parent).flatMap(([key, items]) =>
    Array.isArray(items) ? [{ items, key, parent }] : [],
  );
}

function largestList(envelope: Record<string, unknown>): NestedList | null {
  const inData = isRecord(envelope.data) ? listsOf(envelope.data) : [];
  const sizeOf = ({ items }: NestedList) => safeJsonLength(items) ?? Number.MAX_SAFE_INTEGER;
  return [...listsOf(envelope), ...inData].reduce<NestedList | null>(
    (largest, list) => (largest === null || sizeOf(list) > sizeOf(largest) ? list : largest),
    null,
  );
}

function fitPrefix<T>(
  items: readonly T[],
  build: (slice: readonly T[]) => unknown,
  maxChars: number,
): readonly T[] {
  let low = 0;
  let high = items.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    const len = safeJsonLength(build(items.slice(0, mid)));
    if (len !== null && len <= maxChars) {
      low = mid;
    } else {
      high = mid - 1;
    }
  }
  return items.slice(0, low);
}

const importPreview = z.looseObject({
  data: z.looseObject({
    rows: z.array(z.unknown()),
    invalid: z.array(z.unknown()),
    overlaps: z.array(z.unknown()).optional(),
  }),
});
const batchPreviews = z.array(z.looseObject({ preview: importPreview }));

function previewPrefix(preview: z.output<typeof importPreview>, length: number) {
  const { data } = preview;
  const rows = data.rows.slice(0, length);
  const lines = new Set(rows.filter(isRecord).map((row) => row.line));
  const overlaps = data.overlaps
    ?.slice(0, length)
    .filter((match) => isRecord(match) && lines.has(match.line));
  return {
    ...preview,
    data: {
      ...data,
      rows,
      invalid: data.invalid.slice(0, length),
      ...(overlaps && { overlaps }),
    },
  };
}

function fitBatchPreviews(value: Record<string, unknown>, maxChars: number) {
  const result = batchPreviews.safeParse(value.batches);
  if (!result.success || !result.data.length) return null;
  const batches = result.data;
  let longest: readonly unknown[] = [];
  for (const {
    preview: { data },
  } of batches) {
    for (const list of [data.rows, data.invalid, data.overlaps ?? []])
      if (list.length > longest.length) longest = list;
  }
  const meta = {
    ...(isRecord(value.meta) ? value.meta : {}),
    ...truncationMeta(value, batches.length),
  };
  const build = (prefix: readonly unknown[]) => ({
    ...value,
    batches: batches.map((batch) => ({
      ...batch,
      preview: previewPrefix(batch.preview, prefix.length),
    })),
    meta,
  });
  const empty = build([]);
  const length = safeJsonLength(empty);
  if (length === null || length > maxChars) {
    return truncateListResponse(
      {
        ...value,
        meta,
        batches: batches.map(({ preview: _preview, ...batch }) => batch),
      },
      maxChars,
    );
  }
  return build(fitPrefix(longest, build, maxChars));
}

function fitStandalonePreview(value: Record<string, unknown>, maxChars: number) {
  const result = importPreview.safeParse(value);
  if (!result.success) return null;
  const { data: preview } = result;
  const { rows, invalid, overlaps = [] } = preview.data;
  const longest = [rows, invalid, overlaps].reduce((a, b) => (a.length >= b.length ? a : b));
  const existingMeta = isRecord(value.meta) ? value.meta : {};
  const build = (prefix: readonly unknown[]) => {
    const fitted = previewPrefix(preview, prefix.length);
    const returned =
      fitted.data.rows.length + fitted.data.invalid.length + (fitted.data.overlaps?.length ?? 0);
    return { ...fitted, meta: { ...existingMeta, ...truncationMeta(value, returned) } };
  };
  const length = safeJsonLength(build([]));
  if (length === null || length > maxChars) return emptyTruncatedEnvelope();
  return build(fitPrefix(longest, build, maxChars));
}

function emptyTruncatedEnvelope() {
  return { items: [], meta: truncationMeta(undefined, 0) };
}

function emptyTruncatedPage(value: Record<string, unknown>, list: NestedList, maxChars: number) {
  if (!holdsNextCursor(value)) return emptyTruncatedEnvelope();

  const meta = truncationMeta(value, 0);
  const empty = (key: string) => {
    const rows = { [key]: [], ...clearedCursor(list.parent) };
    return list.parent === value
      ? { ...rows, meta }
      : { ...clearedCursor(value), data: rows, meta };
  };
  const page = empty(list.key);
  const candidates: Record<string, unknown>[] = [page, empty("items")];
  if (value.state === "ready") candidates.unshift({ ...page, state: value.state });
  if (value.state === "partial") {
    candidates.unshift({ ...page, state: value.state, reason: value.reason });
  }
  for (const candidate of candidates) {
    const length = safeJsonLength(candidate);
    if (length !== null && length <= maxChars) return candidate;
  }
  return emptyTruncatedEnvelope();
}

// Source: ADR 0011 D5 (drop trailing list items until JSON fits 25,000 characters).
export function truncateListResponse(
  value: unknown,
  maxChars: number = MAX_LIST_RESPONSE_CHARS,
): unknown {
  const initialLength = safeJsonLength(value);
  if (initialLength !== null && initialLength <= maxChars) return value;
  if (Array.isArray(value)) {
    const build = (slice: readonly unknown[]) => ({
      items: slice,
      meta: truncationMeta(value, slice.length),
    });
    const fitted = build(fitPrefix(value, build, maxChars));
    const fittedLen = safeJsonLength(fitted);
    return fittedLen !== null && fittedLen <= maxChars ? fitted : emptyTruncatedEnvelope();
  }
  if (isRecord(value)) {
    const batches = fitBatchPreviews(value, maxChars);
    if (batches) return batches;
    const preview = fitStandalonePreview(value, maxChars);
    if (preview) return preview;
    const list = largestList(value);
    if (list === null) return emptyTruncatedEnvelope();
    const existingMeta = isRecord(value.meta) ? value.meta : {};
    const page = { ...list.parent, ...clearedCursor(list.parent) };
    const build = (slice: readonly unknown[]) => {
      const rows = { ...page, [list.key]: slice };
      return {
        ...(list.parent === value ? rows : { ...value, ...clearedCursor(value), data: rows }),
        meta: { ...existingMeta, ...truncationMeta(value, slice.length) },
      };
    };
    const emptyLen = safeJsonLength(build([]));
    if (emptyLen === null || emptyLen > maxChars) {
      return emptyTruncatedPage(value, list, maxChars);
    }
    return build(fitPrefix(list.items, build, maxChars));
  }
  return emptyTruncatedEnvelope();
}
