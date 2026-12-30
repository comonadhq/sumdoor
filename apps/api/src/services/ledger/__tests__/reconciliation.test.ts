import { afterAll, expect, test } from "bun:test";

import { getAccountById } from "@sumdoor/db/queries/accounts";

import { compareStatement, startReconciliation } from "../reconcile";
import { reviewSummary } from "../review";
import { openRecomputeStores } from "./recompute-commits";
import { insertInBase, type MintedAccount } from "./recompute-fixture";
import { insertRow, mintAccount } from "./snapshot-fixture";

const stores = openRecomputeStores(1);
const db = stores.owner;
const sql = db.$client;
afterAll(stores.close);

const statementDate = "2026-10-30";
const check = ({ spaceId, accountId, currency }: MintedAccount, statementBalanceMinor: number) =>
  db.transaction((tx) =>
    startReconciliation(tx, spaceId, { accountId, currency, statementBalanceMinor, statementDate }),
  );

test("I7 [control:S9-BALANCE] only covered canonical money changes the debt and receives one mark", async () => {
  await stores.withCommittedSpace("EUR", "EUR", async (account) => {
    const { accountId, spaceId } = account;
    await sql`update accounts set classification='liability', kind='credit_card',
      history_complete_from='2026-10-28' where id=${accountId}`;
    await sql`insert into valuations (space_id, account_id, currency, date, value_minor, kind)
      values (${spaceId},${accountId},'EUR','2026-10-28',500,'opening_anchor')`;
    const purchase = await insertInBase(db, account, { amountMinor: -200 });
    await insertInBase(db, account, { synthetic: true });
    await insertInBase(db, account, { mergedIntoId: purchase });
    await insertInBase(db, account, { supersededById: purchase, status: "pending" });
    await insertInBase(db, account, { removedAt: "2026-10-30T10:00:00Z" });
    await insertInBase(db, account, { status: "pending" });
    await insertInBase(db, account, { bookedDate: "2026-10-27" });
    await insertInBase(db, account, { bookedDate: "2026-10-31" });
    const marks = () =>
      sql`select id, reconciled_at from transactions where account_id=${accountId} and reconciled_at is not null`;
    expect(await check(account, 650)).toMatchObject({
      ok: true,
      result: { status: "mismatch", ledgerBalanceMinor: 700, differenceMinor: -50 },
    });
    expect(await marks()).toHaveLength(0);
    const [first, second] = await Promise.all([check(account, 700), check(account, 700)]);
    if (!first.ok || !second.ok) throw new Error("Comparison failed");
    expect(first.result).toMatchObject({
      status: "agreed",
      ledgerBalanceMinor: 700,
      differenceMinor: 0,
    });
    expect(first.result).toEqual(second.result);
    const marked = await marks();
    expect(marked).toMatchObject([{ id: purchase }]);
    await insertInBase(db, account, { amountMinor: 200 });
    expect(await check(account, 700)).toMatchObject({ ok: true, result: first.result });
    expect(await marks()).toEqual(marked);
  });
});

test("[control:S9-COVERAGE] unknown and shallow history keep null amounts and no marks", async () => {
  await stores.withCommittedSpace("EUR", "EUR", async (account) => {
    const id = await insertInBase(db, account);
    const unavailable = {
      status: "not_available",
      ledgerBalanceMinor: null,
      differenceMinor: null,
    };
    expect(await check(account, 0)).toMatchObject({
      result: { ...unavailable, reason: "no_balance" },
    });
    await sql`update accounts set current_minor=200, history_complete_from='2026-10-31' where id=${account.accountId}`;
    expect(await check(account, 200)).toMatchObject({
      result: { ...unavailable, reason: "history_shallow", completeFrom: "2026-10-31" },
    });
    expect(await sql`select reconciled_at from transactions where id=${id}`).toMatchObject([
      { reconciled_at: null },
    ]);
  });
});

test("[control:S9-COUNTS] tied dates count both suggestions outside the figures", () => {
  const createdAt = "2026-10-30T00:00:00.000Z";
  expect(
    reviewSummary([
      { kind: "recurring_suggestion", createdAt },
      { kind: "receipt_match", createdAt },
    ]),
  ).toMatchObject({ total: 2, affectsFigures: 0, oldestAt: createdAt });
});

