import { expect, test } from "bun:test";

import { type MergeRow, planMerge } from "./index";

function row(id: string, fields: Partial<MergeRow> = {}): MergeRow {
  return {
    id,
    spaceId: "space",
    accountId: "account",
    amountMinor: -100,
    currency: "EUR",
    status: "posted",
    synthetic: false,
    splitsStale: false,
    bookedDate: "2026-10-02",
    authorizedDate: null,
    providerMerchantId: null,
    effectiveDate: "2026-10-02",
    source: "manual",
    rawDescription: id,
    providerTxnId: null,
    providerBankRef: null,
    pendingProviderId: null,
    notes: null,
    categoryId: null,
    flowTypeOverride: null,
    displayName: null,
    counterpartyName: null,
    reconciledAt: null,
    transferId: null,
    recurringSeriesId: null,
    feeOf: null,
    kind: "standard",
    flowType: "uncategorised",
    merchantId: null,
    merchantSource: null,
    merchantConfidence: null,
    countryCode: null,
    countrySource: null,
    countryConfidence: null,
    baseCurrency: null,
    baseAmountMinor: null,
    fxRate: null,
    fxRateDate: null,
    lockedFields: [],
    tags: [],
    attachments: [],
    splits: [],
    ...fields,
  };
}
const bank = row("bank", {
  source: "provider",
  providerTxnId: "p",
  providerBankRef: "ref",
  categoryId: "auto",
});
const csv = row("csv", {
  source: "csv",
  bookedDate: "2026-10-01",
  categoryId: "edit",
  lockedFields: ["category_id"],
});
test("[control:B21-PLAN] I20_merge_precedence selects the Provider and carries a locked Category in either order", () => {
  const plan = planMerge(bank, csv, csv.id);
  expect(plan).toMatchObject({
    kind: "merge",
    canonicalId: bank.id,
    loserId: csv.id,
    survivingFields: {
      bookedDate: "2026-10-02",
      rawDescription: "bank",
      providerTxnId: "p",
      providerBankRef: "ref",
      categoryId: "edit",
      lockedFields: ["category_id"],
    },
    loserValues: { rawDescription: "csv", bookedDate: "2026-10-01" },
  });
  expect(planMerge(csv, bank, csv.id)).toEqual(plan);
});

