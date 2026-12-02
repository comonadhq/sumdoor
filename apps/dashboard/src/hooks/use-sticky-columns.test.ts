import { describe, expect, test } from "bun:test";

import { computeStickyOffsets } from "./use-sticky-columns";

describe("computeStickyOffsets [control:table-sticky]", () => {
  test("accumulates exact left pixel offsets for leading sticky columns and stops at first non-sticky column", () => {
    const layout = computeStickyOffsets([
      { id: "select", width: 44, sticky: true },
      { id: "date", width: 120, sticky: true },
      { id: "description", width: 240, sticky: true },
      { id: "account", width: 160, sticky: false },
      { id: "amount", width: 168, sticky: true },
    ]);

    expect(layout).toEqual({
      leftOffsets: {
        select: 0,
        date: 44,
        description: 164,
      },
      lastStickyId: "description",
    });
  });

  test("returns empty offsets and null lastStickyId when no leading column is sticky", () => {
    expect(computeStickyOffsets([{ id: "date", width: 120, sticky: false }])).toEqual({
      leftOffsets: {},
      lastStickyId: null,
    });
  });
});
