import { and, asc, eq, gt, inArray, isNull, or, type SQL, sql } from "drizzle-orm";

import {
  accounts,
  currencies,
  rejectedTransfers,
  transactions as t,
  transfers,
  transferSuggestions,
  wallets,
} from "../schema";
import { snapshotCountsIn } from "./base_currency_snapshots";
import type { Db } from "./db";
import { visibleTransactionsWhere } from "./transactions";

export type Pair = typeof transfers.$inferSelect;
export type PostedSource = { transactionId: string } | { importBatchId: string };

export function sourcePredicate(source: PostedSource) {
  return "transactionId" in source
    ? eq(t.id, source.transactionId)
    : eq(t.importBatchId, source.importBatchId);
}

export function transferRows(
  db: Db,
  spaceId: string,
  filter: SQL,
  options: { lock?: boolean; baseCurrency?: string; includeHidden?: boolean } = {},
) {
  const query = db
    .select({
      id: t.id,
      spaceId: t.spaceId,
      accountId: t.accountId,
      providerTxnId: t.providerTxnId,
      providerBankRef: t.providerBankRef,
      fingerprint: t.fingerprint,
      bookedDate: t.bookedDate,
      effectiveDate: t.effectiveDate,
      amountMinor: t.amountMinor,
      currency: t.currency,
      baseAmountMinor: t.baseAmountMinor,
      baseCurrency: t.baseCurrency,
      countsInBase: options.baseCurrency ? snapshotCountsIn(options.baseCurrency) : sql<null>`null`,
      fxRate: t.fxRate,
      fxRateDate: t.fxRateDate,
      originalAmountMinor: t.originalAmountMinor,
      originalCurrency: t.originalCurrency,
      status: t.status,
      kind: t.kind,
      flowType: t.flowType,
      flowTypeOverride: t.flowTypeOverride,
      categoryId: t.categoryId,
      rawDescription: t.rawDescription,
      method: t.method,
      providerCategory: t.providerCategory,
      providerMode: t.providerMode,
      lockedFields: t.lockedFields,
      splitsStale: t.splitsStale,
      synthetic: t.synthetic,
      manual: t.manual,
      importBatchId: t.importBatchId,
      merchantId: t.merchantId,
      transferId: t.transferId,
      accountName: accounts.name,
      accountKind: accounts.kind,
      classification: accounts.classification,
      institutionId: wallets.institutionId,
      exponent: currencies.exponent,
      mode: t.providerMode,
      pfc: t.providerCategory,
      held: t.splitsStale,
    })
    .from(t)
    .innerJoin(accounts, and(eq(accounts.spaceId, t.spaceId), eq(accounts.id, t.accountId)))
    .innerJoin(currencies, eq(currencies.code, t.currency))
    .leftJoin(wallets, and(eq(wallets.spaceId, t.spaceId), eq(wallets.id, accounts.walletId)))
    .where(
      and(
        eq(t.spaceId, spaceId),
        options.includeHidden ? undefined : visibleTransactionsWhere(),
        filter,
      ),
    )
    .orderBy(asc(t.id));
  return options.lock ? query.for("update", { of: t }) : query;
}

export type Leg = Awaited<ReturnType<typeof transferRows>>[number];

export function detectionRows(
  db: Db,
  spaceId: string,
  source: PostedSource,
  windowDays: number,
  lock = true,
) {
  const target =
    "transactionId" in source
      ? sql`s.id=${source.transactionId}`
      : sql`s.import_batch_id=${source.importBatchId}`;
  const radius = 2 * windowDays;
  return transferRows(
    db,
    spaceId,
    sql`exists (
    select from public.transactions s where s.space_id=${spaceId} and ${target}
    and s.merged_into_id is null and s.superseded_by_id is null and s.removed_at is null
    and ${t.effectiveDate} between s.effective_date - ${radius}::int and s.effective_date + ${radius}::int
  )`,
    { lock },
  );
}

export function manualCashAccounts(db: Db, spaceId: string) {
  return db
    .select({
      id: accounts.id,
      spaceId: accounts.spaceId,
      manual: accounts.manual,
      kind: accounts.kind,
      currency: accounts.currency,
    })
    .from(accounts)
    .where(
      and(
        eq(accounts.spaceId, spaceId),
        eq(accounts.enabled, true),
        eq(accounts.kind, "cash"),
        eq(accounts.manual, true),
      ),
    );
}

export function transferPairs(db: Db, spaceId: string, filter?: SQL, lock = false) {
  const query = db
    .select()
    .from(transfers)
    .where(and(eq(transfers.spaceId, spaceId), filter))
    .orderBy(asc(transfers.id));
  return lock ? query.for("update") : query;
}

export function visibleTransferPage(
  db: Db,
  spaceId: string,
  filter: {
    id?: string | undefined;
    accountId?: string | undefined;
    kind?: Pair["kind"] | undefined;
    status?: Pair["status"] | undefined;
    afterId?: string | undefined;
  },
  limit: number,
) {
  const { id, accountId, kind, status, afterId } = filter;
  const visibleLegs = sql`from ${t} where ${t.spaceId} = ${transfers.spaceId}
    and ${t.transferId} = ${transfers.id}
    and ${t.id} in (${transfers.outflowTxnId}, ${transfers.inflowTxnId})
    and ${visibleTransactionsWhere()}`;
  return transferPairs(
    db,
    spaceId,
    and(
      id ? eq(transfers.id, id) : undefined,
      kind ? eq(transfers.kind, kind) : undefined,
      status ? eq(transfers.status, status) : undefined,
      afterId ? gt(transfers.id, afterId) : undefined,
      sql`(select count(*) ${visibleLegs}) = 2`,
      accountId
        ? sql`exists (select 1 ${visibleLegs} and ${t.accountId} = ${accountId})`
        : undefined,
    ),
  ).limit(limit);
}

