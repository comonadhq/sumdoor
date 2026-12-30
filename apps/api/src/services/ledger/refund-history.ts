import { REFUND_WINDOW_DAYS } from "@sumdoor/categories";
import type { Db } from "@sumdoor/db/queries/db";
import { lockSnapshotInputs } from "@sumdoor/db/queries/fx_snapshots";
import { type Leg, transferRows } from "@sumdoor/db/queries/transfers";
import { transactions as t } from "@sumdoor/db/schema";
import { PURCHASE_WINDOW_DAYS, refundHistory } from "@sumdoor/ledger/refunds";
import { and, eq, gt, inArray, isNull, lt, or, sql } from "drizzle-orm";

import { mergedMerchantWinners } from "../notifications/read-contracts";

type Target = Pick<
  Leg,
  "id" | "merchantId" | "effectiveDate" | "currency" | "amountMinor" | "kind"
>;

function range(rows: readonly Target[]) {
  const dates = rows.map((row) => row.effectiveDate).sort();
  return {
    merchants: [...new Set(rows.flatMap((row) => row.merchantId ?? []))],
    from: dates[0],
    to: dates.at(-1),
  };
}

async function refundMerchants(db: Db, spaceId: string, merchants: string[]) {
  const winners = await mergedMerchantWinners(db, spaceId, merchants, "equivalents");
  return {
    ids: [...new Set([...merchants, ...winners.keys(), ...winners.values()])],
    resolve: (id: string) => winners.get(id) ?? id,
  };
}

export async function historyFor(
  db: Db,
  spaceId: string,
  targets: readonly Target[],
  projected: readonly Leg[] = [],
) {
  const { merchants, from, to } = range(
    targets.filter((row) => row.amountMinor !== null && row.amountMinor > 0),
  );
  const grouped = new Map<string, Leg[]>();
  const { ids, resolve } = await refundMerchants(db, spaceId, merchants);
  if (ids.length && from && to) {
    const rows = await transferRows(
      db,
      spaceId,
      and(
        inArray(t.merchantId, ids),
        lt(t.amountMinor, 0),
        eq(t.kind, "standard"),
        isNull(t.transferId),
        sql`${t.effectiveDate} between ${from}::date - ${REFUND_WINDOW_DAYS}::int and ${to}::date`,
      ) ?? sql`false`,
    );
    const replaced = new Set(projected.map((row) => row.id));
    for (const row of [...rows.filter((row) => !replaced.has(row.id)), ...projected]) {
      if (!row.merchantId) continue;
      const merchantId = resolve(row.merchantId);
      const list = grouped.get(merchantId) ?? [];
      list.push(merchantId === row.merchantId ? row : { ...row, merchantId });
      grouped.set(merchantId, list);
    }
  }
  return (row: Target) => {
    const merchantId = row.merchantId && resolve(row.merchantId);
    return refundHistory({ ...row, spaceId, merchantId }, grouped.get(merchantId ?? "") ?? []);
  };
}

export async function purchasesFor(db: Db, spaceId: string, targets: readonly Target[]) {
  const credits = targets.filter((row) => row.kind === "refund" && row.merchantId !== null);
  const history = await historyFor(db, spaceId, credits);
  const purchases = new Map<string, Leg>();
  for (const row of credits) {
    const { purchase } = history(row);
    if (purchase) purchases.set(row.id, purchase);
  }
  return purchases;
}

type CreditSearch = "classify" | "match" | "edit" | "retry";

