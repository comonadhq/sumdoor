import { z } from "zod";

// Source: ADR 0011 D5.
export const MAX_LIST_RESPONSE_CHARS = 25_000;
const TRUNCATION_HINT_WITH_CURSOR =
  "Result truncated to fit the MCP response limit. Narrow filters or repeat with a smaller limit.";
const TRUNCATION_HINT_WITHOUT_CURSOR =
  "Result truncated to fit the MCP response limit. Narrow filters to retrieve fewer rows.";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function holdsNextCursor(value: unknown): boolean {
  if (!isRecord(value)) return false;
  if (Object.hasOwn(value, "nextCursor")) return true;
  return isRecord(value.data) && Object.hasOwn(value.data, "nextCursor");
}

function truncationHint(value: unknown): string {
  return holdsNextCursor(value) ? TRUNCATION_HINT_WITH_CURSOR : TRUNCATION_HINT_WITHOUT_CURSOR;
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
  readonly withItems: (items: readonly unknown[]) => Record<string, unknown>;
};

function clearCursor(record: Record<string, unknown>): Record<string, unknown> {
  return Object.hasOwn(record, "nextCursor") ? { ...record, nextCursor: null } : record;
}

function listsOf(record: Record<string, unknown>): readonly NestedList[] {
  const cleared = clearCursor(record);
  return Object.entries(record).flatMap(([key, entry]) =>
    Array.isArray(entry)
      ? [{ items: entry, withItems: (items) => ({ ...cleared, [key]: items }) }]
      : [],
  );
}

function largestList(envelope: Record<string, unknown>): NestedList | null {
  const { data } = envelope;
  const clearedEnvelope = clearCursor(envelope);
  const inData = isRecord(data)
    ? listsOf(data).map(({ items, withItems }) => ({
        items,
        withItems: (kept: readonly unknown[]) => ({
          ...clearedEnvelope,
          data: withItems(kept),
        }),
      }))
    : [];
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

function emptyTruncatedEnvelope() {
  return {
    items: [],
    meta: {
      truncated: true,
      hasNextPage: true,
      returnedItems: 0,
      hint: TRUNCATION_HINT_WITHOUT_CURSOR,
    },
  };
}

// Source: ADR 0011 D5 (drop trailing list items until JSON fits 25,000 characters).
export function truncateListResponse(
  value: unknown,
  maxChars: number = MAX_LIST_RESPONSE_CHARS,
): unknown {
  const initialLength = safeJsonLength(value);
  if (initialLength !== null && initialLength <= maxChars) return value;
  if (Array.isArray(value)) {
    const hint = truncationHint(value);
    const build = (slice: readonly unknown[]) => ({
      items: slice,
      meta: {
        truncated: true,
        hasNextPage: true,
        returnedItems: slice.length,
        hint,
      },
    });
    const fitted = build(fitPrefix(value, build, maxChars));
    const fittedLen = safeJsonLength(fitted);
    return fittedLen !== null && fittedLen <= maxChars ? fitted : emptyTruncatedEnvelope();
  }
  if (isRecord(value)) {
    const list = largestList(value);
    if (list === null) return emptyTruncatedEnvelope();
    const existingMeta = isRecord(value.meta) ? value.meta : {};
    const hint = truncationHint(value);
    const build = (slice: readonly unknown[]) => ({
      ...list.withItems(slice),
      meta: {
        ...existingMeta,
        truncated: true,
        hasNextPage: true,
        returnedItems: slice.length,
        hint,
      },
    });
    const emptyLen = safeJsonLength(build([]));
    if (emptyLen === null || emptyLen > maxChars) {
      return emptyTruncatedEnvelope();
    }
    return build(fitPrefix(list.items, build, maxChars));
  }
  return emptyTruncatedEnvelope();
}
