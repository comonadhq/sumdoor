import type { Db } from "@sumdoor/db/queries/db";
import type { DomainEvent } from "@sumdoor/db/queries/events";
import { currencyExponents, lockSnapshotInputs } from "@sumdoor/db/queries/fx_snapshots";
import { holdSpaceBaseCurrency } from "@sumdoor/db/queries/space_base_currency";
import {
  TRANSACTION_FX_SNAPSHOT_COLUMNS,
  updateTransactionSnapshot,
} from "@sumdoor/db/queries/transactions";
import {
  ABSENT_FX_SNAPSHOT,
  type DatedRate,
  effectiveDateOf,
  type FxSnapshot,
  type MoneyCurrency,
  type PurchaseSnapshot,
  snapshotAtEffectiveDate,
  snapshotAtPurchaseRate,
} from "@sumdoor/ledger/fx";
import { MoneyError } from "@sumdoor/ledger/money";

import { baseCurrency } from "../access/read-contracts";
import { rateOn } from "../fx/read-contracts";
import { lockRefundInputs, purchasesFor } from "./refund-history";

export type { FxSnapshot, PurchaseSnapshot } from "@sumdoor/ledger/fx";

export type SnapshotRow = {
  readonly amountMinor: number | null;
  readonly currency: string;
  readonly authorizedDate: string | null;
  readonly bookedDate: string | null;
  readonly purchase?: PurchaseSnapshot;
};

type SnapshotOutcome =
  | { readonly kind: "converted"; readonly snapshot: FxSnapshot }
  | { readonly kind: "unconvertible"; readonly error: MoneyError };

export type FilledSnapshots = {
  readonly events: readonly DomainEvent[];
  readonly unconvertibleIds: readonly string[];
};

export type RecomputedSnapshots = {
  readonly recomputed: number;
  readonly changed: number;
  readonly unconvertibleIds: readonly string[];
};

type SnapshotInputs = Awaited<ReturnType<typeof lockSnapshotInputs>>[number];

/**
 * Reads the Base currency of a Space and holds it until the transaction ends (ADR 0012 D2).
 * A transaction that changes the amount or the date of a Transaction calls it before it locks that row.
 */
export async function holdBaseCurrency(db: Db, spaceId: string): Promise<MoneyCurrency | null> {
  await holdSpaceBaseCurrency(db, spaceId);
  return baseCurrency(db, spaceId);
}

function rateReader(db: Db, base: MoneyCurrency) {
  const read = new Map<string, DatedRate | null>();
  return async (currency: string, date: string): Promise<DatedRate | null> => {
    if (currency === base.code) return null;
    const key = `${currency} ${date}`;
    const known = read.get(key);
    if (known !== undefined) return known;
    const result = await rateOn(db, { base: currency, quote: base.code, date });
    const rate = result.state === "ready" ? result.data : null;
    read.set(key, rate);
    return rate;
  };
}

function outcomeOf(convertRow: () => FxSnapshot): SnapshotOutcome {
  try {
    return { kind: "converted", snapshot: convertRow() };
  } catch (error) {
    if (error instanceof MoneyError) return { kind: "unconvertible", error };
    throw error;
  }
}

async function snapshotOutcomes(
  db: Db,
  base: MoneyCurrency | null,
  rows: readonly SnapshotRow[],
): Promise<readonly SnapshotOutcome[]> {
  if (rows.length === 0) return [];
  const exponents = await currencyExponents(
    db,
    new Set(
      rows.flatMap(({ currency, purchase }) =>
        purchase === undefined || purchase.baseCurrency === null
          ? [currency]
          : [currency, purchase.baseCurrency],
      ),
    ),
  );
  const moneyCurrency = (code: string): MoneyCurrency => {
    const exponent = exponents.get(code);
    if (exponent === undefined) throw new RangeError(`currencies holds no code ${code}`);
    return { code, exponent };
  };
  const rateOf = base === null ? async () => null : rateReader(db, base);

  const outcomes: SnapshotOutcome[] = [];
  for (const row of rows) {
    const { amountMinor, purchase } = row;
    const currency = moneyCurrency(row.currency);
    if (purchase !== undefined) {
      const purchaseBase =
        purchase.baseCurrency === null ? null : moneyCurrency(purchase.baseCurrency);
      outcomes.push(
        outcomeOf(() =>
          snapshotAtPurchaseRate({ amountMinor, currency, base: purchaseBase, purchase }),
        ),
      );
      continue;
    }
    const effectiveDate = effectiveDateOf(row);
    const rate = amountMinor === null ? null : await rateOf(row.currency, effectiveDate);
    outcomes.push(
      outcomeOf(() =>
        snapshotAtEffectiveDate({ amountMinor, currency, effectiveDate, base, rate }),
      ),
    );
  }
  return outcomes;
}