test("[control:S9-SPREAD] a cross-currency Transfer counts only the real leg, never the derived spread", async () => {
  await stores.withCommittedSpace("EUR", "EUR", async (account) => {
    const { spaceId, accountId } = account;
    const destination = await mintAccount(db, spaceId, "USD");
    const debit = await insertInBase(db, account, { amountMinor: -200 });
    const credit = await insertRow(db, {
      spaceId,
      accountId: destination,
      currency: "USD",
      amountMinor: 210,
    });
    await sql.begin(async (tx) => {
      await tx`update accounts set history_complete_from='2026-10-28' where id=${accountId}`;
      await tx`insert into valuations(space_id,account_id,currency,date,value_minor,kind)
        values (${spaceId},${accountId},'EUR','2026-10-28',700,'opening_anchor')`;
      const id = crypto.randomUUID();
      await tx`insert into transfers(id,space_id,outflow_txn_id,inflow_txn_id,kind,status,score,fx_rate_date,fx_spread_minor,fx_spread_currency)
        values (${id},${spaceId},${debit},${credit},'transfer','confirmed',1,'2026-10-30',3,'EUR')`;
      await tx`update transactions set kind='transfer',transfer_id=${id} where id in (${debit},${credit})`;
    });
    expect(await check(account, 505)).toMatchObject({
      result: { status: "mismatch", differenceMinor: 5, ledgerBalanceMinor: 500 },
    });
    expect(await check(account, 500)).toMatchObject({
      result: { status: "agreed", differenceMinor: 0 },
    });
    expect(
      await sql`select id from transactions where space_id=${spaceId} and reconciled_at is not null`,
    ).toMatchObject([{ id: debit }]);
  });
});

test("[control:S9-REVERSE] reverse I7 stops on an unresolved amount and honours the Effective date", async () => {
  await stores.withCommittedSpace("EUR", "EUR", async (account) => {
    await sql`update accounts set history_complete_from='2026-10-01', classification='liability', kind='credit_card', current_minor=700 where id=${account.accountId}`;
    const purchase = await insertInBase(db, account, {
      bookedDate: "2026-10-31",
      authorizedDate: "2026-10-30",
      amountMinor: -500,
    });
    await insertInBase(db, account, { bookedDate: "2026-10-31", amountMinor: -200 });
    const held = await insertInBase(db, account, {
      bookedDate: "2026-10-31",
      status: "needs_review",
    });
    expect(await check(account, 700)).toMatchObject({
      result: { status: "not_available", reason: "needs_review", differenceMinor: null },
    });
    await sql`update transactions set status='excluded' where id=${held}`;
    expect(await check(account, 500)).toMatchObject({
      result: { status: "agreed", ledgerBalanceMinor: 500 },
    });
    expect(
      await sql`select id from transactions where space_id=${account.spaceId} and reconciled_at is not null`,
    ).toMatchObject([{ id: purchase }]);
  });
});

test("[control:S10-ELIGIBLE] a mismatch has no mark targets even before storage", async () => {
  await stores.withCommittedSpace("EUR", "EUR", async ({ spaceId, accountId, currency }) => {
    const account = await getAccountById(db, spaceId, accountId);
    if (!account) throw new Error("Missing Account");
    const date = "2026-10-29";
    const id = crypto.randomUUID();
    const compare = (statementBalanceMinor: number) =>
      compareStatement(
        { ...account, historyCompleteFrom: date },
        { accountId, currency, statementBalanceMinor, statementDate },
        {
          anchors: [{ date, amountMinor: 100 }],
          reported: [],
          rollTo: statementDate,
          hasAnyBalance: true,
          rows: [{ id, date: statementDate, amountMinor: -101, status: "posted" }],
        },
      );
    expect(compare(-1).covered).toEqual([id]);
    expect(compare(0)).toMatchObject({
      comparison: { status: "mismatch", differenceMinor: 1 },
      covered: [],
    });
  });
});
