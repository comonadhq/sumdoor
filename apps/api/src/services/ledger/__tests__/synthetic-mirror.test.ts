import { afterAll, expect, test } from "bun:test";

import { listDailyFlows } from "@sumdoor/db/queries/balances";
import { listTransactions } from "@sumdoor/db/queries/transactions";
import { transferPairs } from "@sumdoor/db/queries/transfers";
import { fingerprint } from "@sumdoor/ledger/fingerprint";
import { sql } from "drizzle-orm";

import { openFxStores } from "../../fx/__tests__/fx-store";
import { reportRows } from "../read-contracts";
import { detectTransfers, linkMirror } from "../transfers";
import { insertInBase, mintSpaceWithAccount } from "./recompute-fixture";
import { mintAccount } from "./snapshot-fixture";

const stores = openFxStores();
afterAll(() => stores.close());

test("I7 the mirror contributes to the balance roll and reports until a Provider row replaces it", () =>
  stores.withRolledBack(async (db) => {
    const source = await mintSpaceWithAccount(db, "EUR", "EUR");
    const { spaceId } = source;
    const accountId = await mintAccount(db, spaceId, "EUR");
    const target = { ...source, accountId };
    const date = "2026-10-30";
    const description = "Reserve deposit";
    const transactionId = await insertInBase(db, source, {
      rawDescription: description,
      providerTxnId: "sent",
    });
    const charge = await insertInBase(db, target, { amountMinor: -350, providerTxnId: "fare" });
    const amountMinor = 1000;
    await linkMirror(
      db,
      spaceId,
      { transactionId, accountId, amountMinor },
      {
        requestId: crypto.randomUUID(),
        triggerAfterCommit: () => {},
      },
    );
    const [pair] = await transferPairs(db, spaceId);
    if (!pair) throw new Error("Expected a mirror");
    const pairId = pair.id;
    async function checkRoll(id: string, synthetic: boolean) {
      const daily = await listDailyFlows(db, spaceId, date);
      expect(daily.filter((row) => row.accountId === accountId)).toEqual([
        { accountId, date, amountMinor: 650 },
      ]);
      const provider = await listTransactions(db, spaceId, {
        filters: { accountId, status: "posted", synthetic: false },
      });
      expect(provider.items.map((row) => row.id).sort()).toEqual(
        synthetic ? [charge] : [charge, id].sort(),
      );
      expect(
        provider.items.reduce((sum, row) => {
          if (row.amountMinor === null) throw new Error("Expected a known Provider amount");
          return sum + row.amountMinor;
        }, 0),
      ).toBe(synthetic ? -350 : 650);
      const read = await reportRows(db, spaceId, { from: date, to: date, basis: "accrual" });
      if (read.state !== "ready" && read.state !== "partial") throw new Error(read.state);
      expect(read.data.rows.map((row) => row.id).sort()).toEqual(
        [transactionId, charge, id].sort(),
      );
      expect(read.data.rows.find((row) => row.id === id)).toMatchObject({
        synthetic,
        amountMinor,
        transferId: pairId,
        spendOrIncome: false,
      });
      expect(read.data.transfers).toMatchObject([
        { id: pairId, outflowId: transactionId, inflowId: id },
      ]);
    }
    await checkRoll(pair.inflowTxnId, true);
    const real = await insertInBase(db, target, {
      amountMinor,
      providerTxnId: "received",
      rawDescription: description,
      fingerprint: fingerprint({ accountId, currency: target.currency, description, amountMinor }),
    });
    const replay = () => detectTransfers(db, spaceId, { transactionId: real });
    expect(await replay()).toMatchObject({ replaced: 1, inserted: 0 });
    expect(await replay()).toMatchObject({ replaced: 0, inserted: 0 });
    await checkRoll(real, false);
    await db.execute(sql`set constraints all immediate`);
  }));
