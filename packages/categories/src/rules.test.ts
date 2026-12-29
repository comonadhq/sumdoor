import { expect, test } from "bun:test";

import { evaluateRule, matchesRule, type Rule, type RuleCandidate } from "./rules";

const row: RuleCandidate = {
  id: "fare",
  effectiveDate: "2026-01-02",
  accountId: "card",
  rawDescription: "TFL Fare",
  currency: "GBP",
  amountMinor: -200,
  status: "posted",
  kind: "standard",
  flowType: "uncategorised",
  flowTypeOverride: null,
  providerMode: null,
  providerCategory: null,
  categoryId: null,
  merchantId: null,
  merchantSource: null,
  displayName: null,
  tagIds: ["old"],
  lockedFields: [],
};
const rule: Rule = {
  id: "a",
  priority: 1,
  effectiveFrom: row.effectiveDate,
  active: true,
  conditions: {
    all: [
      { field: "description", op: "prefix", value: "tfl" },
      { field: "amountMinor", currency: "GBP", min: -200, max: -100 },
      { field: "tagId", values: ["old"] },
    ],
  },
  actions: { categoryId: "transport" },
};
const defaults = new Map([["transport", "discretionary_irregular" as const]]);

test("[control:B14-ORDER] first match wins on the Effective date even with a fully locked action", () => {
  const second = { ...rule, id: "b", actions: { displayName: "Fare" } };
  const locked = { ...row, lockedFields: ["category_id"] };
  expect(evaluateRule(second, [second, rule], [locked], defaults).skipped).toEqual([
    { id: "fare", reason: "earlier_rule" },
  ]);
  expect(evaluateRule(rule, [second, rule], [locked], defaults).skipped).toEqual([
    { id: "fare", reason: "locked" },
  ]);
  for (const earlier of [
    { ...rule, active: false },
    { ...rule, effectiveFrom: "2026-01-03" },
    { ...rule, priority: 2 },
  ]) {
    expect(evaluateRule(second, [earlier, second], [locked], defaults).affectedCount).toBe(1);
  }
  for (const patch of [
    { currency: "EUR" },
    { amountMinor: 0 },
    { amountMinor: null },
    { amountMinor: -201 },
    { tagIds: [] },
    { rawDescription: "Other TFL" },
  ]) {
    expect(matchesRule(rule, { ...row, ...patch })).toBe(false);
  }
});

test("[control:B14-PROTECTED] I5_locked_fields_survive with an independent action", () => {
  const requested = {
    ...rule,
    actions: {
      ...rule.actions,
      displayName: "Transit",
      merchantId: "fare",
      addTagIds: ["new"],
      removeTagIds: ["old"],
    },
  };
  for (const [lock, field] of [
    ["category_id", "categoryId"],
    ["display_name", "displayName"],
    ["merchant_id", "merchantId"],
    ["merchant_source", "merchantId"],
    ["merchant_confidence", "merchantId"],
    ["flow_type", "flowType"],
    ["flow_type_override", "flowType"],
    ["tags", "addTagIds"],
    ["tag_ids", "removeTagIds"],
  ] as const) {
    const result = evaluateRule(
      requested,
      [requested],
      [{ ...row, lockedFields: [lock] }],
      defaults,
    );
    expect(result.affectedCount).toBe(1);
    expect(result.changes[0]?.actions[field]).toBeUndefined();
  }
  const selected = { ...rule, actions: { flowType: "income" as const } };
  for (const candidate of [
    { ...row, flowTypeOverride: "essential_regular" as const },
    { ...row, kind: "transfer" as const },
    { ...row, status: "needs_review" },
  ]) {
    expect(evaluateRule(selected, [selected], [candidate], defaults).affectedCount).toBe(0);
  }
  expect(evaluateRule(rule, [rule], [row], defaults).changes).toEqual([
    { id: "fare", actions: { categoryId: "transport", flowType: "discretionary_irregular" } },
  ]);
});

test("a matching Flow type is unchanged even when locked", () => {
  const requested = { ...rule, actions: { flowType: "essential_regular" as const } };
  const locked = { ...row, flowType: "essential_regular" as const, lockedFields: ["flow_type"] };
  expect(evaluateRule(requested, [requested], [locked], defaults).skipped).toEqual([
    { id: row.id, reason: "unchanged" },
  ]);
});
