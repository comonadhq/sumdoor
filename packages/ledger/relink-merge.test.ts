import { expect, test } from "bun:test";

import { assignOverlaps } from "./src/candidates";

function pair(
  loserId: string,
  canonicalId: string,
  daysApart: number,
  descriptorSimilarity: number,
) {
  return {
    loserId,
    canonicalId,
    tier: descriptorSimilarity === 1 ? 4 : 5,
    evidence: { daysApart, descriptorSimilarity },
  } as const;
}

test("I4b_relink_no_duplicates [control:S10-RELINK] choose the best unused pair across the whole batch", () => {
  const rows = [
    pair("old1", "new1", 0, 0.9),
    pair("old1", "new2", 1, 1),
    pair("old2", "new2", 0, 0.85),
    pair("old2", "new1", 1, 0.8),
    pair("old3", "new3", 0, 0.79999),
    pair("old4", "new4", 2, 1),
    pair("old5", "new5", 1, 1),
    pair("old5", "new6", 1, 1),
  ];
  const expected = [
    { loserId: "old1", canonicalId: "new2" },
    { loserId: "old5", canonicalId: "new5" },
    { loserId: "old2", canonicalId: "new1" },
  ];
  expect(assignOverlaps("relink", rows)).toEqual(expected);
  expect(assignOverlaps("relink", [...rows, ...rows].reverse())).toEqual(expected);
});

test("I18_csv_overlap_links [control:S10-CSV] link each tier 4 fingerprint once through day three", () => {
  const rows = [
    pair("csv", "bank", 3, 1),
    pair("csv", "other", 3, 1),
    pair("late", "far", 4, 1),
    { ...pair("different", "fuzzy", 0, 1), tier: 5 as const },
  ];
  expect(assignOverlaps("csv", rows)).toEqual([{ loserId: "csv", canonicalId: "bank" }]);
  expect(assignOverlaps("csv", [...rows].reverse())).toEqual([
    { loserId: "csv", canonicalId: "bank" },
  ]);
});
