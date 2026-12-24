import type { Db } from "@sumdoor/db/queries/db";
import type { DomainEvent } from "@sumdoor/db/queries/events";
import { currencyExponents, lockSnapshotInputs } from "@sumdoor/db/queries/fx_snapshots";
import {
  TRANSACTION_FX_SNAPSHOT_COLUMNS,
  updateTransactions,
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

/**
 * Computes the FX snapshot of each row of one Space, in the order given (I10, ADR 0003 D4).
 * A row with no rate at its Effective date gets four nulls, never its amount at 1:1. It writes nothing.
 */
export async function snapshotBaseOfRows(
  db: Db,
  spaceId: string,
  rows: readonly SnapshotRow[],
): Promise<readonly FxSnapshot[]> {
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

  const snapshots: FxSnapshot[] = [];
  for (const row of rows) {
    const { amountMinor, purchase } = row;
    const currency = moneyCurrency(row.currency);
    if (purchase !== undefined) {
      const purchaseBase =
        purchase.baseCurrency === null ? null : moneyCurrency(purchase.baseCurrency);
      snapshots.push(
        snapshotAtPurchaseRate({ amountMinor, currency, base: purchaseBase, purchase }),
      );
      continue;
    }
    const effectiveDate = effectiveDateOf(row);
    const rate = await rateOf(row.currency, effectiveDate);
    snapshots.push(snapshotAtEffectiveDate({ amountMinor, currency, effectiveDate, base, rate }));
  }
  return snapshots;
}

/** Computes the FX snapshot of one row of a Space, as `snapshotBaseOfRows` does for a list (I10). */
export async function snapshotBase(db: Db, spaceId: string, row: SnapshotRow): Promise<FxSnapshot> {
  const [snapshot] = await snapshotBaseOfRows(db, spaceId, [row]);
  if (snapshot === undefined) throw new Error("snapshotBaseOfRows gives one snapshot for each row");
  return snapshot;
}

const isSnapshotLocked = ({ lockedFields }: SnapshotInputs) =>
  TRANSACTION_FX_SNAPSHOT_COLUMNS.some((column) => lockedFields.includes(column));

async function writeSnapshots(
  db: Db,
  spaceId: string,
  locked: readonly SnapshotInputs[],
): Promise<readonly DomainEvent[]> {
  const rows = locked.filter((row) => !isSnapshotLocked(row));
  const snapshots = await snapshotBaseOfRows(db, spaceId, rows);
  const events: DomainEvent[] = [];
  for (const [index, row] of rows.entries()) {
    const snapshot = snapshots[index];
    if (snapshot === undefined) throw new Error("each row has one snapshot");
    if (row.baseAmountMinor === null && snapshot.baseAmountMinor === null) continue;
    const update = await updateTransactions(db, spaceId, {
      ids: [row.id],
      actor: "system",
      patch: snapshot,
    });
    if (!update.ok) throw new Error(`Transaction ${row.id} left the Space under its row lock`);
    events.push(...update.events);
  }
  return events;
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
  const locked = await lockSnapshotInputs(db, spaceId, ids);
  const found = new Set(locked.map((row) => row.id));
  const missing = ids.filter((id) => !found.has(id));
  if (missing.length > 0) {
    throw new RangeError(`the Space has no visible Transaction ${missing.join(", ")}`);
  }
  return writeSnapshots(db, spaceId, locked);
}

/**
 * Gives an FX snapshot to those of the Transactions that still lack one under their row lock (I10).
 * A row that another writer completed, hid or locked since the caller read its id stays as it is.
 */
export async function fillAbsentSnapshots(
  db: Db,
  spaceId: string,
  ids: readonly string[],
): Promise<readonly DomainEvent[]> {
  const locked = await lockSnapshotInputs(db, spaceId, ids);
  return writeSnapshots(
    db,
    spaceId,
    locked.filter((row) => row.baseAmountMinor === null),
  );
}