export function matchingMirrors(db: Db, spaceId: string, source: PostedSource) {
  return db
    .select({ realId: t.id, mirrorId: sql<string>`mirror.id` })
    .from(t)
    .innerJoin(
      sql`public.transactions mirror`,
      sql`mirror.space_id=${t.spaceId} and mirror.account_id=${t.accountId}
        and mirror.synthetic and mirror.transfer_id is not null and mirror.fingerprint=${t.fingerprint}
        and mirror.amount_minor=${t.amountMinor} and mirror.currency=${t.currency}
        and mirror.booked_date between ${t.bookedDate}-3 and ${t.bookedDate}+3`,
    )
    .where(
      and(
        eq(t.spaceId, spaceId),
        sourcePredicate(source),
        visibleTransactionsWhere(),
        eq(t.synthetic, false),
        eq(t.splitsStale, false),
        eq(t.status, "posted"),
        isNull(t.transferId),
      ),
    );
}

export async function hasMirrorChange(db: Db, spaceId: string, source: PostedSource) {
  const [row] = await db
    .select({ id: t.id })
    .from(t)
    .where(
      and(
        eq(t.spaceId, spaceId),
        sourcePredicate(source),
        visibleTransactionsWhere(),
        sql`exists (select from public.transactions m where m.space_id=${t.spaceId} and m.synthetic
      and (m.transfer_id=${t.transferId} or m.merged_into_id=${t.id}))`,
      ),
    )
    .limit(1);
  return !!row;
}

export async function moveRejections(db: Db, spaceId: string, fromId: string, toId: string) {
  const from = fromId.toLowerCase();
  const to = toId.toLowerCase();
  const rows = await db
    .select()
    .from(rejectedTransfers)
    .where(
      and(
        eq(rejectedTransfers.spaceId, spaceId),
        or(inArray(rejectedTransfers.aId, [from, to]), inArray(rejectedTransfers.bId, [from, to])),
      ),
    )
    .orderBy(asc(rejectedTransfers.id))
    .for("update");
  if (!rows.length) return;
  const [active] = await transferPairs(
    db,
    spaceId,
    or(eq(transfers.outflowTxnId, to), eq(transfers.inflowTxnId, to)),
  );
  const counterpart = active?.outflowTxnId === to ? active.inflowTxnId : active?.outflowTxnId;
  const peer = (row: (typeof rows)[number], id: string) => (row.aId === id ? row.bId : row.aId);
  const remembered = new Set(
    rows.filter((r) => r.aId === to || r.bId === to).map((r) => peer(r, to)),
  );
  for (const row of rows) {
    const moving = row.aId === from || row.bId === from;
    const other = peer(row, moving ? from : to);
    const where = and(eq(rejectedTransfers.spaceId, spaceId), eq(rejectedTransfers.id, row.id));
    if (other === counterpart || other === to || (moving && remembered.has(other)))
      await db.delete(rejectedTransfers).where(where);
    else if (moving)
      await db
        .update(rejectedTransfers)
        .set(other < to ? { aId: other, bId: to } : { aId: to, bId: other })
        .where(where);
  }
  const s = transferSuggestions;
  await db
    .update(s)
    .set({ status: "rejected" })
    .where(
      and(
        eq(s.spaceId, spaceId),
        eq(s.status, "open"),
        or(eq(s.aId, to), eq(s.bId, to)),
        sql`exists (select from public.rejected_transfers r
      where r.space_id = ${s.spaceId} and r.a_id = ${s.aId} and r.b_id = ${s.bId})`,
      ),
    );
}

export async function closeSuggestions(db: Db, spaceId: string, aId: string, bId?: string) {
  const ids = bId ? [aId, bId] : [aId];
  await db
    .update(transferSuggestions)
    .set({ status: "rejected" })
    .where(
      and(
        eq(transferSuggestions.spaceId, spaceId),
        eq(transferSuggestions.status, "open"),
        or(inArray(transferSuggestions.aId, ids), inArray(transferSuggestions.bId, ids)),
      ),
    );
}

const crossCurrency = sql`from public.transfers p
  join public.transactions outflow on outflow.space_id=p.space_id and outflow.id=p.outflow_txn_id
  join public.transactions inflow on inflow.space_id=p.space_id and inflow.id=p.inflow_txn_id
  where outflow.currency <> inflow.currency`;

export async function spacesWithConversions(db: Db) {
  const rows = await db.execute<{ space_id: string }>(
    sql`select distinct p.space_id ${crossCurrency} order by p.space_id`,
  );
  return rows.map((row) => row.space_id);
}

export async function needsSpreadRebuild(db: Db, spaceId: string, code: string, date: string) {
  const [row] = await db.execute(sql`select 1 ${crossCurrency}
    and (p.fx_spread_minor is null or p.fx_spread_currency <> ${code} or outflow.effective_date >= ${date}::date)
    and p.space_id=${spaceId} limit 1`);
  return !!row;
}