const parts = [
  {
    id: "part",
    amountMinor: -100,
    currency: "EUR",
    categoryId: "first",
    note: null,
    flowType: null,
  },
];
test("I20_merge_precedence follows the successor, then choice. A tie retains the survivor's edit and both values", () => {
  const older = row("older", {
    source: "provider",
    connectionId: "old",
    notes: "old note",
    lockedFields: ["notes", "display_name"],
    displayName: "my edit",
    flowTypeOverride: "income",
    tags: ["z", "a", "a"],
    attachments: ["one"],
    splits: parts,
    recurringSeriesId: "series",
  });
  const newer = row("newer", {
    source: "provider",
    connectionId: "new",
    supersedesConnectionId: "old",
    notes: "new note",
    lockedFields: ["notes"],
    displayName: "given",
    tags: ["b", "a"],
    attachments: ["two"],
  });
  const result = planMerge(older, newer, older.id);
  expect(result).toMatchObject({
    kind: "merge",
    canonicalId: newer.id,
    survivingFields: {
      notes: "new note",
      displayName: "my edit",
      lockedFields: ["display_name", "notes"],
      flowTypeOverride: "income",
      tags: ["a", "b", "z"],
      attachments: ["one", "two"],
      splits: parts,
      recurringSeriesId: "series",
    },
    conflicts: expect.arrayContaining([
      { field: "notes", survivor: "new note", loser: "old note", winner: "survivor" },
      { field: "displayName", survivor: "given", loser: "my edit", winner: "loser" },
    ]),
  });
  expect(planMerge(older, { ...newer, supersedesConnectionId: null }, older.id)).toMatchObject({
    canonicalId: older.id,
  });
  expect(older.tags).toEqual(["z", "a", "a"]);
});
test("[control:B21-SUM] I1_splits_sum_to_parent keeps one complete set, even with exact cancelling values", () => {
  const huge = Number.MAX_SAFE_INTEGER;
  const splits = [-huge, -100, huge].map((amountMinor, i) => ({
    ...parts[0],
    id: String(i),
    currency: "EUR",
    categoryId: null,
    note: null,
    flowType: null,
    amountMinor,
  }));
  const a = row("a", { splits, categoryId: null, lockedFields: ["category_id"] });
  const b = row("b", {
    splits: parts,
    categoryId: "fallback",
    notes: "note",
    transferId: "leg",
    kind: "transfer",
  });
  expect(planMerge(a, b, a.id)).toMatchObject({
    survivingFields: {
      splits,
      categoryId: null,
      transferId: "leg",
      notes: "note",
      kind: "transfer",
    },
    loserValues: { splits: parts },
    conflicts: expect.arrayContaining([
      expect.objectContaining({ field: "splits", winner: "survivor" }),
    ]),
  });
});
test.each([
  { id: bank.id },
  { accountId: "else" },
  { spaceId: "other" },
  { currency: "GBP" },
  { amountMinor: -99 },
  { amountMinor: null },
  { synthetic: true },
  { status: "pending" },
  { held: true },
  { mergedIntoId: bank.id },
  { removedAt: "removed" },
  { supersededById: bank.id },
  { splitsStale: true },
  { bookedDate: "2026-02-30" },
  { splits: parts.map((part) => ({ ...part, amountMinor: -99 })) },
  { splits: parts.map((part) => ({ ...part, currency: "GBP" })) },
] satisfies Partial<MergeRow>[])("I14_no_resurrection refuses invalid inputs %p", (patch) => {
  expect(planMerge(bank, row("other", patch), bank.id).kind).toBe("refusal");
});
test("refuses an unrelated choice, different series, incompatible fees and conflicting legs", () => {
  expect(planMerge(bank, csv, "unknown").kind).toBe("refusal");
  for (const [a, b] of [
    [{ transferId: "a" }, { transferId: "b" }],
    [{ recurringSeriesId: "a" }, { recurringSeriesId: "b" }],
    [{ feeOf: "p" }, { transferId: "q" }],
  ] satisfies [Partial<MergeRow>, Partial<MergeRow>][])
    expect(planMerge(row("a", a), row("b", b), "a").kind).toBe("refusal");
});

test("a locked authorisation date moves with its edit while the Provider keeps the booked date and IDs", () => {
  const provider = { ...bank, providerMerchantId: "bank-store" };
  const change = { ...csv, authorizedDate: "2026-09-30", lockedFields: ["authorized_date"] };
  expect(planMerge(provider, change, csv.id)).toMatchObject({
    survivingFields: {
      authorizedDate: "2026-09-30",
      bookedDate: bank.bookedDate,
      providerMerchantId: "bank-store",
    },
    conflicts: expect.arrayContaining([
      expect.objectContaining({ field: "authorizedDate", winner: "loser" }),
    ]),
  });
});

test("equal Splits with different property order produce no merge conflict", () => {
  const other = parts.map(({ id, ...part }) => ({ ...part, id }));
  const result = planMerge(row("a", { splits: parts }), row("b", { splits: other }), "a");
  if (result.kind !== "merge") throw new Error("Missing plan");
  expect(result.conflicts.map(({ field }) => field)).toEqual(["rawDescription"]);
});

test.each([false, true])(
  "a Merchant edit respects the survivor's display name lock (%s)",
  (locked) => {
    const keep = row("keep", {
      merchantId: "old",
      displayName: "Old name",
      lockedFields: locked ? ["display_name"] : [],
    });
    const other = row("other", {
      merchantId: "new",
      displayName: "New name",
      lockedFields: ["merchant_id", "merchant_source", "merchant_confidence"],
    });
    expect(planMerge(keep, other, keep.id)).toMatchObject({
      survivingFields: { merchantId: "new", displayName: locked ? "Old name" : "New name" },
    });
  },
);