/**
 * Computes the FX snapshot of each row of one Space, in the order given (I10, ADR 0003 D4).
 * A row with no rate at its Effective date gets four nulls, never its amount at 1:1. It writes nothing.
 */
export async function snapshotBaseOfRows(
  db: Db,
  spaceId: string,
  rows: readonly SnapshotRow[],
): Promise<readonly FxSnapshot[]> {
  const outcomes = await snapshotOutcomes(db, await holdBaseCurrency(db, spaceId), rows);
  return outcomes.map((outcome) => {
    if (outcome.kind === "unconvertible") throw outcome.error;
    return outcome.snapshot;
  });
}

/** Computes the FX snapshot of one row of a Space, as `snapshotBaseOfRows` does for a list (I10). */
export async function snapshotBase(db: Db, spaceId: string, row: SnapshotRow): Promise<FxSnapshot> {
  const [snapshot] = await snapshotBaseOfRows(db, spaceId, [row]);
  if (snapshot === undefined) throw new Error("snapshotBaseOfRows gives one snapshot for each row");
  return snapshot;
}

function isSnapshotUnlocked({ lockedFields }: Pick<SnapshotInputs, "lockedFields">): boolean {
  return !TRANSACTION_FX_SNAPSHOT_COLUMNS.some((column) => lockedFields.includes(column));
}

async function writeSnapshot(
  db: Db,
  spaceId: string,
  row: SnapshotInputs,
  snapshot: FxSnapshot,
): Promise<readonly DomainEvent[]> {
  if (row.baseAmountMinor === null && snapshot.baseAmountMinor === null) return [];
  const update = await updateTransactionSnapshot(db, spaceId, row.id, snapshot);
  if (!update.ok) throw new Error(`Transaction ${row.id} left the Space under its row lock`);
  return update.events;
}

/**
 * Takes the FX snapshot of Transactions again, in the transaction that changed their amount or date.
 * A row whose snapshot the User locked keeps its four columns (I5). It returns the events to emit.
 */
export async function resnapshotTransactions(
  db: Db,
  spaceId: string,
  ids: readonly [string, ...string[]],
): Promise<readonly DomainEvent[]> {
  const base = await holdBaseCurrency(db, spaceId);
  const { inputs: rows, candidates } = await lockRefundInputs(db, spaceId, ids, "edit");
  const found = new Set(rows.map((row) => row.id));
  const missing = ids.filter((id) => !found.has(id.toLowerCase()));
  if (missing.length > 0) {
    throw new RangeError(`the Space has no Transaction ${missing.join(", ")}`);
  }
  const result = await writeConverted(
    db,
    spaceId,
    base,
    rows.filter(isSnapshotUnlocked),
    "edit",
    candidates,
  );
  return result.events;
}

export async function refundDateAmounts(db: Db, base: MoneyCurrency, rows: readonly SnapshotRow[]) {
  const outcomes = await snapshotOutcomes(db, base, rows);
  return outcomes.map((outcome) => {
    if (outcome.kind === "converted") return outcome.snapshot.baseAmountMinor;
    if (outcome.error.code === "out_of_range") throw outcome.error;
    return null;
  });
}

export function storedSnapshot({
  baseAmountMinor,
  baseCurrency,
  fxRate,
  fxRateDate,
}: {
  baseAmountMinor: number | null;
  baseCurrency: string | null;
  fxRate: string | null;
  fxRateDate: string | null;
}): FxSnapshot {
  return baseAmountMinor === null || !baseCurrency || !fxRate || !fxRateDate
    ? ABSENT_FX_SNAPSHOT
    : { baseAmountMinor, baseCurrency, fxRate, fxRateDate };
}

type Operation = "edit" | "retry" | "switch";

async function refundInputs(
  db: Db,
  spaceId: string,
  base: MoneyCurrency | null,
  rows: readonly SnapshotInputs[],
  operation: Operation,
) {
  const matches = await purchasesFor(db, spaceId, rows);
  const purchases = new Map([...matches.values()].map((row) => [row.id, row]));
  const compute = [...purchases.values()].filter(
    (row) => operation === "switch" && isSnapshotUnlocked(row),
  );
  const outcomes = await snapshotOutcomes(
    db,
    base,
    compute.map((row) => ({ ...row, authorizedDate: row.effectiveDate })),
  );
  const snapshots = new Map<string, FxSnapshot>();
  for (const [index, row] of compute.entries()) {
    const result = outcomes[index];
    snapshots.set(row.id, result?.kind === "converted" ? result.snapshot : ABSENT_FX_SNAPSHOT);
  }
  return rows.map((row): SnapshotRow => {
    const match = matches.get(row.id);
    if (!match) return row;
    const snapshot =
      snapshots.get(match.id) ??
      (match.baseCurrency === base?.code ? storedSnapshot(match) : ABSENT_FX_SNAPSHOT);
    return { ...row, purchase: { currency: match.currency, ...snapshot } };
  });
}

