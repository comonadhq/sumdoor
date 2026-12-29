import {
  deriveFlowType,
  type FlowTypeInput,
  isRefund,
  type RefundInput,
} from "@sumdoor/categories";
import type { Db } from "@sumdoor/db/queries/db";
import { type DomainEvent, joinTransactionUpdatedEvents } from "@sumdoor/db/queries/events";
import { holdSpaceBaseCurrency } from "@sumdoor/db/queries/space_base_currency";
import { replaceTransactionSplits } from "@sumdoor/db/queries/splits";
import { type TransactionRow, updateTransactions } from "@sumdoor/db/queries/transactions";
import { type Leg, transferRows } from "@sumdoor/db/queries/transfers";
import { transactions as t, transactionSplits } from "@sumdoor/db/schema";
import { and, eq, inArray } from "drizzle-orm";

import { categoriesByIds } from "../enrichment/read-contracts";
import { resnapshotTransactions } from "./fx";
import { creditsAfter, historyFor } from "./refund-history";

type Signals = Pick<
  TransactionRow,
  "flowTypeOverride" | "kind" | "providerCategory" | "providerMode" | "amountMinor"
>;

export function derivedFlow(
  row: Signals,
  categoryFlowTypeDefault: FlowTypeInput["categoryFlowTypeDefault"],
) {
  return deriveFlowType({
    flowTypeOverride: row.flowTypeOverride,
    kind: row.kind,
    providerCategory: row.providerCategory,
    providerMode: row.providerMode,
    series: null,
    categoryFlowTypeDefault,
    amountMinor: row.amountMinor ?? 0,
  });
}

function refundKind(input: RefundInput): RefundInput["kind"] {
  if (input.kind !== "standard" && input.kind !== "refund") return input.kind;
  return isRefund(input) ? "refund" : "standard";
}

export function initialClassification(
  amountMinor: number,
  accountClassification: RefundInput["accountClassification"],
  category: FlowTypeInput["categoryFlowTypeDefault"],
) {
  const daysSinceMerchantOutflow = null;
  const kind = refundKind({
    kind: "standard",
    amountMinor,
    accountClassification,
    daysSinceMerchantOutflow,
  });
  return {
    kind,
    flowType: derivedFlow(
      { kind, amountMinor, providerCategory: null, providerMode: null, flowTypeOverride: null },
      category,
    ),
  };
}

type Previous = Pick<Leg, "id" | "merchantId">;

export async function classifyTransactions(
  db: Db,
  spaceId: string,
  ids: readonly string[],
  previous: readonly Previous[] = [],
  userOverrideId?: string,
) {
  await holdSpaceBaseCurrency(db, spaceId);
  const sources = await transferRows(db, spaceId, inArray(t.id, [...ids]), { lock: true });
  const prior = new Map(previous.map((row) => [row.id, row.merchantId]));
  const historyChanges = sources.flatMap((row) => {
    const old = prior.get(row.id);
    return old && old !== row.merchantId ? [row, { ...row, merchantId: old }] : [row];
  });
  const dependent = await creditsAfter(db, spaceId, historyChanges, "classify");
  const targets = new Set(ids);
  const extra = dependent.filter((row) => !targets.has(row.id));
  const rows = extra.length
    ? [
        ...sources,
        ...(await transferRows(
          db,
          spaceId,
          inArray(
            t.id,
            extra.map((row) => row.id),
          ),
          { lock: true },
        )),
      ]
    : sources;
  const history = await historyFor(db, spaceId, rows);
  const splits = await db
    .select()
    .from(transactionSplits)
    .where(
      and(
        eq(transactionSplits.spaceId, spaceId),
        inArray(
          transactionSplits.transactionId,
          rows.map((row) => row.id),
        ),
      ),
    );
  const byParent = new Map<string, typeof splits>();
  for (const part of splits) {
    const list = byParent.get(part.transactionId) ?? [];
    list.push(part);
    byParent.set(part.transactionId, list);
  }
  const categories = await categoriesByIds(
    db,
    spaceId,
    [...rows, ...splits].flatMap((row) => row.categoryId ?? []),
  );
  const defaults = new Map(categories.map((row) => [row.id, row.flowTypeDefault]));
  const events: DomainEvent[] = [];
  const refresh: string[] = [];
  for (const row of rows) {
    const { days: daysSinceMerchantOutflow } = history(row);
    const { amountMinor, lockedFields } = row;
    const kind =
      lockedFields.includes("kind") || amountMinor === null
        ? row.kind
        : refundKind({
            kind: row.kind,
            amountMinor,
            accountClassification: row.classification,
            daysSinceMerchantOutflow,
          });
    const valueFor = (part: Pick<Leg, "amountMinor" | "categoryId">) =>
      derivedFlow(
        { ...row, kind, amountMinor: part.amountMinor },
        defaults.get(part.categoryId ?? "") ?? null,
      );
    const locked = lockedFields.includes("flow_type");
    const derived = valueFor(row);
    const flowType = locked ? row.flowType : derived;
    if (locked && row.id === userOverrideId && row.flowType !== derived) {
      const edited = await updateTransactions(db, spaceId, {
        ids: [row.id],
        actor: "user",
        patch: { flowType: derived },
      });
      if (!edited.ok) throw new Error("Missing locked Transaction");
      events.push(...edited.events);
    }
    if (row.kind !== kind || row.flowType !== flowType) {
      const written = await updateTransactions(db, spaceId, {
        ids: [row.id],
        actor: "system",
        patch: { kind, flowType },
      });
      if (!written.ok) throw new Error("Missing locked Transaction");
      events.push(
        ...(kind === row.kind
          ? written.events
          : written.events.map((event) => ({ ...event, undo: null }))),
      );
    }
    const parts = byParent.get(row.id) ?? [];
    if (!row.splitsStale && parts.some((part) => part.flowType !== valueFor(part))) {
      const saved = await replaceTransactionSplits(
        db,
        spaceId,
        row.id,
        parts.map((part) => ({ ...part, flowType: valueFor(part) })),
      );
      if (!saved) throw new Error("Missing Split parent");
      events.push(...saved.events);
    }
    if (kind === "refund" || row.kind === "refund") refresh.push(row.id);
  }
  const [first, ...rest] = refresh;
  if (first) {
    const snapshots = await resnapshotTransactions(db, spaceId, [first, ...rest]);
    events.push(...snapshots.map((event) => ({ ...event, undo: null })));
  }
  return joinTransactionUpdatedEvents(events);
}

export async function refreshPurchaseCredits(db: Db, spaceId: string, ids: readonly string[]) {
  const sources = await db
    .select({
      id: t.id,
      amountMinor: t.amountMinor,
      merchantId: t.merchantId,
      currency: t.currency,
      kind: t.kind,
      effectiveDate: t.effectiveDate,
    })
    .from(t)
    .where(and(eq(t.spaceId, spaceId), inArray(t.id, [...ids])));
  const credits = await creditsAfter(db, spaceId, sources, "classify");
  if (!credits.length) return [];
  const changes = await classifyTransactions(
    db,
    spaceId,
    credits.map((row) => row.id),
  );
  return changes.map((event) => ({ ...event, undo: null }));
}
