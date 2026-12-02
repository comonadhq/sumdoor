import { describe, expect, test } from "bun:test";

import { computeColumnScrollTarget } from "./use-table-scroll";

describe("computeColumnScrollTarget [control:table-scroll]", () => {
  test("steps horizontally one column width at a time in both directions", () => {
    const widths = [160, 150, 136, 168];
    expect(computeColumnScrollTarget(0, widths, "right", 420)).toBe(160);
    expect(computeColumnScrollTarget(160, widths, "right", 420)).toBe(310);
    expect(computeColumnScrollTarget(310, widths, "right", 420)).toBe(420);
    expect(computeColumnScrollTarget(420, widths, "left", 420)).toBe(310);
    expect(computeColumnScrollTarget(310, widths, "left", 420)).toBe(160);
    expect(computeColumnScrollTarget(160, widths, "left", 420)).toBe(0);
  });
});