export async function creditsAfter(
  db: Db,
  spaceId: string,
  targets: readonly (Target & Pick<Leg, "fxRateDate">)[],
  mode: CreditSearch,
  otherMerchants: readonly string[] = [],
) {
  const outflows = targets.filter((row) => row.amountMinor !== null && row.amountMinor < 0);
  const { merchants, from, to } = range(outflows);
  if (!from || !to || (!merchants.length && !otherMerchants.length)) return [];
  const days = mode === "classify" ? REFUND_WINDOW_DAYS : PURCHASE_WINDOW_DAYS;
  const window = (start: string, end: string) =>
    sql`${t.effectiveDate} between ${start}::date and ${end}::date + ${days}::int`;
  const priorDates =
    mode === "edit"
      ? outflows
          .flatMap((row) =>
            row.fxRateDate && row.fxRateDate !== row.effectiveDate ? [row.fxRateDate] : [],
          )
          .sort()
      : [];
  const earliest = priorDates[0];
  const latest = priorDates.at(-1);
  const missing = mode === "edit" && outflows.some((row) => row.fxRateDate === null);
  const { ids } = await refundMerchants(db, spaceId, [
    ...new Set([...merchants, ...otherMerchants]),
  ]);
  return transferRows(
    db,
    spaceId,
    and(
      inArray(t.merchantId, ids),
      gt(t.amountMinor, 0),
      mode === "classify" ? inArray(t.kind, ["standard", "refund"]) : eq(t.kind, "refund"),
      or(
        window(from, to),
        earliest && latest ? window(earliest, latest) : undefined,
        missing ? isNull(t.fxRateDate) : undefined,
      ),
    ) ?? sql`false`,
    { includeHidden: mode === "retry" || mode === "edit" },
  );
}

export type RefundLocks = ReadonlySet<string>;

export class RefundInputsChangedError extends Error {
  readonly code = "CONFLICT" as const;
  readonly reason = "refund_inputs_changed" as const;

  constructor() {
    super("refund_inputs_changed");
    this.name = "RefundInputsChangedError";
  }
}

export function requireLocked(locked: RefundLocks, rows: readonly { id: string }[]) {
  if (rows.some((row) => !locked.has(row.id))) throw new RefundInputsChangedError();
}

export function refundRefusal(error: unknown) {
  if (!(error instanceof RefundInputsChangedError)) throw error;
  return { ok: false, refusal: { code: error.code, reason: error.reason } } as const;
}

export function withRefundRefusal<
  Args extends unknown[],
  Result extends { ok: boolean },
  Refusal extends { ok: false } = never,
>(write: (...args: Args) => Promise<Result>, stale?: Refusal) {
  return (...args: Args) =>
    write(...args).catch((error: unknown) => {
      const refusal = refundRefusal(error);
      return stale ?? refusal;
    });
}

export async function lockRefundInputs(
  db: Db,
  spaceId: string,
  ids: readonly string[],
  mode: CreditSearch,
  otherMerchants: readonly string[] = [],
) {
  const sources = await purchaseInputs(db, spaceId, ids);
  const dependent = await creditsAfter(db, spaceId, sources, mode, otherMerchants);
  const targets = new Set(sources.map((row) => row.id));
  const rows = await lockSnapshotInputs(db, spaceId, [
    ...targets,
    ...dependent.filter((row) => !targets.has(row.id)).map((row) => row.id),
  ]);
  const locked = new Set(rows.map((row) => row.id));
  const inputs = rows.filter((row) => targets.has(row.id));
  const current = await creditsAfter(db, spaceId, inputs, mode, otherMerchants);
  requireLocked(locked, current);
  const credits = new Set(current.map((row) => row.id));
  return {
    locked,
    inputs,
    candidates: rows.filter((row) => !targets.has(row.id) && credits.has(row.id)),
  };
}

export function purchaseInputs(db: Db, spaceId: string, ids: readonly string[]) {
  return db
    .select({
      id: t.id,
      amountMinor: t.amountMinor,
      merchantId: t.merchantId,
      currency: t.currency,
      kind: t.kind,
      bookedDate: t.bookedDate,
      effectiveDate: t.effectiveDate,
      fxRateDate: t.fxRateDate,
    })
    .from(t)
    .where(
      and(eq(t.spaceId, spaceId), inArray(t.id, [...new Set(ids.map((id) => id.toLowerCase()))])),
    );
}

export async function lockPurchaseCredits(
  db: Db,
  spaceId: string,
  ids: readonly string[],
  otherMerchants: readonly string[] = [],
): Promise<RefundLocks> {
  return (await lockRefundInputs(db, spaceId, ids, "classify", otherMerchants)).locked;
}
