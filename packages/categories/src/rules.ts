import type {
  CategoryFlowTypeDefault,
  FlowType,
  TransactionKind,
  TransactionMerchantSource,
  TransactionProviderMode,
} from "@sumdoor/db/vocabularies";

import { deriveFlowType, type SeriesSignal } from "./flow-type";

export type RuleCondition =
  | { field: "description"; op: "equals" | "prefix" | "contains"; value: string }
  | { field: "amountMinor"; currency: string; min?: number | undefined; max?: number | undefined }
  | {
      field: "accountId" | "merchantId" | "categoryId" | "tagId" | "currency" | "kind" | "flowType";
      values: readonly string[];
    };

export type RuleActions = {
  categoryId?: string | undefined;
  merchantId?: string | undefined;
  displayName?: string | undefined;
  flowType?: FlowType | undefined;
  addTagIds?: readonly string[] | undefined;
  removeTagIds?: readonly string[] | undefined;
};
export type Rule = {
  id: string;
  priority: number;
  effectiveFrom: string;
  active: boolean;
  conditions: { all: readonly RuleCondition[] };
  actions: RuleActions;
};
export type RuleCandidate = {
  splits?: readonly {
    id: string;
    amountMinor: number;
    flowType: FlowType | null;
    categoryId: string | null;
  }[];
  splitsStale?: boolean;
  id: string;
  effectiveDate: string;
  accountId: string;
  rawDescription: string | null;
  currency: string;
  amountMinor: number | null;
  status: string;
  kind: TransactionKind;
  flowType: FlowType;
  flowTypeOverride: FlowType | null;
  providerMode: TransactionProviderMode | null;
  providerCategory: string | null;
  categoryId: string | null;
  merchantId: string | null;
  merchantSource: TransactionMerchantSource | null;
  displayName: string | null;
  tagIds: readonly string[];
  lockedFields: readonly string[];
};

