import { afterAll, expect, test } from "bun:test";

import { getTransactionById } from "@sumdoor/db/queries/transactions";
import { transactions as tx, transactionSplits } from "@sumdoor/db/schema";
import { eq } from "drizzle-orm";

import { applyPending } from "../pending";
import { openRecomputeStores } from "./recompute-commits";
import { insertInBase, type MintedAccount } from "./recompute-fixture";

const stores = openRecomputeStores(3);
const db = stores.owner;
afterAll(() => stores.close());

const before = {
  providerTxnId: "temporary",
  status: "pending",
  authorizedDate: "2026-10-26",
  bookedDate: null,
  method: "card_purchase",
  paymentChannel: "in store",
  rawDescription: "PENDING - SQ *CAFE",
  notes: "Keep this",
} as const;
const after = {
  providerTxnId: "final",
  rawDescription: "PAYPAL *Cafe",
  authorizedDate: "2026-10-29",
  bookedDate: "2026-10-31",
};

function link({ spaceId, accountId }: MintedAccount, provider: "saltedge" | "plaid" = "saltedge") {
  return applyPending(stores.jobContext(crypto.randomUUID()), {
    spaceId,
    accountId,
    provider,
    kind: "link",
    source: { origin: "live" },
  });
}

test.each([true, false])(
  "[control:B21-ARRIVAL] tier 2b carries once (posted first %p)",
  async (postedFirst) => {
    await stores.withCommittedSpace("EUR", "EUR", async (space) => {
      const { spaceId } = space;
      const pending = () => insertInBase(db, space, { ...before, lockedFields: ["notes"] });
      const posted = () => insertInBase(db, space, after);
      const first = await (postedFirst ? posted() : pending());
      expect((await link(space)).moved).toEqual([]);
      const second = await (postedFirst ? pending() : posted());
      const [from, to] = postedFirst ? [second, first] : [first, second];
      await db.insert(transactionSplits).values({
        spaceId,
        transactionId: from,
        currency: "EUR",
        amountMinor: -1000,
        note: "Full",
      });
      expect((await link(space)).moved).toEqual([to]);
      expect(await getTransactionById(db, spaceId, from)).toBeNull();
      expect(await getTransactionById(db, spaceId, to)).toMatchObject({
        ...after,
        notes: "Keep this",
        lockedFields: ["notes"],
        splitsStale: false,
        splits: [{ amountMinor: -1000, note: "Full" }],
      });
      expect(await db.select().from(tx).where(eq(tx.id, from))).toMatchObject([
        { supersededById: to, mergedIntoId: null },
      ]);
      expect((await link(space)).moved).toEqual([]);
    });
  },
);

test.each([-1250, -1251])(
  "[control:B21-TIP] a card tip of %i respects the 25 percent ceiling and I1",
  async (amountMinor) => {
    await stores.withCommittedSpace("EUR", "EUR", async (space) => {
      const { spaceId } = space;
      const from = await insertInBase(db, space, before);
      const to = await insertInBase(db, space, { ...after, amountMinor });
      const parts = await db
        .insert(transactionSplits)
        .values(
          [-600, -400].map((amountMinor) => ({
            transactionId: from,
            spaceId,
            currency: "EUR",
            amountMinor,
          })),
        )
        .returning();
      const eligible = amountMinor === -1250;
      expect((await link(space)).moved).toEqual(eligible ? [to] : []);
      expect(await getTransactionById(db, spaceId, to)).toMatchObject({
        amountMinor,
        splits: [],
        splitsStale: eligible,
        mergedIntoId: null,
        notes: eligible ? before.notes : null,
      });
      expect(await db.select().from(tx).where(eq(tx.id, from))).toMatchObject([
        { amountMinor: -1000, supersededById: eligible ? to : null, mergedIntoId: null },
      ]);
      expect(
        await db.select().from(transactionSplits).where(eq(transactionSplits.transactionId, from)),
      ).toEqual(parts);
      expect((await link(space)).moved).toEqual([]);
    });
  },
);

test("[control:B21-TIE] two equally strong claims need review and neither wins on replay", async () => {
  await stores.withCommittedSpace("EUR", "EUR", async (space) => {
    const one = await insertInBase(db, space, before);
    const two = await insertInBase(db, space, { ...before, providerTxnId: "second" });
    const to = await insertInBase(db, space, after);
    expect((await link(space)).moved).toEqual([]);
    expect(await getTransactionById(db, space.spaceId, to)).toMatchObject({
      status: "needs_review",
      notes: null,
    });
    for (const id of [one, two])
      expect(await getTransactionById(db, space.spaceId, id)).toMatchObject({
        supersededById: null,
      });
    expect((await link(space)).moved).toEqual([]);
  });
});

test("[control:B21-DZ91] locks precede compatibility, and a change cannot replace active Splits", async () => {
  await stores.withCommittedSpace("EUR", "EUR", async (space) => {
    const { spaceId, accountId } = space;
    const id = await insertInBase(db, space, { ...after, lockedFields: ["amount_minor"] });
    await db
      .insert(transactionSplits)
      .values({ spaceId, transactionId: id, currency: "EUR", amountMinor: -1000 });
    const modify = () =>
      applyPending(stores.jobContext(crypto.randomUUID()), {
        spaceId,
        accountId,
        provider: "plaid",
        source: { origin: "live" },
        kind: "modify",
        providerTxnId: after.providerTxnId,
        amountMinor: -1300,
      });
    const read = () => getTransactionById(db, spaceId, id);
    await modify();
    expect(await read()).toMatchObject({ amountMinor: -1000, splitsStale: false });
    await db.update(tx).set({ lockedFields: [] }).where(eq(tx.id, id));
    await modify();
    await modify();
    expect(await read()).toMatchObject({
      amountMinor: -1000,
      baseAmountMinor: -1000,
      splitsStale: true,
      status: "posted",
      splits: [{ amountMinor: -1000 }],
    });
  });
});
