import { afterAll, expect, test } from "bun:test";

import { insertTransactions } from "@sumdoor/db/queries/transactions";
import { accounts, transactions, transactionSplits } from "@sumdoor/db/schema";
import { eq } from "drizzle-orm";

import { mintUser, openDatabase, spaceIdOf } from "../../../__tests__/harness";
import { sqlstateOf } from "../../../api/errors";
import { asService } from "../../../api/roles";
import type { Transaction } from "../../../trpc/context";

const database = openDatabase();
afterAll(() => database.$client.end());

test("[control:B08-S5-HELD-RACE] of two transactions at once, one that clears an amount and one that adds a Split, only one commits", async () => {
  const user = await mintUser(`unknown-amount-${crypto.randomUUID()}@sumdoor.localhost`);
  const write = <T>(run: (tx: Transaction) => Promise<T>) => asService(database, "read write", run);
  try {
    const spaceId = await spaceIdOf(database, user.id);
    const accountId = crypto.randomUUID();
    const transactionId = crypto.randomUUID();
    await write(async (tx) => {
      await tx.insert(accounts).values({
        id: accountId,
        spaceId,
        name: "Raced",
        kind: "checking",
        classification: "asset",
        currency: "GBP",
      });
      await insertTransactions(tx, spaceId, [
        {
          id: transactionId,
          accountId,
          currency: "GBP",
          bookedDate: "2026-10-02",
          status: "needs_review",
          amountMinor: -100,
          fingerprint: null,
          baseAmountMinor: null,
          baseCurrency: null,
          fxRate: null,
          fxRateDate: null,
        },
      ]);
    });

    const cleared = Promise.withResolvers<void>();
    const divided = Promise.withResolvers<void>();
    const outcomes = await Promise.allSettled([
      write(async (tx) => {
        await tx
          .update(transactions)
          .set({ amountMinor: null })
          .where(eq(transactions.id, transactionId));
        cleared.resolve();
        await divided.promise;
      }),
      write(async (tx) => {
        await tx
          .insert(transactionSplits)
          .values({ spaceId, transactionId, amountMinor: -100, currency: "GBP" });
        divided.resolve();
        await cleared.promise;
      }),
    ]);

    const refused = outcomes.flatMap((outcome) =>
      outcome.status === "rejected" ? [sqlstateOf(outcome.reason)] : [],
    );
    expect(refused).toHaveLength(1);
    expect(["23514", "40P01"]).toContain(refused[0] ?? "none");
    const stored = await write((tx) =>
      tx
        .select({ amount: transactions.amountMinor, split: transactionSplits.amountMinor })
        .from(transactions)
        .leftJoin(transactionSplits, eq(transactionSplits.transactionId, transactions.id))
        .where(eq(transactions.id, transactionId)),
    );
    expect(["null under null", "-100 under -100"]).toContain(
      stored.map(({ amount, split }) => `${split} under ${amount}`).join(),
    );
  } finally {
    await user.drop();
  }
});
