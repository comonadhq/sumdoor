import { expect, test } from "bun:test";

import { reviewSummary } from "../review";

test("[control:B21-COUNTS] counts include every source and only four kinds affect figures", () => {
  const createdAt = "2026-10-30T14:00:00.000Z";
  const oldestAt = "2026-10-20T00:00:00.000Z";
  const cards = [
    { kind: "transfer_pair", createdAt },
    { kind: "duplicate", createdAt },
    { kind: "needs_review", createdAt },
    { kind: "recurring_suggestion", createdAt: oldestAt },
    { kind: "receipt_match", createdAt },
    { kind: "splits_stale", createdAt },
    { kind: "duplicate", createdAt },
  ] as const;
  const summary = {
    total: 7,
    affectsFigures: 5,
    byKind: {
      duplicate: 2,
      transfer_pair: 1,
      needs_review: 1,
      splits_stale: 1,
      receipt_match: 1,
      recurring_suggestion: 1,
    },
    oldestAt,
  };
  expect(reviewSummary(cards)).toEqual(summary);
  expect(reviewSummary([...cards].reverse())).toEqual(summary);
  expect(reviewSummary([])).toMatchObject({ total: 0, affectsFigures: 0, oldestAt: null });
});
