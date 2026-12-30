import { afterAll, expect, test } from "bun:test";

import { getTransactionById } from "@sumdoor/db/queries/transactions";
import {
  accounts,
  activities,
  attachments,
  inboxItems,
  matchSuggestions,
  transactions as tx,
  transactionSplits,
} from "@sumdoor/db/schema";
import { and, eq } from "drizzle-orm";

import { dispatchConsumers } from "../../emission";
import { match } from "../../inbox/match";
import { applyPending } from "../pending";
import { canonicalMove } from "../transfers";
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

function recorded(spaceId: string, type: string) {
  return db
    .select()
    .from(activities)
    .where(and(eq(activities.spaceId, spaceId), eq(activities.type, type)));
}

test.each(["live", "first_sync", "import", "relink", "base_currency_recompute"] as const)(
  "[control:B21-SOURCE-CARRY] %s keeps one audit and only live changes notify",
  async (origin) => {
    await stores.withCommittedSpace("EUR", "EUR", async (space) => {
      const { spaceId, accountId } = space;
      const from = await insertInBase(db, space, before);
      const to = await insertInBase(db, space, {
        ...after,
        amountMinor: -2000,
        authorizedDate: null,
        pendingProviderId: before.providerTxnId,
        rawDescription: "Changed",
      });
      const competing = await insertInBase(db, space, { ...after, providerTxnId: "guess" });
      const run = () =>
        applyPending(stores.jobContext(crypto.randomUUID()), {
          kind: "link",
          provider: "plaid",
          accountId,
          spaceId,
          source: { origin },
        });
      expect(await run()).toMatchObject({
        moved: [to],
        review: [{ transactionId: to, reason: "splits_stale" }],
      });
      expect(await run()).toMatchObject({ moved: [], review: [] });
      expect(await getTransactionById(db, spaceId, competing)).toMatchObject({ notes: null });
      expect(await recorded(spaceId, "transaction_canonical_moved")).toMatchObject([
        {
          payload: { canonicalId: to, loserId: from, direction: "forward" },
          band: "audit",
        },
      ]);
      expect(await recorded(spaceId, "transaction_needs_review")).toMatchObject(
        origin === "live"
          ? [
              {
                band: "notify",
                payload: { transactionId: to, reason: "splits_stale" },
              },
            ]
          : [],
      );
    });
  },
);

test("[control:B21-INBOX-CARRY] after commit the same original follows the posted row and stale suggestions expire once", async () => {
  await stores.withCommittedSpace("EUR", "EUR", async (space) => {
    const { spaceId, accountId } = space;
    await db
      .update(accounts)
      .set({ historyCompleteFrom: "2026-10-01" })
      .where(eq(accounts.id, accountId));
    const to = await insertInBase(db, space, { ...after, displayName: "Cafe" });
    const id = crypto.randomUUID();
    const inboxItemId = crypto.randomUUID();
    const path = spaceId + "/inbox/" + inboxItemId + ".pdf";
    const receipt = {
      spaceId,
      source: "upload",
      type: "receipt",
      date: after.authorizedDate,
      currency: "EUR",
      amountMinor: 1000,
      merchantGuess: "Cafe",
    } as const;
    await db.insert(inboxItems).values([
      { ...receipt, id, filePaths: [spaceId + "/inbox/" + id + ".pdf"], status: "pending" },
      { ...receipt, id: inboxItemId, filePaths: [path], status: "matched" },
    ]);
    await db.transaction(async (write) => match(write, spaceId, { inboxItemId: id }));
    const suggestions = () =>
      db.select().from(matchSuggestions).where(eq(matchSuggestions.inboxItemId, id));
    expect(await suggestions()).toMatchObject([{ transactionId: to, status: "open" }]);
    const from = await insertInBase(db, space, {
      ...before,
      displayName: "Diner",
      lockedFields: ["display_name"],
    });
    const original = {
      spaceId,
      id: crypto.randomUUID(),
      transactionId: from,
      path,
      inboxItemId,
      kind: "receipt",
    } as const;
    await db.insert(attachments).values(original);
    const ctx = stores.jobContext(crypto.randomUUID());
    const tasks: string[] = [];
    await applyPending(
      {
        ...ctx,
        triggerTask: async (...args) => {
          tasks.push(args[0]);
          return ctx.triggerTask(...args);
        },
      },
      { spaceId, accountId, kind: "link", provider: "saltedge", source: { origin: "live" } },
    );
    expect(tasks).toEqual(["ledger.snapshot_balances"]);
    expect(await suggestions()).toMatchObject([{ transactionId: to, status: "expired" }]);
    expect(await db.select().from(inboxItems).where(eq(inboxItems.id, id))).toMatchObject([
      { status: "pending" },
    ]);
    expect(
      await dispatchConsumers(
        { spaceId, correlationId: ctx.correlationId, actorKind: "system", door: "job" },
        [canonicalMove(to, from)],
        { ...ctx, transact: (work) => stores.jobs.transaction(work) },
      ),
    ).toEqual([]);
    expect(await recorded(spaceId, "receipt_match_expired")).toHaveLength(1);
    expect(await recorded(spaceId, "rollup_rebuilt")).toHaveLength(1);
    expect(
      await db.select().from(attachments).where(eq(attachments.spaceId, spaceId)),
    ).toMatchObject([{ ...original, transactionId: to }]);
  });
});
