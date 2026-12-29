import type { RuleChange } from "@sumdoor/categories";
import type { Db } from "@sumdoor/db/queries/db";
import {
  type ruleTransactionRows,
  TRANSACTION_FX_SNAPSHOT_COLUMNS,
} from "@sumdoor/db/queries/transactions";
import { transferRows } from "@sumdoor/db/queries/transfers";
import { transactions } from "@sumdoor/db/schema";
import type { CategoryFlowTypeDefault } from "@sumdoor/db/vocabularies";
import { ABSENT_FX_SNAPSHOT } from "@sumdoor/ledger/fx";
import { inArray } from "drizzle-orm";
import type { z } from "zod";

import { derivedFlow, refundKind } from "./classification";
import { holdBaseCurrency, snapshotBaseOfRows, storedSnapshot } from "./fx";
import { historyFor } from "./refund-history";
import type { RULE_DERIVED } from "./rule-result";

export type ProjectedChange = RuleChange & { derived?: z.output<typeof RULE_DERIVED> };
type Row = Awaited<ReturnType<typeof ruleTransactionRows>>[number];

export async function projectRuleChanges(
  db: Db,
  spaceId: string,
  rows: readonly Row[],
  changes: readonly RuleChange[],
  defaults: ReadonlyMap<string, CategoryFlowTypeDefault | null>,
): Promise<ProjectedChange[]> {
  const merchants = new Map(
    changes.flatMap(({ id, actions }) =>
      actions.merchantId ? [[id, actions.merchantId] as const] : [],
    ),
  );
  const credits = rows.filter(
    (row) =>
      merchants.has(row.id) &&
      (row.amountMinor ?? 0) > 0 &&
      (row.kind === "standard" || row.kind === "refund"),
  );
  if (!credits.length) return [...changes];
  const base = await holdBaseCurrency(db, spaceId);
  const legs = await transferRows(db, spaceId, inArray(transactions.id, [...merchants.keys()]));
  const projected = legs.map((row) => ({
    ...row,
    merchantId: merchants.get(row.id) ?? row.merchantId,
  }));
  const history = await historyFor(
    db,
    spaceId,
    projected,
    projected.filter(
      (row) => row.kind === "standard" && row.transferId === null && (row.amountMinor ?? 0) < 0,
    ),
  );
  const byId = new Map(projected.map((row) => [row.id, row]));
  const requests = new Map(changes.map((change) => [change.id, change]));
  const plans = credits.flatMap((row) => {
    const leg = byId.get(row.id);
    const change = requests.get(row.id);
    if (!leg || !change || row.amountMinor === null) throw new Error("Missing Rule credit");
    const { days: daysSinceMerchantOutflow, purchase } = history(leg);
    const kind = row.lockedFields.includes("kind")
      ? row.kind
      : refundKind({
          kind: row.kind,
          amountMinor: row.amountMinor,
          accountClassification: leg.classification,
          daysSinceMerchantOutflow,
        });
    if (kind !== "refund" && row.kind !== "refund") return [];
    const match = kind === "refund" ? purchase : null;
    const input = match
      ? {
          ...row,
          purchase: {
            currency: match.currency,
            ...(match.baseCurrency === base?.code ? storedSnapshot(match) : ABSENT_FX_SNAPSHOT),
          },
        }
      : row;
    return [{ row, kind, change, match, input }];
  });
  const snapshots = await snapshotBaseOfRows(
    db,
    spaceId,
    plans.map((plan) => plan.input),
  );
  const updates = new Map<string, ProjectedChange>();
  for (const [index, { row, kind, change, match }] of plans.entries()) {
    const snapshot = TRANSACTION_FX_SNAPSHOT_COLUMNS.some((key) => row.lockedFields.includes(key))
      ? storedSnapshot(row)
      : snapshots[index];
    if (!snapshot) throw new Error("Missing Rule snapshot");
    const result: ProjectedChange = {
      id: row.id,
      actions: { ...change.actions },
      derived: { kind, snapshot, refundOfId: match?.id ?? null },
    };
    if (
      row.flowTypeOverride === null &&
      !row.lockedFields.some((key) => key === "flow_type" || key === "flow_type_override")
    ) {
      const flow = (amountMinor: number | null, categoryId: string | null) =>
        derivedFlow({ ...row, kind, amountMinor }, defaults.get(categoryId ?? "") ?? null);
      const next = flow(row.amountMinor, change.actions.categoryId ?? row.categoryId);
      if (next === row.flowType) delete result.actions.flowType;
      else result.actions.flowType = next;
      if (!row.splitsStale) {
        const parts = row.splits.flatMap((part) => {
          const flowType = flow(part.amountMinor, part.categoryId);
          return flowType === part.flowType ? [] : [{ id: part.id, flowType }];
        });
        if (parts.length) result.splitFlows = parts;
      }
    }
    updates.set(row.id, result);
  }
  return changes.map((change) => updates.get(change.id) ?? change);
}
