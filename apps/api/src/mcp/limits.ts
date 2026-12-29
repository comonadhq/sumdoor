import { minorUnitsFromDriver } from "@sumdoor/db/types";
import { sankeyResponseBodies } from "@sumdoor/mcp";
import { z } from "zod";

import { doorError } from "../api/errors";
import { FLOW_READ, reportDimensionIds } from "../services/insights/read-contracts";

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

type Graph = Extract<z.output<typeof FLOW_READ>, { state: "ready" }>["data"];
type Edge = Omit<Graph["links"][number], "drill"> & { drill?: string };
type Projection = Omit<Graph, "links"> & { links: Edge[] };

function visibleDimensions(nodes: Graph["nodes"], data: Projection) {
  const { categoryIds, merchantIds } = reportDimensionIds(nodes);
  return {
    categories: data.categories.filter(({ id }) => categoryIds.has(id)),
    merchants: data.merchants.filter(({ id }) => merchantIds.has(id)),
  };
}

function tailGroups(graph: Projection, column: "merchant" | "category") {
  const targets = new Set(
    graph.nodes.filter((node) => node.column === column).map((node) => node.id),
  );
  const groups = new Map<string, Edge[]>();
  for (const edge of graph.links) {
    if (!targets.has(edge.target)) continue;
    const group = groups.get(edge.source) ?? [];
    group.push(edge);
    groups.set(edge.source, group);
  }
  for (const group of groups.values()) {
    group.sort(
      (a, b) =>
        Number(a.target.endsWith(":other")) - Number(b.target.endsWith(":other")) ||
        b.amountMinor - a.amountMinor ||
        a.target.localeCompare(b.target),
    );
  }
  return groups;
}

function foldTails(
  graph: Projection,
  groups: Map<string, Edge[]>,
  column: "merchant" | "category",
  retain: number,
): Projection {
  const hidden = new Set<string>();
  const other: Graph["nodes"] = [];
  const combined: Edge[] = [];
  for (const [source, group] of groups) {
    if (group.length <= retain) continue;
    let amount = 0n;
    for (const edge of group.slice(retain)) {
      hidden.add(edge.target);
      amount += BigInt(edge.amountMinor);
    }
    const id = column + source.slice(source.indexOf(":")) + ":other";
    const amountMinor = minorUnitsFromDriver(amount);
    other.push({ id, column, amountMinor });
    combined.push({ source, target: id, amountMinor });
  }
  if (column === "category") {
    for (const edge of graph.links) if (hidden.has(edge.source)) hidden.add(edge.target);
  }
  const nodes = graph.nodes.filter((node) => !hidden.has(node.id)).concat(other);
  const links = graph.links.filter((edge) => !hidden.has(edge.target)).concat(combined);
  return { ...graph, nodes, links, ...visibleDimensions(nodes, graph) };
}

function fitsFlow(value: unknown, maxChars: number, id: string | number) {
  const text = JSON.stringify(value);
  if (text.length > maxChars) return false;
  const maxBytes = Math.min(maxChars, MAX_LIST_RESPONSE_CHARS);
  for (const wire of sankeyResponseBodies(text, id)) {
    const fits = wire.length <= maxChars && Buffer.byteLength(wire) <= maxBytes;
    if (!fits) return false;
  }
  return true;
}

export function boundSankey(
  value: unknown,
  rpcId: string | number = 0,
  maxChars = MAX_LIST_RESPONSE_CHARS,
) {
  if (fitsFlow(value, maxChars, rpcId)) return value;
  const read = FLOW_READ.parse(value);
  if (read.state !== "ready" && read.state !== "partial")
    throw doorError({ code: "BAD_REQUEST", reason: "report_too_large" });
  const result = (data: Projection) => ({ ...read, data, meta: { truncated: true } });
  let graph: Projection = read.data;
  for (const column of ["merchant", "category"] as const) {
    const groups = tailGroups(graph, column);
    if (!groups.size) continue;
    const smallest = foldTails(graph, groups, column, 0);
    if (!fitsFlow(result(smallest), maxChars, rpcId)) {
      graph = smallest;
      continue;
    }
    let low = 0;
    let high = 0;
    for (const group of groups.values()) high = Math.max(high, group.length);
    let best = smallest;
    while (low + 1 < high) {
      const mid = Math.floor((low + high) / 2);
      const candidate = foldTails(graph, groups, column, mid);
      if (fitsFlow(result(candidate), maxChars, rpcId)) {
        low = mid;
        best = candidate;
      } else high = mid;
    }
    return result(best);
  }
  const nodes = graph.nodes.filter((node) => node.column === "source" || node.column === "band");
  const bands = new Set(nodes.filter((node) => node.column === "band").map((node) => node.id));
  const links = graph.links.filter((edge) => bands.has(edge.target));
  const summary = result({ ...graph, nodes, links, categories: [], merchants: [] });
  if (fitsFlow(summary, maxChars, rpcId)) return summary;
  throw doorError({ code: "BAD_REQUEST", reason: "report_too_large" });
}

// Source: ADR 0011 D5 (drop trailing list items until JSON fits 25,000 characters).
export function truncateListResponse(
  value: unknown,
  maxChars: number = MAX_LIST_RESPONSE_CHARS,
): unknown {
  if (
    isRecord(value) &&
    isRecord(value.data) &&
    Array.isArray(value.data.nodes) &&
    Array.isArray(value.data.links)
  )
    return boundSankey(value, undefined, maxChars);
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