export async function previewSnapshot(db: Db, spaceId: string, row: SnapshotInputs) {
  if (!isSnapshotUnlocked(row)) return;
  const base = await baseCurrency(db, spaceId);
  const inputs = await refundInputs(db, spaceId, base, [row], "edit");
  const [outcome] = await snapshotOutcomes(db, base, inputs);
  if (!outcome) throw new Error("Missing preview snapshot");
  if (outcome.kind === "unconvertible") throw outcome.error;
  return outcome.snapshot;
}

async function writeConverted(
  db: Db,
  spaceId: string,
  base: MoneyCurrency | null,
  rows: readonly SnapshotInputs[],
  operation: Operation,
  candidates: readonly SnapshotInputs[] = [],
): Promise<FilledSnapshots> {
  const events: DomainEvent[] = [];
  const unconvertibleIds: string[] = [];
  const purchases: SnapshotInputs[] = [];
  async function write(batch: readonly SnapshotInputs[], inputs: readonly SnapshotRow[]) {
    const outcomes = await snapshotOutcomes(db, base, inputs);
    for (const [index, row] of batch.entries()) {
      const outcome = outcomes[index];
      if (outcome === undefined) throw new Error("each row has one outcome");
      if (outcome.kind === "unconvertible") {
        if (operation === "edit") throw outcome.error;
        unconvertibleIds.push(row.id);
        continue;
      }
      const changes = await writeSnapshot(db, spaceId, row, outcome.snapshot);
      if (changes.length && row.kind === "standard" && row.merchantId) purchases.push(row);
      events.push(...changes);
    }
  }
  const credits = rows.filter((row) => row.kind === "refund");
  const ordinary = rows.filter((row) => row.kind !== "refund");
  await write(ordinary, ordinary);
  if (operation === "edit") {
    credits.push(...candidates.filter(isSnapshotUnlocked));
  } else if (purchases.length && candidates.length) {
    const matched = await purchasesFor(db, spaceId, candidates);
    const changed = new Set(purchases.map((row) => row.id));
    for (const row of candidates) {
      const purchase = matched.get(row.id);
      if (purchase && changed.has(purchase.id) && isSnapshotUnlocked(row)) credits.push(row);
    }
  }
  if (credits.length)
    await write(credits, await refundInputs(db, spaceId, base, credits, operation));
  return { events, unconvertibleIds };
}

export async function fillAbsentSnapshots(
  db: Db,
  spaceId: string,
  ids: readonly string[],
): Promise<FilledSnapshots> {
  const base = await holdBaseCurrency(db, spaceId);
  const { inputs: rows, candidates } = await lockRefundInputs(db, spaceId, ids, "retry");
  const absent = rows.filter((row) => row.baseAmountMinor === null && isSnapshotUnlocked(row));
  return writeConverted(db, spaceId, base, absent, "retry", candidates);
}

/**
 * Takes the snapshot of each unlocked Transaction again in `baseCurrencyCode`, at its own Effective date (ADR 0012 D2).
 * It only counts the per-row events, one for each changed row, because a recompute writes one Activity for the whole run (ADR 0019 D3).
 */
export async function recomputeSnapshots(
  db: Db,
  spaceId: string,
  baseCurrencyCode: string,
  ids: readonly string[],
): Promise<RecomputedSnapshots> {
  await holdSpaceBaseCurrency(db, spaceId);
  const exponent = (await currencyExponents(db, new Set([baseCurrencyCode]))).get(baseCurrencyCode);
  if (exponent === undefined) throw new RangeError(`currencies holds no code ${baseCurrencyCode}`);
  const rows = (await lockSnapshotInputs(db, spaceId, ids)).filter(isSnapshotUnlocked);
  const base = { code: baseCurrencyCode, exponent };
  const { events, unconvertibleIds } = await writeConverted(db, spaceId, base, rows, "switch");
  return {
    recomputed: rows.length - unconvertibleIds.length,
    changed: events.length,
    unconvertibleIds,
  };
}
