import { afterAll, expect, test } from "bun:test";

import { listDailyFlows } from "@sumdoor/db/queries/balances";
import { listTransactions } from "@sumdoor/db/queries/transactions";
import { transferPairs } from "@sumdoor/db/queries/transfers";
import { transactions } from "@sumdoor/db/schema";
import { projectSankeyReport } from "@sumdoor/ledger/sankey";
import { eq, sql } from "drizzle-orm";

import { openFxStores } from "../fx/__tests__/fx-store";
import { insertRow, mintAccount, mintSpace } from "./__tests__/snapshot-fixture";
import { resnapshotTransactions } from "./fx";
import { budgetRows, reportRows } from "./read-contracts";
import { detectTransfers } from "./transfers";

const stores = openFxStores();
afterAll(() => stores.close());

const from = "2026-10-01";
const to = "2026-10-31";

for (const first of ["debit", "credit"]) {
  for (const originals of [true, false]) {
    test(`I2_transfer_legs_and_derived_spread Wise, ${first} first, originals ${originals}`, () =>
      stores.withRolledBack(async (db) => {
        const { spaceId } = await mintSpace(db, "GBP");
        const source = await mintAccount(db, spaceId, "GBP");
        const target = await mintAccount(db, spaceId, "EUR");
        const receipt = {
          spaceId,
          accountId: target,
          currency: "EUR",
          providerBankRef: "exchange",
        };
        const fee = await insertRow(db, {
          ...receipt,
          amountMinor: -100,
          providerTxnId: "charge",
          method: "fee",
          flowType: "fees_interest",
        });
        const debit = () =>
          insertRow(db, {
            spaceId,
            accountId: source,
            currency: "GBP",
            amountMinor: -8600,
            authorizedDate: "2026-10-29",
            providerTxnId: "sent",
            method: "transfer",
            originalCurrency: "GBP",
            originalAmountMinor: -8600,
          });
        const credit = () =>
          insertRow(db, {
            ...receipt,
            providerTxnId: "received",
            amountMinor: 10000,
            ...(originals ? { originalCurrency: "EUR", originalAmountMinor: 10000 } : {}),
          });
        const replay = (transactionId: string) => detectTransfers(db, spaceId, { transactionId });
        const early = first === "debit" ? await debit() : await credit();
        expect((await replay(early)).events).toEqual([]);
        const late = first === "debit" ? await credit() : await debit();
        const [sent, received] = first === "debit" ? [early, late] : [late, early];
        const ids = [sent, received, fee].sort();
        await resnapshotTransactions(db, spaceId, [sent, received, fee]);
        const stored = async () =>
          await db
            .select({ id: transactions.id, synthetic: transactions.synthetic })
            .from(transactions)
            .where(eq(transactions.spaceId, spaceId))
            .orderBy(transactions.id);
        const expected = ids.map((id) => ({ id, synthetic: false }));
        expect(await stored()).toEqual(expected);
        expect((await replay(late)).events).toMatchObject([{ event: "transfer.linked" }]);
        const pairs = await transferPairs(db, spaceId);
        expect(pairs).toMatchObject([
          {
            outflowTxnId: sent,
            inflowTxnId: received,
            feeTxnIds: [fee],
            status: "auto",
            fxRateDate: "2026-10-29",
            fxSpreadMinor: originals ? 158 : null,
            fxSpreadCurrency: originals ? "GBP" : null,
          },
        ]);
        for (const id of ids) expect((await replay(id)).events).toEqual([]);
        expect(await transferPairs(db, spaceId)).toEqual(pairs);
        expect(await stored()).toEqual(expected);
        const provider = await listTransactions(db, spaceId, {
          filters: { synthetic: false, status: "posted" },
        });
        expect(provider.items.map((r) => r.id).sort()).toEqual(ids);
        const daily = await listDailyFlows(db, spaceId, to);
        expect(daily).toHaveLength(2);
        expect(daily).toEqual(
          expect.arrayContaining([
            { accountId: source, date: "2026-10-29", amountMinor: -8600 },
            { accountId: target, date: "2026-10-30", amountMinor: 9900 },
          ]),
        );
        const budget = await budgetRows(db, spaceId, { accountIds: [source, target], from, to });
        expect(budget.map((r) => r.id).sort()).toEqual(ids);
        expect(budget.find((r) => r.id === fee)).toMatchObject({
          flowType: "fees_interest",
          amount: { amountMinor: -100 },
        });
        for (const basis of ["accrual", "cash"] as const) {
          const read = await reportRows(db, spaceId, { from, to, basis });
          if (read.state !== "ready" && read.state !== "partial") throw new Error(read.state);
          expect(read.data.rows.filter((r) => r.spendOrIncome).map((r) => r.id)).toEqual([fee]);
          expect(read.data.transfers[0]?.estimate).toEqual(
            originals
              ? { state: "ready", data: { amount: { amountMinor: 158, currency: "GBP" } } }
              : { state: "not_available", reason: "no_original_amount" },
          );
          expect(projectSankeyReport(read.data)).toMatchObject({
            summary: { incomeMinor: 0, spendMinor: 83 },
            impliedFxCostMinor: originals ? 158 : null,
          });
        }
        await db.execute(sql`set constraints all immediate`);
      }));
  }
}
