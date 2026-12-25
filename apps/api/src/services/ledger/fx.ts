import type { Db } from "@sumdoor/db/queries/db";
import type { DomainEvent } from "@sumdoor/db/queries/events";
import { currencyExponents, lockSnapshotInputs } from "@sumdoor/db/queries/fx_snapshots";
import {
  TRANSACTION_FX_SNAPSHOT_COLUMNS,
  updateTransactionSnapshot,
} from "@sumdoor/db/queries/transactions";
import {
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
import { lookupRate } from "../fx/rate-read";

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

type SnapshotInputs = Awaited<ReturnType<typeof lockSnapshotInputs>>[number];

function rateReader(db: Db, base: MoneyCurrency) {
  const read = new Map<string, DatedRate | null>();
  return async (currency: string, date: string): Promise<DatedRate | null> => {
    if (currency === base.code) return null;
    const key = `${currency} ${date}`;
    const known = read.get(key);
    if (known !== undefined) return known;
    const rate = await lookupRate(db, { base: currency, quote: base.code, date });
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
  spaceId: string,
  rows: readonly SnapshotRow[],
): Promise<readonly SnapshotOutcome[]> {
  if (rows.length === 0) return [];
  const base = await baseCurrency(db, spaceId);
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
  const outcomes = await snapshotOutcomes(db, spaceId, rows);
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

function isSnapshotUnlocked({ lockedFields }: SnapshotInputs): boolean {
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
  const rows = await lockSnapshotInputs(db, spaceId, ids);
  const found = new Set(rows.map((row) => row.id));
  const missing = ids.filter((id) => !found.has(id));
  if (missing.length > 0) {
    throw new RangeError(`the Space has no Transaction ${missing.join(", ")}`);
  }
  const unlocked = rows.filter(isSnapshotUnlocked);
  const snapshots = await snapshotBaseOfRows(db, spaceId, unlocked);
  const events: DomainEvent[] = [];
  for (const [index, row] of unlocked.entries()) {
    const snapshot = snapshots[index];
    if (snapshot === undefined) throw new Error("each row has one snapshot");
    events.push(...(await writeSnapshot(db, spaceId, row, snapshot)));
  }
  return events;
}

/**
 * Gives an FX snapshot to those of the Transactions that still lack one under their row lock (I10).
 * A row that another writer completed or locked since the caller read its id stays as it is.
 * A row whose amount does not convert stays blocked, stops no other row, and comes back by its id.
 */
export async function fillAbsentSnapshots(
  db: Db,
  spaceId: string,
  ids: readonly string[],
): Promise<FilledSnapshots> {
  const rows = await lockSnapshotInputs(db, spaceId, ids);
  const absent = rows.filter((row) => row.baseAmountMinor === null && isSnapshotUnlocked(row));
  const outcomes = await snapshotOutcomes(db, spaceId, absent);
  const events: DomainEvent[] = [];
  const unconvertibleIds: string[] = [];
  for (const [index, row] of absent.entries()) {
    const outcome = outcomes[index];
    if (outcome === undefined) throw new Error("each row has one outcome");
    if (outcome.kind === "unconvertible") {
      unconvertibleIds.push(row.id);
      continue;
    }
    events.push(...(await writeSnapshot(db, spaceId, row, outcome.snapshot)));
  }
  return { events, unconvertibleIds };
}
