import { describe, expect, test } from "bun:test";

import { z } from "zod";

import { MAX_LIST_RESPONSE_CHARS, sanitizeOutput, truncateListResponse } from "./limits";
import { resolveNameOrId } from "./resolvers";

const EXPECTED_TRUNCATION_HINT =
  "Result truncated to fit the MCP response limit. Narrow filters or repeat with a smaller limit.";
const EXPECTED_UNPAGED_TRUNCATION_HINT =
  "Result truncated to fit the MCP response limit. Narrow filters to retrieve fewer rows.";

const EMPTY_PAGE_META = {
  truncated: true,
  hasNextPage: true,
  returnedItems: 0,
  hint: EXPECTED_TRUNCATION_HINT,
};

function oversizedItems() {
  return Array.from({ length: 400 }, (_, index) => ({
    id: `tx-${index}`,
    description: "x".repeat(120),
  }));
}

function pageWithSerializedLength(length: number) {
  const nextCursor = "cursor-keep";
  const emptyPad = { items: [{ id: "tx-1", pad: "" }], nextCursor };
  const padLength = length - JSON.stringify(emptyPad).length;
  return { items: [{ id: "tx-1", pad: "x".repeat(padLength) }], nextCursor };
}

describe("MCP limits, output sanitization, and resolvers (ADR 0011 D5) [control:MCP-limits]", () => {
  test("truncateListResponse leaves small payloads untouched and truncates oversized lists under 25,000 chars", () => {
    const small = { items: [{ id: "1", note: "coffee" }] };
    expect(truncateListResponse(small)).toEqual(small);

    const large = {
      items: Array.from({ length: 400 }, (_, index) => ({
        id: `tx-${index}`,
        description: "x".repeat(120),
      })),
    };
    const truncated = truncateListResponse(large);
    const serialized = JSON.stringify(truncated);
    expect(serialized.length).toBeLessThanOrEqual(MAX_LIST_RESPONSE_CHARS);
    const parsed = z
      .object({
        items: z.array(z.object({ id: z.string() })),
        meta: z.object({
          truncated: z.literal(true),
          hasNextPage: z.literal(true),
          returnedItems: z.number().int().positive(),
          hint: z.string().min(1),
        }),
      })
      .parse(truncated);
    expect(parsed.items.length).toBe(parsed.meta.returnedItems);
    expect(parsed.items.length).toBeLessThan(400);

    const siblingHuge = truncateListResponse({
      items: [{ id: "1" }],
      summary: "y".repeat(30_000),
    });
    expect(JSON.stringify(siblingHuge).length).toBeLessThanOrEqual(MAX_LIST_RESPONSE_CHARS);
    expect(siblingHuge).not.toHaveProperty("nextCursor");

    const secondaryArrayHuge = truncateListResponse({
      items: [],
      rows: Array.from({ length: 400 }, (_, i) => ({ id: `r-${i}`, note: "z".repeat(120) })),
    });
    expect(JSON.stringify(secondaryArrayHuge).length).toBeLessThanOrEqual(MAX_LIST_RESPONSE_CHARS);

    expect(truncateListResponse(undefined)).toBeUndefined();
    expect(JSON.stringify(truncateListResponse("a".repeat(30_000))).length).toBeLessThanOrEqual(
      MAX_LIST_RESPONSE_CHARS,
    );
  });

  test("truncateListResponse clears top-level nextCursor and asks for a smaller limit when trimming a page", () => {
    const smallPage = {
      items: [{ id: "tx-1", description: "coffee" }],
      nextCursor: "cursor-page-2",
    };
    expect(truncateListResponse(smallPage)).toEqual(smallPage);

    const items = oversizedItems();
    const page = { items, nextCursor: "cursor-page-2" };

    const truncated = z
      .strictObject({
        items: z.array(z.strictObject({ id: z.string(), description: z.string() })),
        nextCursor: z.null(),
        meta: z.strictObject({
          truncated: z.literal(true),
          hasNextPage: z.literal(true),
          returnedItems: z.int().min(1).max(399),
          hint: z.literal(EXPECTED_TRUNCATION_HINT),
        }),
      })
      .parse(truncateListResponse(page));

    const kept = truncated.meta.returnedItems;
    expect(truncated.items).toEqual(items.slice(0, kept));
    expect(JSON.stringify(truncated).length).toBeLessThanOrEqual(MAX_LIST_RESPONSE_CHARS);
    expect(
      JSON.stringify({ ...truncated, items: items.slice(0, kept + 1) }).length,
    ).toBeGreaterThan(MAX_LIST_RESPONSE_CHARS);
    expect(page.nextCursor).toBe("cursor-page-2");
  });

  test("truncateListResponse clears nextAfterId and asks for a smaller limit on a trimmed page", () => {
    const page = { items: oversizedItems(), nextAfterId: "last-id" };
    const meta = { truncated: true, hint: EXPECTED_TRUNCATION_HINT };
    expect(truncateListResponse(page)).toMatchObject({ nextAfterId: null, meta });
    expect(truncateListResponse({ data: page })).toMatchObject({
      data: { nextAfterId: null },
      meta,
    });
    expect(page.nextAfterId).toBe("last-id");
  });

  test("truncateListResponse keeps Read<T> payloads that fit and clears data.nextCursor when trimming a nested page", () => {
    const small = {
      state: "ready",
      data: {
        items: [{ id: "tx-1", description: "coffee" }],
        nextCursor: "cursor-page-2",
      },
    };
    expect(truncateListResponse(small)).toEqual(small);

    const items = oversizedItems();
    const oversized = {
      state: "ready",
      data: { items, nextCursor: "cursor-page-2" },
    };

    const truncated = z
      .strictObject({
        state: z.literal("ready"),
        data: z.strictObject({
          items: z.array(z.strictObject({ id: z.string(), description: z.string() })),
          nextCursor: z.null(),
        }),
        meta: z.strictObject({
          truncated: z.literal(true),
          hasNextPage: z.literal(true),
          returnedItems: z.int().min(1).max(399),
          hint: z.literal(EXPECTED_TRUNCATION_HINT),
        }),
      })
      .parse(truncateListResponse(oversized));

    const kept = truncated.meta.returnedItems;
    expect(truncated.data.items).toEqual(items.slice(0, kept));
    expect(JSON.stringify(truncated).length).toBeLessThanOrEqual(MAX_LIST_RESPONSE_CHARS);
    expect(
      JSON.stringify({
        ...truncated,
        data: { ...truncated.data, items: items.slice(0, kept + 1) },
      }).length,
    ).toBeGreaterThan(MAX_LIST_RESPONSE_CHARS);
    expect(oversized.data.nextCursor).toBe("cursor-page-2");
  });

  test("truncateListResponse clears top-level and nested nextCursor when trimming a nested data page", () => {
    const items = oversizedItems();
    const page = {
      nextCursor: "c",
      data: { items, nextCursor: "d" },
    };

    const truncated = z
      .strictObject({
        nextCursor: z.null(),
        data: z.strictObject({
          items: z.array(z.strictObject({ id: z.string(), description: z.string() })),
          nextCursor: z.null(),
        }),
        meta: z.strictObject({
          truncated: z.literal(true),
          hasNextPage: z.literal(true),
          returnedItems: z.int().min(1).max(399),
          hint: z.literal(EXPECTED_TRUNCATION_HINT),
        }),
      })
      .parse(truncateListResponse(page));

    const kept = truncated.meta.returnedItems;
    expect(truncated.data.items).toEqual(items.slice(0, kept));
    expect(JSON.stringify(truncated).length).toBeLessThanOrEqual(MAX_LIST_RESPONSE_CHARS);
    expect(page.nextCursor).toBe("c");
    expect(page.data.nextCursor).toBe("d");
  });

  test("truncateListResponse keeps top-level nextCursor null and asks for a smaller limit when trimming an oversized last page", () => {
    const items = oversizedItems();
    const lastPage = { items, nextCursor: null };

    const truncated = z
      .strictObject({
        items: z.array(z.strictObject({ id: z.string(), description: z.string() })),
        nextCursor: z.null(),
        meta: z.strictObject({
          truncated: z.literal(true),
          hasNextPage: z.literal(true),
          returnedItems: z.int().min(1).max(399),
          hint: z.literal(EXPECTED_TRUNCATION_HINT),
        }),
      })
      .parse(truncateListResponse(lastPage));

    expect(truncated.items).toEqual(items.slice(0, truncated.meta.returnedItems));
    expect(JSON.stringify(truncated).length).toBeLessThanOrEqual(MAX_LIST_RESPONSE_CHARS);
    expect(lastPage.nextCursor).toBeNull();
  });

  test("truncateListResponse keeps data.nextCursor null and signals a smaller limit when trimming an oversized last page", () => {
    const items = oversizedItems();
    const lastPage = {
      state: "ready",
      data: { items, nextCursor: null },
    };

    const truncated = z
      .strictObject({
        state: z.literal("ready"),
        data: z.strictObject({
          items: z.array(z.strictObject({ id: z.string(), description: z.string() })),
          nextCursor: z.null(),
        }),
        meta: z.strictObject({
          truncated: z.literal(true),
          hasNextPage: z.literal(true),
          returnedItems: z.int().min(1).max(399),
          hint: z.literal(EXPECTED_TRUNCATION_HINT),
        }),
      })
      .parse(truncateListResponse(lastPage));

    expect(truncated.data.items).toEqual(items.slice(0, truncated.meta.returnedItems));
    expect(JSON.stringify(truncated).length).toBeLessThanOrEqual(MAX_LIST_RESPONSE_CHARS);
  });

  for (const nested of [false, true]) {
    test(`truncateListResponse preserves a null nextCursor when even the empty ${nested ? "nested" : "top-level"} page is too large`, () => {
      const summary = "s".repeat(MAX_LIST_RESPONSE_CHARS);
      const page = { data: ["row"], nextCursor: "page-2", summary };
      const input = nested ? { state: "ready", data: page } : page;
      const truncated = truncateListResponse(input);
      const empty = { data: [], nextCursor: null };
      expect(truncated).toEqual({
        ...(nested ? { state: "ready", data: empty } : empty),
        meta: EMPTY_PAGE_META,
      });
      expect(JSON.stringify(truncated).length).toBeLessThanOrEqual(MAX_LIST_RESPONSE_CHARS);
      expect(page.nextCursor).toBe("page-2");
      expect(page.data).toEqual(["row"]);
    });
  }

  test("truncateListResponse keeps the partial state and both nextCursor keys when detail is too large", () => {
    const input = {
      state: "partial",
      reason: "history_shallow",
      detail: "d".repeat(MAX_LIST_RESPONSE_CHARS),
      nextCursor: "page-2",
      data: { accounts: ["row"], nextCursor: null },
    };
    expect(truncateListResponse(input)).toEqual({
      state: "partial",
      reason: "history_shallow",
      nextCursor: null,
      data: { accounts: [], nextCursor: null },
      meta: EMPTY_PAGE_META,
    });
  });

  test("truncateListResponse keeps nextCursor null even when the array key exceeds the limit", () => {
    const key = "k".repeat(MAX_LIST_RESPONSE_CHARS);
    const result = truncateListResponse({ [key]: ["row"], nextCursor: null });
    expect(JSON.stringify(result).length).toBeLessThanOrEqual(MAX_LIST_RESPONSE_CHARS);
    expect(result).toEqual({
      items: [],
      nextCursor: null,
      meta: EMPTY_PAGE_META,
    });
  });

  test("truncateListResponse counts null in place of an empty nextCursor when fitting rows", () => {
    const meta = { ...EMPTY_PAGE_META, returnedItems: 1 };
    const length = JSON.stringify({ rows: [""], nextCursor: "", meta }).length;
    const first = "x".repeat(MAX_LIST_RESPONSE_CHARS - length);
    const page = { rows: [first, "y".repeat(500)], nextCursor: "" };
    expect(truncateListResponse(page)).toEqual({
      rows: [],
      nextCursor: null,
      meta: EMPTY_PAGE_META,
    });
    expect(page.nextCursor).toBe("");
  });

  test("truncateListResponse shortens a non-cursor list inside data without adding nextCursor", () => {
    const valuations = Array.from({ length: 50 }, (_, index) => ({
      date: `2026-03-${index}`,
      value: { amountMinor: index, currency: "GBP" },
      kind: "reconciliation",
      note: "n".repeat(500),
    }));
    const answer = { state: "ready", data: { asOf: "2026-10-31", valuations } };

    const truncated = z
      .strictObject({
        state: z.literal("ready"),
        data: z.strictObject({ asOf: z.literal("2026-10-31"), valuations: z.array(z.unknown()) }),
        meta: z.strictObject({
          truncated: z.literal(true),
          hasNextPage: z.literal(true),
          returnedItems: z.int().min(1).max(49),
          hint: z.literal(EXPECTED_UNPAGED_TRUNCATION_HINT),
        }),
      })
      .parse(truncateListResponse(answer));

    const kept = truncated.meta.returnedItems;
    expect(truncated.data.valuations).toEqual(valuations.slice(0, kept));
    expect(JSON.stringify(truncated).length).toBeLessThanOrEqual(MAX_LIST_RESPONSE_CHARS);
    const oneMore = {
      ...truncated,
      data: { ...answer.data, valuations: valuations.slice(0, kept + 1) },
    };
    expect(JSON.stringify(oneMore).length).toBeGreaterThan(MAX_LIST_RESPONSE_CHARS);
  });

  test("truncateListResponse omits a limit argument from the hint when the truncated value has no nextCursor key", () => {
    const truncatedArray = z
      .object({
        items: z.array(z.unknown()),
        meta: z.object({
          truncated: z.literal(true),
          hint: z.string().min(1),
        }),
      })
      .parse(truncateListResponse(oversizedItems()));
    expect(truncatedArray.meta.hint).toBe(EXPECTED_UNPAGED_TRUNCATION_HINT);
    expect(truncatedArray.meta.hint).not.toContain("smaller limit");

    const valuations = Array.from({ length: 50 }, (_, index) => ({
      date: `2026-03-${index}`,
      value: { amountMinor: index, currency: "GBP" },
      kind: "reconciliation",
      note: "n".repeat(500),
    }));
    const truncatedObject = z
      .object({
        meta: z.object({ hint: z.string().min(1) }),
      })
      .parse(truncateListResponse({ state: "ready", data: { asOf: "2026-10-31", valuations } }));
    expect(truncatedObject.meta.hint).toBe(EXPECTED_UNPAGED_TRUNCATION_HINT);
    expect(truncatedObject.meta.hint).not.toContain("smaller limit");

    const empty = z
      .object({
        items: z.array(z.unknown()),
        meta: z.object({ hint: z.string().min(1) }),
      })
      .parse(truncateListResponse("a".repeat(30_000)));
    expect(empty.meta.hint).toBe(EXPECTED_UNPAGED_TRUNCATION_HINT);
    expect(empty.meta.hint).not.toContain("smaller limit");
  });

  test("truncateListResponse keeps a page whose JSON length equals maxChars and truncates one character over", () => {
    const maxChars = 250;
    const atLimit = pageWithSerializedLength(maxChars);
    expect(JSON.stringify(atLimit).length).toBe(maxChars);
    expect(truncateListResponse(atLimit, maxChars)).toEqual(atLimit);
    expect(atLimit.nextCursor).toBe("cursor-keep");

    const overLimit = pageWithSerializedLength(maxChars + 1);
    expect(JSON.stringify(overLimit).length).toBe(maxChars + 1);
    const truncated = z
      .strictObject({
        items: z.array(z.unknown()),
        nextCursor: z.null(),
        meta: z.strictObject({
          truncated: z.literal(true),
          hasNextPage: z.literal(true),
          returnedItems: z.int().min(0),
          hint: z.literal(EXPECTED_TRUNCATION_HINT),
        }),
      })
      .parse(truncateListResponse(overLimit, maxChars));
    expect(JSON.stringify(truncated).length).toBeLessThanOrEqual(maxChars);
    expect(overLimit.nextCursor).toBe("cursor-keep");
  });

  test("sanitizeOutput strips undeclared fields both on parse success and on fallback projection including unions, records, and readonly wrappers", () => {
    const schema = z.object({
      id: z.string(),
      nested: z.object({ label: z.string() }),
    });

    const validWithExtra = {
      id: "a1",
      secretColumn: "should-not-leak",
      nested: { label: "ok", internalToken: "hidden" },
    };
    expect(sanitizeOutput(validWithExtra, schema)).toEqual({
      id: "a1",
      nested: { label: "ok" },
    });

    const malformedWithExtra = {
      id: 123,
      secretColumn: "should-not-leak",
      nested: { label: "ok", internalToken: "hidden" },
    };
    expect(sanitizeOutput(malformedWithExtra, schema)).toEqual({
      id: 123,
      nested: { label: "ok" },
    });

    const discUnion = z.discriminatedUnion("kind", [
      z.object({ kind: z.literal("a"), count: z.number() }),
      z.object({ kind: z.literal("b"), name: z.string() }),
    ]);
    expect(sanitizeOutput({ kind: "a", count: "bad", secret: "leak" }, discUnion)).toEqual({
      kind: "a",
      count: "bad",
    });
    expect(sanitizeOutput({ kind: "unknown", secret: "leak" }, discUnion)).toEqual({});

    const readonlyRecord = z.record(z.string(), z.object({ amount: z.number() }).readonly());
    expect(sanitizeOutput({ gbp: { amount: "bad", hash: "secret" } }, readonlyRecord)).toEqual({
      gbp: { amount: "bad" },
    });
  });

  test("resolveNameOrId resolves Space UUIDs (case-insensitive) and names and refuses unknowns with available names", () => {
    const rows = [
      { id: "00000000-0000-4000-8000-000000000001", name: "Monzo Current" },
      { id: "00000000-0000-4000-8000-000000000002", name: "Amex GBP" },
    ];

    expect(resolveNameOrId("00000000-0000-4000-8000-000000000002", rows, "Account")).toBe(
      "00000000-0000-4000-8000-000000000002",
    );
    expect(
      resolveNameOrId("00000000-0000-4000-8000-000000000001".toUpperCase(), rows, "Account"),
    ).toBe("00000000-0000-4000-8000-000000000001");
    expect(resolveNameOrId("  monzo current ", rows, "Account")).toBe(
      "00000000-0000-4000-8000-000000000001",
    );

    expect(() =>
      resolveNameOrId("00000000-0000-4000-8000-000000000099", rows, "Account"),
    ).toThrow();
    expect(() => resolveNameOrId("Barclays", rows, "Account")).toThrow();
  });
});

