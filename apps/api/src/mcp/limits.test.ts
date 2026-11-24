import { describe, expect, test } from "bun:test";
import { z } from "zod";
import { MAX_LIST_RESPONSE_CHARS, sanitizeOutput, truncateListResponse } from "./limits";
import { resolveNameOrId } from "./resolvers";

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
  });

  test("sanitizeOutput strips undeclared fields both on parse success and on fallback projection", () => {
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
  });

  test("resolveNameOrId resolves Space UUIDs and case-insensitive names and refuses unknowns with available names", () => {
    const rows = [
      { id: "00000000-0000-4000-8000-000000000001", name: "Monzo Current" },
      { id: "00000000-0000-4000-8000-000000000002", name: "Amex GBP" },
    ];

    expect(resolveNameOrId("00000000-0000-4000-8000-000000000002", rows, "Account")).toBe(
      "00000000-0000-4000-8000-000000000002",
    );
    expect(resolveNameOrId("  monzo current ", rows, "Account")).toBe(
      "00000000-0000-4000-8000-000000000001",
    );

    expect(() =>
      resolveNameOrId("00000000-0000-4000-8000-000000000099", rows, "Account"),
    ).toThrow();
    expect(() => resolveNameOrId("Barclays", rows, "Account")).toThrow();
  });
});