export function ruleOrder(a: Rule, b: Rule) {
  return a.priority - b.priority || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

export function matchesRule(
  rule: Rule,
  row: RuleCandidate,
  merchantWinners?: ReadonlyMap<string, string>,
) {
  return (
    rule.active &&
    row.effectiveDate >= rule.effectiveFrom &&
    rule.conditions.all.every((condition) => {
      switch (condition.field) {
        case "description": {
          const text = row.rawDescription?.toLowerCase();
          if (text === undefined) return false;
          const term = condition.value.toLowerCase();
          switch (condition.op) {
            case "equals":
              return text === term;
            case "prefix":
              return text.startsWith(term);
            case "contains":
              return text.includes(term);
            default: {
              const unexpected: never = condition.op;
              return unexpected;
            }
          }
        }
        case "amountMinor":
          return (
            row.amountMinor !== null &&
            row.currency === condition.currency &&
            (condition.min === undefined || row.amountMinor >= condition.min) &&
            (condition.max === undefined || row.amountMinor <= condition.max)
          );
        case "tagId":
          return row.tagIds.some((id) => condition.values.includes(id));
        case "merchantId":
          return (
            row.merchantId !== null &&
            condition.values.includes(merchantWinners?.get(row.merchantId) ?? row.merchantId)
          );
        case "accountId":
        case "categoryId":
        case "currency":
        case "kind":
        case "flowType": {
          const value = row[condition.field];
          return value !== null && condition.values.includes(value);
        }
        default: {
          const unexpected: never = condition;
          return unexpected;
        }
      }
    })
  );
}

export type RuleChange = {
  id: string;
  actions: RuleActions;
  splitFlows?: { id: string; flowType: FlowType }[];
};
export type RuleSkip = {
  id: string;
  reason: "locked" | "held" | "unchanged" | "earlier_rule" | "no_match";
};

export function ruleChangesFor(
  row: RuleCandidate,
  actions: RuleActions,
  defaults: ReadonlyMap<string, CategoryFlowTypeDefault | null>,
  series: SeriesSignal | null = null,
): RuleChange | RuleSkip {
  const { id, lockedFields: locks } = row;
  if (row.status !== "posted" || row.amountMinor === null) return { id, reason: "held" };
  const next: RuleActions = {};
  let blocked = false;
  if (actions.categoryId && actions.categoryId !== row.categoryId) {
    if (locks.includes("category_id")) blocked = true;
    else next.categoryId = actions.categoryId;
  }
  if (actions.displayName && actions.displayName !== row.displayName) {
    if (locks.includes("display_name")) blocked = true;
    else next.displayName = actions.displayName;
  }
  if (actions.merchantId && actions.merchantId !== row.merchantId) {
    if (
      ["merchant_id", "merchant_source", "merchant_confidence"].some((key) => locks.includes(key))
    )
      blocked = true;
    else next.merchantId = actions.merchantId;
  }
  const reclassify =
    next.categoryId !== undefined ||
    (next.merchantId !== undefined && series?.userConfirmed === true);
  if (actions.flowType || reclassify) {
    const derived = deriveFlowType({
      ...row,
      amountMinor: row.amountMinor,
      series,
      categoryFlowTypeDefault: defaults.get(next.categoryId ?? row.categoryId ?? "") ?? null,
    });
    const structural = row.kind !== "standard" && row.kind !== "adjustment";
    const flowType = structural ? derived : (actions.flowType ?? derived);
    if (
      locks.includes("flow_type") ||
      locks.includes("flow_type_override") ||
      row.flowTypeOverride !== null ||
      (structural && actions.flowType !== undefined)
    ) {
      blocked ||= flowType !== row.flowType;
    } else if (flowType !== row.flowType) next.flowType = flowType;
  }
  const add = actions.addTagIds?.filter((tag) => !row.tagIds.includes(tag));
  const remove = actions.removeTagIds?.filter((tag) => row.tagIds.includes(tag));
  if (locks.includes("tags") || locks.includes("tag_ids"))
    blocked ||= Boolean(add?.length || remove?.length);
  else {
    if (add?.length) next.addTagIds = add;
    if (remove?.length) next.removeTagIds = remove;
  }
  if (
    reclassify &&
    !row.splitsStale &&
    !locks.includes("flow_type") &&
    !locks.includes("flow_type_override") &&
    row.flowTypeOverride === null
  ) {
    const splitFlows = (row.splits ?? []).flatMap((part) => {
      const flowType = deriveFlowType({
        ...row,
        amountMinor: part.amountMinor,
        series,
        categoryFlowTypeDefault: defaults.get(part.categoryId ?? "") ?? null,
      });
      return flowType === part.flowType ? [] : [{ id: part.id, flowType }];
    });
    if (splitFlows.length) return { id, actions: next, splitFlows };
  }
  return Object.keys(next).length
    ? { id, actions: next }
    : { id, reason: blocked ? "locked" : "unchanged" };
}

export function evaluateRule(
  requested: Rule,
  rules: readonly Rule[],
  rows: readonly RuleCandidate[],
  defaults: ReadonlyMap<string, CategoryFlowTypeDefault | null>,
  merchantWinners?: ReadonlyMap<string, string>,
  memberships?: ReadonlyMap<string, SeriesSignal>,
) {
  const ordered = [...rules].sort(ruleOrder);
  const changes: RuleChange[] = [];
  const skipped: RuleSkip[] = [];
  for (const row of rows) {
    const winner = ordered.find((rule) => matchesRule(rule, row, merchantWinners));
    if (winner?.id !== requested.id) {
      skipped.push({
        id: row.id,
        reason: matchesRule(requested, row, merchantWinners) ? "earlier_rule" : "no_match",
      });
      continue;
    }
    const result = ruleChangesFor(row, winner.actions, defaults, memberships?.get(row.id));
    if ("actions" in result) changes.push(result);
    else skipped.push(result);
  }
  return { changes, affectedCount: changes.length, skipped };
}