test("multiple batches keep their metadata and trim both preview lists without changing the input", () => {
  const rows = oversizedItems();
  const batches = ["a", "b"].map((id) => ({
    id,
    accountId: id,
    currency: "EUR",
    preview: {
      state: "ready",
      data: { rows, invalid: rows, choices: ["signage"], duplicateCount: 5 },
    },
  }));
  const result = truncateListResponse({ batches });
  expect(JSON.stringify(result).length).toBeLessThanOrEqual(MAX_LIST_RESPONSE_CHARS);
  expect(result).toMatchObject({
    batches: batches.map(({ id }) => ({
      id,
      accountId: id,
      currency: "EUR",
      preview: {
        state: "ready",
        data: {
          choices: ["signage"],
          duplicateCount: 5,
          rows: expect.any(Array),
          invalid: expect.any(Array),
        },
      },
    })),
    meta: { truncated: true, returnedItems: 2 },
  });
  expect(rows).toHaveLength(400);
});

test("a standalone import preview keeps metadata and prefixes of both oversized lists", () => {
  const rows = Array.from({ length: 1000 }, (_, i) => ({
    line: i + 2,
    description: `Purchase ${i}`,
    amountMinor: -250,
  }));
  const invalid = rows.map(({ line }) => ({ line: line + rows.length, reason: "date_unreadable" }));
  const summary = {
    status: "completed",
    row_count: rows.length,
    invalid_row_count: invalid.length,
    mapping: { date: "Day", description: "Memo", amount: "Amount" },
    source: "caller",
    signage: "outflow_positive",
    choices: [],
    signageNeedsChoice: false,
    duplicateCount: 3,
    omitted: [{ reason: "currency_unknown", count: 2 }],
  };
  const meta = { requestId: "preview" };
  const result = truncateListResponse({
    state: "ready",
    data: { ...summary, rows, invalid },
    meta,
  });
  expect(JSON.stringify(result).length).toBeLessThanOrEqual(MAX_LIST_RESPONSE_CHARS);
  expect(result).toMatchObject({
    state: "ready",
    data: summary,
    meta: { ...meta, truncated: true },
  });
  const { data } = z
    .object({ data: z.object({ rows: z.array(z.unknown()), invalid: z.array(z.unknown()) }) })
    .parse(result);
  for (const key of ["rows", "invalid"] as const) {
    const kept = data[key];
    const original = key === "rows" ? rows : invalid;
    expect(kept.length).toBeGreaterThan(0);
    expect(kept.length).toBeLessThan(original.length);
    expect(kept).toEqual(original.slice(0, kept.length));
  }
  expect(result).toMatchObject({ meta: { returnedItems: data.rows.length + data.invalid.length } });
});

