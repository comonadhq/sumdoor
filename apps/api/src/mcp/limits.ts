import { z } from "zod";

// Source: ADR 0011 D5.
export const MAX_LIST_RESPONSE_CHARS = 25_000;
const TRUNCATION_HINT =
  "Result truncated to fit the MCP response limit. Narrow filters or follow the pagination cursor.";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function unwrapSchema(schema: unknown): unknown {
  if (
    schema instanceof z.ZodOptional ||
    schema instanceof z.ZodNullable ||
    schema instanceof z.ZodDefault
  ) {
    return unwrapSchema(schema.unwrap());
  }
  return schema;
}

function projectKnownKeys(value: unknown, schema: unknown): unknown {
  if (value === null || value === undefined) return value;
  const unwrapped = unwrapSchema(schema);
  if (unwrapped instanceof z.ZodObject && isRecord(value)) {
    const out: Record<string, unknown> = {};
    for (const [key, fieldSchema] of Object.entries(unwrapped.shape)) {
      if (Object.hasOwn(value, key)) {
        out[key] = projectKnownKeys(value[key], fieldSchema);
      }
    }
    return out;
  }
  if (unwrapped instanceof z.ZodArray && Array.isArray(value)) {
    return value.map((item) => projectKnownKeys(item, unwrapped.element));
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

function primaryArrayKey(record: Record<string, unknown>): string | null {
  if (Array.isArray(record.items)) return "items";
  let bestKey: string | null = null;
  let bestLength = -1;
  for (const [key, entry] of Object.entries(record)) {
    if (Array.isArray(entry) && entry.length > bestLength) {
      bestKey = key;
      bestLength = entry.length;
    }
  }
  return bestKey;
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
    if (JSON.stringify(build(items.slice(0, mid))).length <= maxChars) {
      low = mid;
    } else {
      high = mid - 1;
    }
  }
  return items.slice(0, low);
}

// Source: ADR 0011 D5 (drop trailing list items until JSON fits 25,000 characters).
export function truncateListResponse(
  value: unknown,
  maxChars: number = MAX_LIST_RESPONSE_CHARS,
): unknown {
  if (JSON.stringify(value).length <= maxChars) return value;
  if (Array.isArray(value)) {
    const build = (slice: readonly unknown[]) => ({
      items: slice,
      meta: {
        truncated: true,
        hasNextPage: true,
        returnedItems: slice.length,
        hint: TRUNCATION_HINT,
      },
    });
    return build(fitPrefix(value, build, maxChars));
  }
  if (isRecord(value)) {
    const key = primaryArrayKey(value);
    if (key === null) return value;
    const list = value[key];
    if (!Array.isArray(list)) return value;
    const existingMeta = isRecord(value.meta) ? value.meta : {};
    const build = (slice: readonly unknown[]) => ({
      ...value,
      [key]: slice,
      meta: {
        ...existingMeta,
        truncated: true,
        hasNextPage: true,
        returnedItems: slice.length,
        hint: TRUNCATION_HINT,
      },
    });
    return build(fitPrefix(list, build, maxChars));
  }
  return value;
}
