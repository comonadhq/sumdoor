import { afterAll, expect, test } from "bun:test";

import { transferPairs } from "@sumdoor/db/queries/transfers";
import { rejectedTransfers, transactions } from "@sumdoor/db/schema";
import { orderedIds } from "@sumdoor/ledger/candidates";
import { eq, sql } from "drizzle-orm";

import { openFxStores } from "../../fx/__tests__/fx-store";
import { openSuggestions } from "../transfer-reads";
import { detectTransfers, linkPair, moveCanonical, reject, unlink } from "../transfers";
import { insertInBase, mintSpaceWithAccount } from "./recompute-fixture";
import { mintAccount } from "./snapshot-fixture";

const stores = openFxStores();
afterAll(() => stores.close());

for (const debitFirst of [true, false]) {
  test(`I5 the link and the refusal follow the same leg, debit first ${debitFirst}`, () =>
    stores.withRolledBack(async (db) => {
      const source = await mintSpaceWithAccount(db, "EUR", "EUR");
      const { spaceId } = source;
      const target = { ...source, accountId: await mintAccount(db, spaceId, "EUR") };
      const debit = () => insertInBase(db, source, { status: "pending" });
      const credit = () => insertInBase(db, target, { amountMinor: 1000 });
      const replay = (transactionId: string) => detectTransfers(db, spaceId, { transactionId });
      const first = debitFirst ? await debit() : await credit();
      expect((await replay(first)).events).toEqual([]);
      const second = debitFirst ? await credit() : await debit();
      const [pending, refused] = debitFirst ? [first, second] : [second, first];
      expect((await replay(second)).events).toMatchObject([{ event: "transfer.suggested" }]);
      const [suggestion] = await openSuggestions(db, spaceId);
      if (!suggestion) throw new Error("Expected a suggestion");
      const hooks = { requestId: crypto.randomUUID(), triggerAfterCommit: () => {} };
      await reject(db, spaceId, { suggestionId: suggestion.id }, hooks);
      const inflowId = await credit();
      await linkPair(db, spaceId, { outflowId: pending, inflowId });
      const [pair] = await transferPairs(db, spaceId);
      if (!pair) throw new Error("Expected a pair");
      let current = pending;
      for (const change of ["supersession", "relink", "merge"] as const) {
        const next = await insertInBase(db, source);
        await moveCanonical(db, spaceId, current, next, change);
        const [aId, bId] = orderedIds(next, refused);
        expect(
          await db.select().from(rejectedTransfers).where(eq(rejectedTransfers.spaceId, spaceId)),
        ).toMatchObject([{ aId, bId }]);
        expect(await transferPairs(db, spaceId)).toMatchObject([
          { id: pair.id, outflowTxnId: next, inflowTxnId: inflowId },
        ]);
        const linked = await db
          .select({ id: transactions.id })
          .from(transactions)
          .where(eq(transactions.transferId, pair.id));
        expect(linked.map((row) => row.id).sort()).toEqual([next, inflowId].sort());
        current = next;
      }
      await unlink(db, spaceId, pair.id, hooks);
      for (const id of [refused, current, inflowId]) await replay(id);
      const [aId, bId] = orderedIds(current, inflowId);
      expect(await openSuggestions(db, spaceId)).toMatchObject([{ aId, bId }]);
      expect(await transferPairs(db, spaceId)).toEqual([]);
      await db.execute(sql`set constraints all immediate`);
    }));
}