test("a standalone import preview falls back when its mapping alone exceeds the response limit", () => {
  const mapping = { date: "X".repeat(MAX_LIST_RESPONSE_CHARS) };
  const result = truncateListResponse({ state: "ready", data: { mapping, rows: [], invalid: [] } });
  expect(result).toMatchObject({ items: [], meta: { truncated: true, returnedItems: 0 } });
  expect(JSON.stringify(result).length).toBeLessThanOrEqual(MAX_LIST_RESPONSE_CHARS);
});

test("batch identities survive even when the mapping alone exceeds the response limit", () => {
  const identity = { id: "a", accountId: "b", currency: "EUR" };
  const preview = {
    data: { rows: [], invalid: [], mapping: { date: "X".repeat(MAX_LIST_RESPONSE_CHARS) } },
  };
  expect(truncateListResponse({ batches: [{ ...identity, preview }] })).toMatchObject({
    batches: [identity],
    meta: { truncated: true, returnedItems: 1 },
  });
});

test("oversized statement evidence stays with the returned lines and keeps the batch ID", () => {
  const id = crypto.randomUUID();
  const rows = Array.from({ length: 300 }, (_, index) => ({ line: index + 2 }));
  const overlaps = rows.slice(150).map(({ line }) => ({
    line,
    transactionId: crypto.randomUUID(),
    evidence: { daysApart: 2, sameAmount: true, descriptorSimilarity: 1 },
  }));
  const preview = { state: "ready", data: { rows, invalid: [], overlaps } };
  const result = truncateListResponse({ batches: [{ id, preview }] }, 1000);
  expect(JSON.stringify(result).length).toBeLessThanOrEqual(1000);
  expect(result).toMatchObject({
    meta: { truncated: true },
    batches: [{ id, preview: { data: { overlaps: [] } } }],
  });
  const standalone = truncateListResponse(
    {
      ...preview,
      data: {
        ...preview.data,
        rows: [{ line: 152 }],
        overlaps: overlaps.map((r) => ({ ...r, line: 152 })),
      },
    },
    1000,
  );
  expect(JSON.stringify(standalone).length).toBeLessThanOrEqual(1000);
  expect(standalone).toMatchObject({
    meta: { truncated: true },
    data: { rows: [{ line: 152 }], overlaps: expect.arrayContaining([overlaps[0]]) },
  });
});
