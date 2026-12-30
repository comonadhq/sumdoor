import { afterAll, expect, test } from "bun:test";

import { getTransactionById } from "@sumdoor/db/queries/transactions";
import {
  accounts,
  activities,
  attachments,
  categories,
  duplicateCandidates,
  inboxItems,
  matchSuggestions,
  recurringSeries,
  rejectedTransfers,
  tags,
  transactions as tx,
  transactionSplits,
  transactionTags,
  transfers,
} from "@sumdoor/db/schema";
import { orderedIds } from "@sumdoor/ledger/candidates";
import { planSupersession } from "@sumdoor/matching";
import { and, eq, isNull, sql } from "drizzle-orm";
import { ZodError } from "zod";

import { dataOf, DOORS, openFourDoors } from "../../../__tests__/four-doors";
import { openDatabase, userPrincipal } from "../../../__tests__/harness";
import { rlsContextStatement } from "../../../api/roles";
import { dispatchConsumers } from "../../emission";
import { match } from "../../inbox/match";
import { createRecordedTransaction } from "../../jobs/context";
import { applyCanonicalEdits, lockState, mergeRow } from "../duplicate-merge";
import { dismissDuplicate } from "../duplicates";
import { applyPending } from "../pending";
import { findReview, REVIEW, reviewCards } from "../review";
import { canonicalMove, linkMirror, linkPair, moveCanonical, setTransferFees } from "../transfers";
import { moveLedgerAttachments } from "../write-contracts";
import { openRecomputeStores, type Transact } from "./recompute-commits";
import { insertInBase, type MintedAccount } from "./recompute-fixture";
import { mintAccount, NO_SNAPSHOT } from "./snapshot-fixture";

const stores = openRecomputeStores(3);
const db = stores.owner;
const api = openDatabase();
afterAll(async () => {
  await api.$client.end();
  await stores.close();
});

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

test.each([true, false])(
  "Salt Edge conflicting references keep the pending edits and Splits on replay (posted first %p)",
  async (postedFirst) => {
    await stores.withCommittedSpace("EUR", "EUR", async (space) => {
      const { spaceId } = space;
      const pending = () =>
        insertInBase(db, space, {
          ...before,
          providerBankRef: "REF-A",
          lockedFields: ["notes"],
        });
      const posted = () =>
        insertInBase(db, space, {
          ...after,
          providerBankRef: "REF-B",
          authorizedDate: before.authorizedDate,
        });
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
      expect((await link(space)).moved).toEqual([]);
      expect((await link(space)).moved).toEqual([]);
      expect(await getTransactionById(db, spaceId, from)).toMatchObject({
        status: "pending",
        supersededById: null,
        notes: before.notes,
        lockedFields: ["notes"],
        splits: [{ amountMinor: -1000, note: "Full" }],
      });
      expect(await getTransactionById(db, spaceId, to)).toMatchObject({
        status: "posted",
        notes: null,
        lockedFields: [],
        splits: [],
      });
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

async function cafeTie(space: MintedAccount, lockedFields: string[] = [], amountMinor = -1000) {
  const one = await insertInBase(db, space, { ...before, lockedFields });
  const two = await insertInBase(db, space, { ...before, providerTxnId: "second" });
  const to = await insertInBase(db, space, { ...after, amountMinor });
  return { one, two, to };
}

async function insertSeries(space: MintedAccount) {
  const lastSeen = "2026-09-26";
  const expectedMinor = 1000;
  const payment = await insertInBase(db, space, {
    bookedDate: lastSeen,
    amountMinor: -expectedMinor,
    rawDescription: "CAFE",
  });
  const [series] = await db
    .insert(recurringSeries)
    .values({
      spaceId: space.spaceId,
      nameKey: "cafe",
      direction: "outflow",
      amountClusterId: payment,
      matchRule: {
        name_key: "cafe",
        amount_min_minor: expectedMinor,
        amount_max_minor: expectedMinor,
        day_window: 4,
      },
      evidenceIds: [payment],
      memberTransactionIds: [payment],
      primaryAccountId: space.accountId,
      cadence: "monthly",
      dayRule: { day: 26 },
      expectedMinor,
      currency: space.currency,
      expectedTolerancePct: 2,
      lastSeen,
      status: "early_detection",
    })
    .returning({ id: recurringSeries.id });
  if (!series) throw new Error("Missing Recurring series");
  return series.id;
}

async function bakery(space: MintedAccount) {
  const from = await insertInBase(db, space, {
    ...before,
    rawDescription: "PENDING BAKERY",
    providerTxnId: "p3",
  });
  const to = await insertInBase(db, space, {
    ...after,
    rawDescription: "BAKERY",
    providerTxnId: "q3",
  });
  return { from, to };
}

async function dismissedTie(space: MintedAccount) {
  const { one, two, to } = await cafeTie(space);
  expect((await link(space, "plaid")).moved).toEqual([]);
  const [aId, bId] = orderedIds(one, to);
  const [candidate] = await db
    .select()
    .from(duplicateCandidates)
    .where(and(eq(duplicateCandidates.aId, aId), eq(duplicateCandidates.bId, bId)));
  if (!candidate) throw new Error("Missing tie");
  expect(
    await asOwner(space)((write) => dismissDuplicate(write, space.spaceId, candidate.id)),
  ).toMatchObject({ ok: true, result: { candidateId: candidate.id, aId, bId } });
  return { one, two, to, decision: { id: candidate.id, aId, bId, status: "dismissed" } };
}

test.each(["available", "removed", "claimed"] as const)(
  "[control:B21-DISMISSED] replay skips the dismissed pair when the other pending row is %s",
  async (other) => {
    await stores.withCommittedSpace("EUR", "EUR", async (space) => {
      const { one, two, to, decision } = await dismissedTie(space);
      const independent = await bakery(space);
      if (other === "removed")
        await db.update(tx).set({ removedAt: "2026-11-01T00:00:00Z" }).where(eq(tx.id, two));
      const successor =
        other === "claimed"
          ? await insertInBase(db, space, {
              ...after,
              providerTxnId: "final2",
              pendingProviderId: "second",
            })
          : other === "removed"
            ? null
            : to;
      const result = await link(space, "plaid");
      expect(result.moved.sort()).toEqual(
        successor ? [independent.to, successor].sort() : [independent.to],
      );
      expect(result.review).toEqual([]);
      expect(await getTransactionById(db, space.spaceId, one)).toMatchObject({
        status: "pending",
        supersededById: null,
      });
      expect(await getTransactionById(db, space.spaceId, independent.to)).toMatchObject({
        notes: before.notes,
      });
      expect(await db.select().from(tx).where(eq(tx.id, two))).toMatchObject([
        { supersededById: successor },
      ]);
      expect(
        await db.select().from(duplicateCandidates).where(eq(duplicateCandidates.id, decision.id)),
      ).toMatchObject([decision]);
      expect((await link(space, "plaid")).moved).toEqual([]);
    });
  },
);

test("[control:B21-SELF] a canonical move retains a dismissal against the survivor", async () => {
  await stores.withCommittedSpace("EUR", "EUR", async (space) => {
    const { one, to, decision } = await dismissedTie(space);
    await asOwner(space)(async (write) => {
      const batch = await lockState(write, space.spaceId, [one, to]);
      const pending = batch?.state.rows.find((row) => row.id === one);
      const posted = batch?.state.rows.find((row) => row.id === to);
      if (!batch || !pending || !posted) throw new Error("Missing pair");
      const { state, locked } = batch;
      const plan = planSupersession(mergeRow(state, pending), mergeRow(state, posted));
      if (plan.kind === "refusal") throw new Error(plan.reason);
      await applyCanonicalEdits(write, space.spaceId, state, plan, locked, "supersession");
    });
    expect(await db.select().from(tx).where(eq(tx.id, one))).toMatchObject([
      { supersededById: to },
    ]);
    expect(
      await db.select().from(duplicateCandidates).where(eq(duplicateCandidates.id, decision.id)),
    ).toMatchObject([decision]);
  });
});

async function linkOutflow(space: MintedAccount, outflowId: string, feeTxnIds: string[] = []) {
  const { spaceId } = space;
  const other = { ...space, accountId: await mintAccount(db, spaceId, "EUR") };
  const inflowId = await insertInBase(db, other, { amountMinor: 1000 });
  await db.transaction((write) => linkPair(write, spaceId, { outflowId, inflowId, feeTxnIds }));
  return inflowId;
}

test("[control:B21-TIE-LEG] a tied Transfer keeps both legs and their status", async () => {
  await stores.withCommittedSpace("EUR", "EUR", async (space) => {
    const { spaceId } = space;
    const { one, two, to } = await cafeTie(space);
    const inflowTxnId = await linkOutflow(space, one);
    expect((await link(space)).moved).toEqual([]);
    const pairs = await db.select().from(transfers).where(eq(transfers.spaceId, spaceId));
    expect(pairs).toMatchObject([{ outflowTxnId: one, inflowTxnId }]);
    expect(await getTransactionById(db, spaceId, one)).toMatchObject({
      status: "pending",
      transferId: pairs[0]?.id,
    });
    expect(await getTransactionById(db, spaceId, two)).toMatchObject({ status: "pending" });
    expect(await getTransactionById(db, spaceId, to)).toMatchObject({ status: "posted" });
  });
});

test("[control:B21-TIE-LOCK] a status lock on a tie allows an independent carry", async () => {
  await stores.withCommittedSpace("EUR", "EUR", async (space) => {
    const { one } = await cafeTie(space, ["status"]);
    const { from, to } = await bakery(space);
    expect((await link(space)).moved).toEqual([to]);
    expect(await getTransactionById(db, space.spaceId, one)).toMatchObject({
      status: "pending",
      lockedFields: ["status"],
      supersededById: null,
    });
    expect(await getTransactionById(db, space.spaceId, from)).toBeNull();
    expect(await getTransactionById(db, space.spaceId, to)).toMatchObject({ notes: before.notes });
  });
});

test.each(["live", "first_sync"] as const)(
  "[control:B21-TIE] %s preserves both lifecycle states and records each tied pair once",
  async (origin) => {
    await stores.withCommittedSpace("EUR", "EUR", async (space) => {
      const { spaceId, accountId } = space;
      const { one, two, to } = await cafeTie(space);
      const run = () =>
        applyPending(stores.jobContext(crypto.randomUUID()), {
          spaceId,
          accountId,
          provider: "saltedge",
          kind: "link",
          source: { origin },
        });
      expect((await run()).moved).toEqual([]);
      const { cards, summary } = await reviewCards(db, spaceId);
      expect(summary).toMatchObject({
        total: 1,
        affectsFigures: 1,
        byKind: { needs_review: 1, duplicate: 0 },
      });
      expect(cards).toMatchObject([
        {
          kind: "needs_review",
          reason: "tie",
          id: to,
          transaction: { id: to, amountMinor: -1000 },
          ties: expect.arrayContaining(
            [one, two].map((id) =>
              expect.objectContaining({
                candidateId: expect.any(String),
                pending: expect.objectContaining({ id }),
                evidence: {
                  reason: "tie",
                  sameAmount: true,
                  daysApart: 3,
                  descriptorSimilarity: 1,
                },
              }),
            ),
          ),
        },
      ]);
      for (const id of [one, two]) {
        expect(await getTransactionById(db, spaceId, id)).toMatchObject({
          status: "pending",
          supersededById: null,
        });
      }
      expect(await getTransactionById(db, spaceId, to)).toMatchObject({
        status: "posted",
        notes: null,
      });
      expect((await run()).moved).toEqual([]);
      expect((await reviewCards(db, spaceId)).cards).toEqual(cards);
      expect(await recorded(spaceId, "duplicate_found")).toMatchObject(
        origin === "live" ? [{ band: "notify", payload: { tier: 3, count: 2 } }] : [],
      );
    });
  },
);

test.each(["tip", "later change"] as const)(
  "[control:B21-TIE-TIP] a %s shows both current amounts on each tie",
  async (change) => {
    await stores.withCommittedSpace("EUR", "EUR", async (space) => {
      const { spaceId, accountId } = space;
      const { to } = await cafeTie(space, [], change === "tip" ? -1250 : -1000);
      expect((await link(space)).moved).toEqual([]);
      if (change === "later change")
        await applyPending(stores.jobContext(crypto.randomUUID()), {
          spaceId,
          accountId,
          provider: "saltedge",
          kind: "modify",
          providerTxnId: after.providerTxnId,
          amountMinor: -1250,
          source: { origin: "live" },
        });
      const tie = {
        pending: { amountMinor: -1000 },
        evidence: { reason: "tie", sameAmount: false },
      };
      const access = { transfers: false, inbox: false, connections: false };
      const { items, summary } = REVIEW.parse(await findReview(db, spaceId, access, {}));
      expect(summary).toMatchObject({
        affectsFigures: 1,
        byKind: { duplicate: 0, needs_review: 1 },
      });
      expect(items).toMatchObject([
        {
          id: to,
          kind: "needs_review",
          reason: "tie",
          ties: [tie, tie],
          transaction: { amountMinor: -1250 },
        },
      ]);
    });
  },
);

for (const door of DOORS)
  test.each(["dismiss", "merge"] as const)(
    `[control:B21-TIE-DOORS] ${door} keeps ties out of bulk %s and accepts a single dismissal`,
    async (action) => {
      const doors = await openFourDoors(api);
      const owner = await doors.mintPerson("pending", { homeCountry: "DE", baseCurrency: "EUR" });
      try {
        const { spaceId } = owner;
        const bearer = await doors.mintKey(owner, ["transactions.read", "transactions.write"]);
        const accountId = await mintAccount(db, spaceId, "EUR");
        const space = { spaceId, accountId, userId: owner.user.id, currency: "EUR" };
        const { one, two, to } = await cafeTie(space);
        await link(space);
        const [aId, bId] = orderedIds(await insertInBase(db, space), await insertInBase(db, space));
        const id = crypto.randomUUID();
        await db.insert(duplicateCandidates).values({
          spaceId,
          id,
          aId,
          bId,
          tier: 4,
          score: 1,
          evidence: { sameAmount: true, daysApart: 0, descriptorSimilarity: 1 },
        });
        const find = async () =>
          REVIEW.parse(
            dataOf(await doors.call(door, { bearer, procedure: "duplicates.find", input: {} })),
          );
        const { items, summary } = await find();
        const selection = items.flatMap((card) =>
          card.kind === "duplicate"
            ? [
                {
                  candidateId: card.id,
                  version: card.version,
                  ...(action === "merge" ? { choice: card.a.id } : {}),
                },
              ]
            : [],
        );
        const call = { bearer, procedure: "duplicates." + action, input: { selection } };
        const result =
          action === "merge" ? await doors.confirmed(door, call) : await doors.call(door, call);
        expect(dataOf(result)).toMatchObject({ decisions: [{ candidateId: id }] });
        expect(summary).toMatchObject({
          total: 2,
          affectsFigures: 2,
          byKind: { needs_review: 1, duplicate: 1 },
        });
        const [card] = (await find()).items;
        if (card?.kind !== "needs_review" || card.reason !== "tie") throw new Error("Missing tie");
        const first = card.ties.find(({ pending }) => pending.id === one);
        if (!first) throw new Error("Missing pending candidate");
        expect(first.pending).toMatchObject({
          bookedDate: null,
          effectiveDate: before.authorizedDate,
        });
        const { candidateId } = first;
        expect(
          dataOf(
            await doors.call(door, {
              bearer,
              procedure: "duplicates.dismiss",
              input: { candidateId },
            }),
          ),
        ).toMatchObject({ candidateId });
        expect(await find()).toMatchObject({
          summary: { total: 1, affectsFigures: 1, byKind: { needs_review: 1, duplicate: 0 } },
          items: [
            { kind: "needs_review", reason: "tie", id: to, ties: [{ pending: { id: two } }] },
          ],
        });
      } finally {
        await owner.user.drop();
        await doors.close();
      }
    },
  );

test.each(["transfers", "series", "kind"] as const)(
  "[control:B21-REFUSAL] conflicting %s leave the independent pair free to carry",
  async (conflict) => {
    await stores.withCommittedSpace("EUR", "EUR", async (space) => {
      const { spaceId } = space;
      const series = () => (conflict === "series" ? insertSeries(space) : null);
      const pendingId = await insertInBase(db, space, {
        ...before,
        recurringSeriesId: await series(),
      });
      const postedId = await insertInBase(db, space, {
        ...after,
        recurringSeriesId: await series(),
        lockedFields: conflict === "kind" ? ["kind"] : [],
      });
      if (conflict !== "series") await linkOutflow(space, pendingId);
      if (conflict === "transfers") await linkOutflow(space, postedId);
      const read = () =>
        db.select().from(transfers).where(eq(transfers.spaceId, spaceId)).orderBy(transfers.id);
      const pairs = await read();
      const valid = await bakery(space);
      const review = [{ pendingId, transactionId: postedId, reason: "incompatible_links" }];
      expect(await link(space)).toMatchObject({ moved: [valid.to], review });
      expect(await link(space)).toMatchObject({ moved: [], review });
      expect(await read()).toEqual(pairs);
      expect(await getTransactionById(db, spaceId, pendingId)).toMatchObject({
        status: "pending",
        supersededById: null,
      });
      expect(await getTransactionById(db, spaceId, postedId)).toMatchObject({
        status: "posted",
        notes: null,
      });
      expect(await getTransactionById(db, spaceId, valid.to)).toMatchObject({
        notes: before.notes,
      });
      expect(await recorded(spaceId, "transaction_canonical_moved")).toMatchObject([
        { payload: { canonicalId: valid.to, loserId: valid.from } },
      ]);
    });
  },
);

test("[control:B21-SIGN] a Plaid reference with opposite signs cannot move a Transfer", async () => {
  await stores.withCommittedSpace("EUR", "EUR", async (space) => {
    const { spaceId } = space;
    const pendingId = await insertInBase(db, space, before);
    const inflowTxnId = await linkOutflow(space, pendingId);
    const postedId = await insertInBase(db, space, {
      ...after,
      pendingProviderId: before.providerTxnId,
      amountMinor: 1000,
    });
    const valid = await bakery(space);
    expect(await link(space, "plaid")).toMatchObject({
      moved: [valid.to],
      review: [{ pendingId, transactionId: postedId, reason: "opposite_sign" }],
    });
    expect(await db.select().from(transfers).where(eq(transfers.spaceId, spaceId))).toMatchObject([
      { outflowTxnId: pendingId, inflowTxnId },
    ]);
    expect(await getTransactionById(db, spaceId, postedId)).toMatchObject({
      amountMinor: 1000,
      transferId: null,
      splitsStale: false,
    });
  });
});

test("[control:B21-AUTHORIZED] a posted row can use only its authorised date for carry and FX", async () => {
  await stores.withCommittedSpace("EUR", "EUR", async (space) => {
    const { spaceId } = space;
    const pendingId = await insertInBase(db, space, before);
    const postedId = await insertInBase(db, space, { ...after, bookedDate: null });
    expect(await link(space)).toEqual({ moved: [postedId], review: [], missingRateIds: [] });
    expect(await getTransactionById(db, spaceId, pendingId)).toBeNull();
    expect(await getTransactionById(db, spaceId, postedId)).toMatchObject({
      bookedDate: null,
      effectiveDate: after.authorizedDate,
      fxRateDate: after.authorizedDate,
      notes: before.notes,
    });
  });
});

test.each(["leg", "fee", "posted leg", "posted fee", "lost fee", "reclassified fee"] as const)(
  "[control:B21-TRANSFER-AMOUNT] refuse an incompatible %s without stranding a Transfer",
  async (role) => {
    await stores.withCommittedSpace("EUR", "EUR", async (space) => {
      const { spaceId } = space;
      const fee = { method: "fee", flowType: "fees_interest" } as const;
      const pendingId = await insertInBase(db, space, {
        ...before,
        ...(role.endsWith("fee") ? fee : {}),
      });
      const postedId = await insertInBase(db, space, {
        ...after,
        pendingProviderId: before.providerTxnId,
        amountMinor: role === "lost fee" || role === "reclassified fee" ? -1000 : -1100,
        ...(role.endsWith("fee") && role !== "lost fee" ? fee : {}),
      });
      const linked = role.startsWith("posted") ? postedId : pendingId;
      const outflowTxnId = role.endsWith("fee") ? await insertInBase(db, space) : linked;
      const feeTxnIds = role.endsWith("fee") ? [linked] : [];
      const inflowTxnId = await linkOutflow(space, outflowTxnId, feeTxnIds);
      const valid = await bakery(space);
      expect(await link(space, "plaid")).toMatchObject({
        moved: [valid.to],
        review: [{ pendingId, transactionId: postedId, reason: "incompatible_links" }],
      });
      expect(await db.select().from(transfers).where(eq(transfers.spaceId, spaceId))).toMatchObject(
        [{ outflowTxnId, inflowTxnId, feeTxnIds }],
      );
      expect(await getTransactionById(db, spaceId, pendingId)).toMatchObject({
        splitsStale: false,
        supersededById: null,
        amountMinor: -1000,
      });
      expect(await getTransactionById(db, spaceId, postedId)).toMatchObject({
        splitsStale: false,
        notes: null,
      });
    });
  },
);

test("[control:B21-VALID-FEE] a compatible Provider fee follows the posted row", async () => {
  await stores.withCommittedSpace("EUR", "EUR", async (space) => {
    const { spaceId } = space;
    const fee = { providerMode: "fee", flowType: "fees_interest" } as const;
    const pendingId = await insertInBase(db, space, { ...before, ...fee });
    const postedId = await insertInBase(db, space, { ...after, ...fee });
    const outflowTxnId = await insertInBase(db, space);
    await linkOutflow(space, outflowTxnId, [pendingId]);
    expect((await link(space)).moved).toEqual([postedId]);
    expect(await db.select().from(transfers).where(eq(transfers.spaceId, spaceId))).toMatchObject([
      { outflowTxnId, feeTxnIds: [postedId] },
    ]);
  });
});

test("[control:B21-INVALID-DATE] a locked edit that removes the only date refuses just its pair", async () => {
  await stores.withCommittedSpace("EUR", "EUR", async (space) => {
    const pendingId = await insertInBase(db, space, {
      ...before,
      bookedDate: before.authorizedDate,
      authorizedDate: null,
      lockedFields: ["authorized_date"],
    });
    const postedId = await insertInBase(db, space, { ...after, bookedDate: null });
    const valid = await bakery(space);
    expect(await link(space)).toMatchObject({
      moved: [valid.to],
      review: [{ pendingId, transactionId: postedId, reason: "invalid_pair" }],
    });
    expect(await getTransactionById(db, space.spaceId, postedId)).toMatchObject({
      authorizedDate: after.authorizedDate,
      notes: null,
    });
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

test.each([true, false])(
  "[control:B21-RATE] the four B12 snapshot columns travel together (locked %p)",
  async (locked) => {
    await stores.withCommittedSpace("GBP", "EUR", async (space) => {
      const snapshot = {
        baseAmountMinor: -801,
        baseCurrency: "GBP",
        fxRate: "0.8010000000",
        fxRateDate: before.authorizedDate,
      };
      await insertInBase(db, space, {
        ...before,
        ...snapshot,
        lockedFields: locked ? ["base_amount_minor"] : [],
      });
      const id = await insertInBase(db, space, { ...after, ...NO_SNAPSHOT });
      expect(await link(space)).toMatchObject({ moved: [id], missingRateIds: [] });
      expect(await getTransactionById(db, space.spaceId, id)).toMatchObject(
        locked
          ? snapshot
          : {
              baseAmountMinor: -836,
              baseCurrency: "GBP",
              fxRate: "0.8357800000",
              fxRateDate: after.authorizedDate,
            },
      );
    });
  },
);

test("[control:B21-ABSENT] I10 a missing rate blocks the move without writing a fallback", async () => {
  await stores.withCommittedSpace("GBP", "EUR", async (space) => {
    const from = await insertInBase(db, space, {
      ...before,
      ...NO_SNAPSHOT,
      authorizedDate: "2001-01-02",
    });
    const to = await insertInBase(db, space, {
      ...after,
      ...NO_SNAPSHOT,
      authorizedDate: "2001-01-03",
    });
    expect(await link(space)).toEqual({ moved: [], missingRateIds: [to], review: [] });
    expect(await getTransactionById(db, space.spaceId, from)).toMatchObject({
      notes: before.notes,
      supersededById: null,
    });
    expect(await getTransactionById(db, space.spaceId, to)).toMatchObject({
      ...NO_SNAPSHOT,
      notes: null,
    });
    expect(await recorded(space.spaceId, "transaction_canonical_moved")).toEqual([]);
  });
});

test("[control:B21-CARRY-EDITS] I5 a concurrent replay carries User edits, Tags and dismissal memory once", async () => {
  await stores.withCommittedSpace("EUR", "EUR", async (space) => {
    const { spaceId } = space;
    const [category] = await db
      .select({ id: categories.id })
      .from(categories)
      .where(isNull(categories.spaceId))
      .limit(1);
    if (!category) throw new Error("Missing Category");
    const edits = {
      categoryId: category.id,
      merchantId: "b1800000-0000-4000-8000-000000000001",
      merchantSource: "user",
      merchantConfidence: 100,
      displayName: "Chosen name",
      flowTypeOverride: "essential_regular",
      notes: "Checked",
      recurringSeriesId: await insertSeries(space),
    } as const;
    const lockedFields = ["category_id", "flow_type_override", "merchant_id", "notes"];
    const from = await insertInBase(db, space, { ...before, ...edits, lockedFields });
    const to = await insertInBase(db, space, { ...after, notes: "From bank" });
    const peer = await insertInBase(db, space);
    const [aId, bId] = orderedIds(from, peer);
    const [nextA, nextB] = orderedIds(to, peer);
    const pair = { spaceId, tier: 4, score: 1, evidence: { sameAmount: true } } as const;
    await db.insert(duplicateCandidates).values([
      { ...pair, aId, bId, status: "dismissed" },
      { ...pair, aId: nextA, bId: nextB, status: "open" },
    ]);
    const tagId = crypto.randomUUID();
    await db.insert(tags).values({ spaceId, id: tagId, name: "Travel" });
    await db
      .insert(transactionTags)
      .values([from, to].map((transactionId) => ({ spaceId, tagId, transactionId })));
    const runs = await Promise.all([link(space), link(space)]);
    expect(runs.flatMap((run) => run.moved)).toEqual([to]);
    expect(await getTransactionById(db, spaceId, to)).toMatchObject({
      ...after,
      ...edits,
      lockedFields,
      tags: [{ id: tagId }],
    });
    expect(
      await db.select().from(transactionTags).where(eq(transactionTags.spaceId, spaceId)),
    ).toMatchObject([{ transactionId: to, tagId }]);
    expect(
      await db
        .select()
        .from(duplicateCandidates)
        .where(
          and(
            eq(duplicateCandidates.spaceId, spaceId),
            eq(duplicateCandidates.aId, nextA),
            eq(duplicateCandidates.bId, nextB),
          ),
        ),
    ).toMatchObject([{ status: "dismissed" }]);
    const late = await insertInBase(db, space, { ...before, providerTxnId: "late" });
    expect((await link(space)).moved).toEqual([]);
    expect(await getTransactionById(db, spaceId, late)).toMatchObject({ supersededById: null });
    expect(await recorded(spaceId, "transaction_canonical_moved")).toHaveLength(1);
  });
});

test("[control:B21-CARRY-LINKS] a Transfer, rejection and dismissed pair follow the new ID once", async () => {
  await stores.withCommittedSpace("EUR", "EUR", async (space) => {
    const { spaceId } = space;
    const from = await insertInBase(db, space, before);
    const to = await insertInBase(db, space, after);
    const other = { ...space, accountId: await mintAccount(db, spaceId, "EUR") };
    const inflowId = await insertInBase(db, other, { amountMinor: 1000 });
    await db.transaction((write) => linkPair(write, spaceId, { outflowId: from, inflowId }));
    const peer = await insertInBase(db, other, { amountMinor: 1000 });
    const dismissed = await insertInBase(db, space);
    const pair = (a: string, b: string) => {
      const [aId, bId] = orderedIds(a, b);
      return { spaceId, aId, bId };
    };
    await db.insert(rejectedTransfers).values(pair(from, peer));
    await db.insert(duplicateCandidates).values({
      ...pair(from, dismissed),
      status: "dismissed",
      tier: 4,
      score: 1,
      evidence: { sameAmount: true },
    });
    expect((await link(space)).moved).toEqual([to]);
    expect((await link(space)).moved).toEqual([]);
    expect(await db.select().from(transfers).where(eq(transfers.spaceId, spaceId))).toMatchObject([
      { outflowTxnId: to, inflowTxnId: inflowId, fxRateDate: after.authorizedDate },
    ]);
    expect(
      await db.select().from(rejectedTransfers).where(eq(rejectedTransfers.spaceId, spaceId)),
    ).toMatchObject([pair(to, peer)]);
    expect(
      await db.select().from(duplicateCandidates).where(eq(duplicateCandidates.spaceId, spaceId)),
    ).toMatchObject([{ ...pair(to, dismissed), status: "dismissed" }]);
  });
});

test("[control:B21-COMPATIBLE] a compatible same-ID change refreshes money once and skips unstable pending IDs", async () => {
  await stores.withCommittedSpace("EUR", "EUR", async (space) => {
    const { spaceId, accountId } = space;
    const from = await insertInBase(db, space, before);
    const to = await insertInBase(db, space, after);
    const modify = (providerTxnId: string) =>
      applyPending(stores.jobContext(crypto.randomUUID()), {
        spaceId,
        accountId,
        provider: "saltedge",
        kind: "modify",
        providerTxnId,
        amountMinor: -1111,
        source: { origin: "live" },
      });
    await modify(before.providerTxnId);
    await modify(after.providerTxnId);
    await modify(after.providerTxnId);
    expect(await getTransactionById(db, spaceId, from)).toMatchObject({ amountMinor: -1000 });
    expect(await getTransactionById(db, spaceId, to)).toMatchObject({
      amountMinor: -1111,
      baseAmountMinor: -1111,
      fxRateDate: after.authorizedDate,
      splitsStale: false,
    });
    expect(await recorded(spaceId, "transaction_updated")).toHaveLength(1);
  });
});

test.each(["modify", "link"] as const)(
  "holding a Split purchase on %s refreshes its unlocked refund and records one update per row",
  async (kind) => {
    await stores.withCommittedSpace("GBP", "EUR", async (space) => {
      const { spaceId, accountId } = space;
      const purchaseRate = {
        merchantId: "b1800000-0000-4000-8000-000000000001",
        merchantSource: "exact",
        merchantConfidence: 100,
        baseCurrency: "GBP",
        fxRate: "0.8382000000",
        fxRateDate: "2026-10-26",
      } as const;
      const providerTxnId = "split-purchase";
      const purchase = await insertInBase(db, space, {
        ...purchaseRate,
        providerTxnId,
        bookedDate: purchaseRate.fxRateDate,
        baseAmountMinor: -838,
        rawDescription: after.rawDescription,
      });
      await db.insert(transactionSplits).values({
        spaceId,
        transactionId: purchase,
        currency: "EUR",
        amountMinor: -1000,
      });
      const credit = {
        ...purchaseRate,
        amountMinor: 1000,
        baseAmountMinor: 838,
        bookedDate: "2026-10-29",
        kind: "refund",
        flowType: "refund",
      } as const;
      const refund = await insertInBase(db, space, { ...credit, providerTxnId: "credit" });
      const locked = await insertInBase(db, space, {
        ...credit,
        providerTxnId: "locked",
        lockedFields: ["kind", "flow_type", "base_amount_minor"],
      });
      if (kind === "link")
        await insertInBase(db, space, {
          ...before,
          ...purchaseRate,
          amountMinor: -900,
          baseAmountMinor: -754,
        });
      const apply = () =>
        kind === "link"
          ? link(space)
          : applyPending(stores.jobContext(crypto.randomUUID()), {
              spaceId,
              accountId,
              provider: "plaid",
              source: { origin: "live" },
              kind,
              providerTxnId,
              amountMinor: -1300,
            });
      expect((await apply()).review).toEqual([{ transactionId: purchase, reason: "splits_stale" }]);
      expect(await getTransactionById(db, spaceId, purchase)).toMatchObject({
        amountMinor: -1000,
        splitsStale: true,
        splits: [{ amountMinor: -1000 }],
      });
      expect(await getTransactionById(db, spaceId, refund)).toMatchObject({
        kind: "standard",
        flowType: "income",
        baseCurrency: "GBP",
        baseAmountMinor: 836,
        fxRate: "0.8357800000",
        fxRateDate: credit.bookedDate,
      });
      expect(await getTransactionById(db, spaceId, locked)).toMatchObject(credit);
      await apply();
      const updates = await recorded(spaceId, "transaction_updated");
      expect(updates).toHaveLength(2);
      expect(updates).toEqual(
        expect.arrayContaining(
          [purchase, refund].map((transactionId) =>
            expect.objectContaining({ payload: expect.objectContaining({ transactionId }) }),
          ),
        ),
      );
    });
  },
);

test("[control:B21-FLIP] a purchase sign change refreshes only unlocked dependent refunds", async () => {
  await stores.withCommittedSpace("EUR", "EUR", async (space) => {
    const { spaceId, accountId } = space;
    const merchant = {
      merchantId: "b1800000-0000-4000-8000-000000000001",
      merchantSource: "exact",
      merchantConfidence: 100,
    } as const;
    const providerTxnId = "p-flip";
    const purchase = await insertInBase(db, space, {
      ...merchant,
      providerTxnId,
      bookedDate: "2026-10-26",
      amountMinor: -1000,
    });
    const credit = { ...merchant, amountMinor: 1000, kind: "refund", flowType: "refund" } as const;
    const refund = await insertInBase(db, space, { ...credit, providerTxnId: "r-flip" });
    const lockedFields = ["kind", "flow_type"];
    const locked = await insertInBase(db, space, {
      ...credit,
      providerTxnId: "r-locked",
      lockedFields,
    });
    const modify = (amountMinor: number) =>
      applyPending(stores.jobContext(crypto.randomUUID()), {
        spaceId,
        accountId,
        provider: "plaid",
        source: { origin: "live" },
        kind: "modify",
        providerTxnId,
        amountMinor,
      });
    await modify(1000);
    expect(await getTransactionById(db, spaceId, purchase)).toMatchObject({ amountMinor: 1000 });
    expect(await getTransactionById(db, spaceId, locked)).toMatchObject({
      ...credit,
      lockedFields,
    });
    const updated = await getTransactionById(db, spaceId, refund);
    expect([updated?.kind, updated?.flowType]).toEqual(["standard", "income"]);
    await modify(-1000);
    expect(await getTransactionById(db, spaceId, refund)).toMatchObject(credit);
  });
});

function asOwner({ userId, spaceId }: MintedAccount): Transact {
  return (work) =>
    api.transaction(async (write) => {
      await write.execute(rlsContextStatement(userPrincipal(userId, spaceId)));
      const result = await work(write);
      expect(await write.execute(sql`select current_user as role`)).toMatchObject([
        { role: "authenticated" },
      ]);
      return result;
    });
}

function userContext(space: MintedAccount) {
  const ctx = stores.jobContext(crypto.randomUUID());
  return {
    ...ctx,
    withTransaction: createRecordedTransaction({
      correlationId: ctx.correlationId,
      actor: { actorKind: "user", actorId: space.userId, door: "trpc" },
      transact: asOwner(space),
      triggerChildrenAndWait: ctx.triggerChildrenAndWait,
    }),
  };
}

test("[control:B21-CARRY-SPACE] only the owner can carry an Inbox link and see the stale posted amount", async () => {
  await stores.withCommittedSpace("EUR", "EUR", async (space) => {
    const { accountId, spaceId } = space;
    const from = await insertInBase(db, space, before);
    const to = await insertInBase(db, space, { ...after, amountMinor: -1250 });
    const id = crypto.randomUUID();
    const inboxItemId = crypto.randomUUID();
    const path = spaceId + "/inbox/" + inboxItemId + ".pdf";
    await db.insert(inboxItems).values({
      id: inboxItemId,
      spaceId,
      filePaths: [path],
      source: "upload",
      type: "receipt",
      status: "matched",
    });
    await db
      .insert(attachments)
      .values({ id, spaceId, path, kind: "receipt", transactionId: from, inboxItemId });
    const command = {
      spaceId,
      accountId,
      kind: "link",
      provider: "saltedge",
      source: { origin: "live" },
    } as const;
    await stores.withCommittedSpace("EUR", "EUR", async (other) => {
      await expect(link({ ...other, accountId })).rejects.toThrow("Account unavailable");
      await expect(applyPending(userContext(other), command)).rejects.toThrow(
        "Account unavailable",
      );
      await asOwner(other)(async (write) => {
        await expect(
          moveCanonical(write, spaceId, from, to, "supersession", undefined, moveLedgerAttachments),
        ).rejects.toThrow("Transfer leg unavailable");
        expect(await write.select().from(attachments).where(eq(attachments.id, id))).toEqual([]);
      });
      expect(await applyPending(userContext(space), command)).toMatchObject({
        moved: [to],
        review: [{ transactionId: to, reason: "splits_stale" }],
      });
      await asOwner(space)(async (write) => {
        expect(await getTransactionById(write, spaceId, from)).toBeNull();
        expect((await reviewCards(write, spaceId)).cards).toMatchObject([
          {
            kind: "splits_stale",
            reason: "amount_changed",
            id: to,
            transaction: { amountMinor: -1250 },
          },
        ]);
        expect(await getTransactionById(write, spaceId, to)).toMatchObject({
          attachments: [{ id, inboxItemId, path }],
        });
        await expect(
          moveLedgerAttachments(write, spaceId, from, to, [id], "forward"),
        ).rejects.toThrow("Incomplete canonical Attachment move");
        expect(await write.execute(sql`select current_user as role`)).toMatchObject([
          { role: "authenticated" },
        ]);
      });
      await asOwner(other)(async (write) => {
        expect(await write.select().from(tx).where(eq(tx.id, from))).toEqual([]);
        expect((await reviewCards(write, spaceId)).cards).toEqual([]);
        await expect(
          moveLedgerAttachments(write, spaceId, from, to, [id], "forward"),
        ).rejects.toThrow("Invalid canonical pair");
        expect(await write.execute(sql`select current_user as role`)).toMatchObject([
          { role: "authenticated" },
        ]);
      });
    });
    expect(await db.select().from(attachments).where(eq(attachments.id, id))).toMatchObject([
      { transactionId: to, spaceId, inboxItemId, path },
    ]);
  });
});

function reset(
  { spaceId, accountId }: MintedAccount,
  asOf: string,
  currentPendingIds: string[] = [],
) {
  return applyPending(stores.jobContext(crypto.randomUUID()), {
    spaceId,
    accountId,
    provider: "saltedge",
    kind: "reset",
    asOf,
    currentPendingIds,
    source: { origin: "live" },
  });
}

test("[control:B21-DROP] a dropped pending payment carries its edit and Tag when it posts two days later", async () => {
  await stores.withCommittedSpace("EUR", "EUR", async (space) => {
    const { spaceId } = space;
    const pending = await insertInBase(db, space, {
      ...before,
      providerTxnId: null,
      lockedFields: ["notes"],
    });
    const tagId = crypto.randomUUID();
    await db.insert(tags).values({ spaceId, id: tagId, name: "Lunch" });
    await db.insert(transactionTags).values({ spaceId, tagId, transactionId: pending });
    await reset(space, "2026-10-26", [pending]);
    await reset(space, "2026-10-27");
    expect(await getTransactionById(db, spaceId, pending)).toMatchObject({ status: "pending" });
    const posted = await insertInBase(db, space, {
      ...after,
      authorizedDate: "2026-10-28",
      bookedDate: "2026-10-28",
    });
    expect((await reset(space, "2026-10-28")).moved).toEqual([posted]);
    expect((await reset(space, "2026-10-28")).moved).toEqual([]);
    expect(await getTransactionById(db, spaceId, posted)).toMatchObject({
      notes: before.notes,
      lockedFields: ["notes"],
      tags: [{ id: tagId }],
    });
    expect(await db.select().from(tx).where(eq(tx.id, pending))).toMatchObject([
      { supersededById: posted, removedAt: null },
    ]);
  });
});

test("[control:B21-EXPIRE] only missing rows past day seven expire and edited history remains available for recovery", async () => {
  await stores.withCommittedSpace("EUR", "EUR", async (space) => {
    const { spaceId } = space;
    const row = { ...before, providerTxnId: null, notes: null, authorizedDate: "2026-10-23" };
    const edited = await insertInBase(db, space, {
      ...row,
      notes: "Save",
      lockedFields: ["notes"],
    });
    const plain = await insertInBase(db, space, row);
    const present = await insertInBase(db, space, row);
    const read = (id: string) => getTransactionById(db, spaceId, id);
    await reset(space, "2026-10-30");
    expect(await read(edited)).toMatchObject({ status: "pending", notes: "Save" });
    const expire = () => reset(space, "2026-10-31", [present]);
    expect((await expire()).review).toEqual([{ transactionId: edited, reason: "pending_expired" }]);
    expect((await expire()).review).toEqual([]);
    expect(await read(present)).toMatchObject({ status: "pending" });
    expect(await read(plain)).toBeNull();
    expect(await read(edited)).toBeNull();
    const [expired] = await db.select().from(tx).where(eq(tx.id, edited));
    expect(expired).toMatchObject({
      status: "excluded",
      supersededById: null,
      mergedIntoId: null,
      notes: "Save",
      lockedFields: ["notes"],
    });
    expect(Date.parse(expired?.removedAt ?? "")).toBe(Date.parse("2026-10-31T00:00:00Z"));
    expect(await recorded(spaceId, "transaction_needs_review")).toMatchObject([
      { payload: { transactionId: edited, reason: "pending_expired" } },
    ]);
  });
});

test("[control:B21-RESET-SPACE] a foreign pending ID cannot make the current set look empty", async () => {
  await stores.withCommittedSpace("EUR", "EUR", async (owner) => {
    await stores.withCommittedSpace("EUR", "EUR", async (other) => {
      const row = { ...before, authorizedDate: "2026-10-23", providerTxnId: null };
      const local = await insertInBase(db, owner, row);
      const foreign = await insertInBase(db, other, row);
      await expect(reset(owner, "2026-10-31", [foreign])).rejects.toThrow(
        "Pending set unavailable",
      );
      expect(await getTransactionById(db, owner.spaceId, local)).toMatchObject({
        status: "pending",
      });
      expect(await getTransactionById(db, other.spaceId, foreign)).toMatchObject({
        status: "pending",
      });
    });
  });
});

async function holdLinkedRow(
  context: Parameters<typeof applyPending>[0],
  spaceId: string,
  id: string,
) {
  const row = await getTransactionById(db, spaceId, id);
  if (!row?.providerTxnId || row.amountMinor === null) throw new Error("Missing Provider row");
  const result = await applyPending(context, {
    spaceId,
    accountId: row.accountId,
    provider: "plaid",
    source: { origin: "live" },
    kind: "modify",
    providerTxnId: row.providerTxnId,
    amountMinor: row.amountMinor + 1,
  });
  expect(result.review).toEqual([{ transactionId: id, reason: "splits_stale" }]);
  expect(await getTransactionById(db, spaceId, id)).toMatchObject({
    amountMinor: row.amountMinor,
    splitsStale: true,
  });
}

test.each([
  ["reset", "ordinary"],
  ["remove", "ordinary"],
  ["remove", "held leg"],
  ["reset", "held leg"],
  ["remove", "held opposite"],
  ["reset", "locked opposite"],
  ["remove", "locked opposite"],
] as const)(
  "[control:B21-REMOVE-LEG] %s detaches a Transfer leg and preserves the other Account (%s)",
  async (kind, state) => {
    await stores.withCommittedSpace("EUR", "EUR", async (space) => {
      const { spaceId, accountId } = space;
      const pending = { status: "pending", authorizedDate: "2026-10-23" } as const;
      const leg = await insertInBase(db, space, {
        providerTxnId: "leg",
        ...(kind === "reset" ? pending : {}),
      });
      const fee = await insertInBase(db, space, {
        providerTxnId: "fee",
        method: "fee",
        flowType: "fees_interest",
        amountMinor: -20,
      });
      const opposite = await linkOutflow(space, leg, [fee]);
      const context = userContext(space);
      const kindLocked = state === "locked opposite";
      if (kindLocked)
        await db
          .update(tx)
          .set({ lockedFields: ["kind"] })
          .where(eq(tx.id, opposite));
      if (state === "held leg") await holdLinkedRow(context, spaceId, leg);
      if (state === "held opposite") {
        await db.update(tx).set({ providerTxnId: "opposite" }).where(eq(tx.id, opposite));
        await holdLinkedRow(context, spaceId, opposite);
      }
      const key = { spaceId, accountId, source: { origin: "live" } } as const;
      if (kind === "reset") {
        const plain = await insertInBase(db, space, pending);
        const result = await applyPending(context, {
          ...key,
          kind,
          provider: "saltedge",
          asOf: "2026-10-31",
          currentPendingIds: [],
        });
        expect(result.review).toEqual([{ transactionId: leg, reason: "pending_expired" }]);
        expect(await getTransactionById(db, spaceId, plain)).toBeNull();
        expect(await db.select().from(tx).where(eq(tx.id, plain))).toMatchObject([
          { status: "excluded", removedAt: expect.any(String) },
        ]);
      } else {
        const old = await insertInBase(db, space, { providerTxnId: "old", mergedIntoId: leg });
        await applyPending(context, {
          ...key,
          kind,
          provider: "plaid",
          providerTxnId: "old",
          removedAt: "2026-10-31T00:00:00Z",
        });
        expect(await db.select().from(tx).where(eq(tx.id, old))).toMatchObject([
          { mergedIntoId: leg, removedAt: null },
        ]);
      }
      expect(await getTransactionById(db, spaceId, leg)).toBeNull();
      expect(await db.select().from(tx).where(eq(tx.id, leg))).toMatchObject([
        {
          transferId: null,
          kind: "standard",
          status: kind === "reset" ? "excluded" : "posted",
          removedAt: expect.any(String),
          splitsStale: state === "held leg",
        },
      ]);
      expect(await db.select().from(transfers).where(eq(transfers.spaceId, spaceId))).toEqual([]);
      expect(await getTransactionById(db, spaceId, opposite)).toMatchObject({
        transferId: null,
        kind: kindLocked ? "transfer" : "standard",
        lockedFields: kindLocked ? ["kind"] : [],
        flowType: kindLocked ? "transfer" : "income",
        splitsStale: state === "held opposite",
      });
      expect(await getTransactionById(db, spaceId, fee)).toMatchObject({
        flowType: "fees_interest",
      });
      expect(await recorded(spaceId, "transfer_unlinked")).toHaveLength(1);
    });
  },
);

test("[control:B21-LOCKED-LEG] removal retires a synthetic mirror and preserves both locked kinds", async () => {
  await stores.withCommittedSpace("EUR", "EUR", async (space) => {
    const { spaceId, accountId } = space;
    const leg = await insertInBase(db, space, { providerTxnId: "leg" });
    const other = await mintAccount(db, spaceId, "EUR");
    await db.transaction((write) =>
      linkMirror(
        write,
        spaceId,
        { transactionId: leg, accountId: other, amountMinor: 1000 },
        { requestId: crypto.randomUUID(), triggerAfterCommit: () => {} },
      ),
    );
    const [pair] = await db.select().from(transfers).where(eq(transfers.spaceId, spaceId));
    if (!pair) throw new Error("Missing Transfer");
    await db
      .update(tx)
      .set({ lockedFields: ["kind"] })
      .where(eq(tx.transferId, pair.id));
    await applyPending(userContext(space), {
      spaceId,
      accountId,
      source: { origin: "live" },
      provider: "plaid",
      kind: "remove",
      providerTxnId: "leg",
      removedAt: "2026-10-31T00:00:00Z",
    });
    for (const id of [leg, pair.inflowTxnId]) {
      expect(await db.select().from(tx).where(eq(tx.id, id))).toMatchObject([
        {
          synthetic: id === pair.inflowTxnId,
          transferId: null,
          kind: "transfer",
          lockedFields: ["kind"],
          removedAt: expect.any(String),
        },
      ]);
    }
    expect(await db.select().from(transfers).where(eq(transfers.id, pair.id))).toEqual([]);
    expect(await recorded(spaceId, "transfer_unlinked")).toHaveLength(1);
  });
});

test.each([
  ["reset", "none"],
  ["remove", "none"],
  ["remove", "other"],
  ["remove", "outflow"],
  ["remove", "fee"],
] as const)(
  "[control:B21-REMOVE-FEE] %s detaches a Transfer fee and keeps the pair (held row %s)",
  async (kind, held) => {
    await stores.withCommittedSpace("EUR", "EUR", async (space) => {
      const { spaceId, accountId } = space;
      const feeFields = { method: "fee", flowType: "fees_interest", amountMinor: -20 } as const;
      const fee = await insertInBase(db, space, {
        ...feeFields,
        providerTxnId: "fee",
        status: kind === "reset" ? "pending" : "posted",
        authorizedDate: "2026-10-23",
      });
      const other = await insertInBase(db, space, { ...feeFields, providerTxnId: "other" });
      const outflowTxnId = await insertInBase(db, space, { providerTxnId: "outflow" });
      const inflowTxnId = await linkOutflow(space, outflowTxnId, [fee, other]);
      const context = stores.jobContext(crypto.randomUUID());
      const linked = { fee, other, outflow: outflowTxnId };
      if (held !== "none") await holdLinkedRow(context, spaceId, linked[held]);
      if (kind === "reset") {
        expect((await reset(space, "2026-10-31")).review).toEqual([
          { transactionId: fee, reason: "pending_expired" },
        ]);
        expect(await recorded(spaceId, "transaction_needs_review")).toMatchObject([
          { payload: { transactionId: fee, reason: "pending_expired" } },
        ]);
      } else {
        await applyPending(context, {
          spaceId,
          accountId,
          kind,
          provider: "plaid",
          source: { origin: "live" },
          providerTxnId: "fee",
          removedAt: "2026-10-31T00:00:00Z",
        });
      }
      expect(await getTransactionById(db, spaceId, fee)).toBeNull();
      expect(await db.select().from(tx).where(eq(tx.id, fee))).toMatchObject([
        { removedAt: expect.any(String) },
      ]);
      expect(await db.select().from(transfers).where(eq(transfers.spaceId, spaceId))).toMatchObject(
        [{ outflowTxnId, inflowTxnId, feeTxnIds: [other] }],
      );
      if (held !== "none")
        expect(await db.select().from(tx).where(eq(tx.id, linked[held]))).toMatchObject([
          { splitsStale: true },
        ]);
    });
  },
);

test("[control:B21-HELD-FEE] neither a new Transfer nor an existing pair accepts a new held fee", async () => {
  await stores.withCommittedSpace("EUR", "EUR", async (space) => {
    const { spaceId } = space;
    const fee = await insertInBase(db, space, {
      providerTxnId: "held",
      method: "fee",
      flowType: "fees_interest",
      amountMinor: -20,
      splitsStale: true,
    });
    const outflowId = await insertInBase(db, space);
    const other = { ...space, accountId: await mintAccount(db, spaceId, "EUR") };
    const inflowId = await insertInBase(db, other, { amountMinor: 1000 });
    const link = (feeTxnIds: string[]) =>
      db.transaction((write) => linkPair(write, spaceId, { outflowId, inflowId, feeTxnIds }));
    await expect(link([fee])).rejects.toThrow("Transfer leg unavailable");
    await link([]);
    const [pair] = await db.select().from(transfers).where(eq(transfers.spaceId, spaceId));
    if (!pair) throw new Error("Missing Transfer");
    await expect(
      db.transaction((write) => setTransferFees(write, spaceId, pair.id, [fee])),
    ).rejects.toThrow("Transfer leg unavailable");
    expect(await db.select().from(transfers).where(eq(transfers.id, pair.id))).toMatchObject([
      { outflowTxnId: outflowId, inflowTxnId: inflowId, feeTxnIds: [] },
    ]);
  });
});

test("[control:B21-LATE-FETCH] day eight links a timely posting before expiring the remaining missing rows", async () => {
  await stores.withCommittedSpace("EUR", "EUR", async (space) => {
    const pending = await insertInBase(db, space, {
      ...before,
      providerTxnId: null,
      authorizedDate: "2026-10-23",
      lockedFields: ["notes"],
    });
    const posted = await insertInBase(db, space, {
      ...after,
      authorizedDate: "2026-10-25",
      bookedDate: "2026-10-25",
    });
    const plain = await insertInBase(db, space, {
      status: "pending",
      authorizedDate: "2026-10-23",
      amountMinor: -9000,
    });
    const result = await reset(space, "2026-10-31");
    expect(result).toEqual({ moved: [posted], review: [], missingRateIds: [] });
    expect(await getTransactionById(db, space.spaceId, posted)).toMatchObject({
      notes: before.notes,
      lockedFields: ["notes"],
    });
    expect(await db.select().from(tx).where(eq(tx.id, pending))).toMatchObject([
      { supersededById: posted, removedAt: null },
    ]);
    expect(await getTransactionById(db, space.spaceId, plain)).toBeNull();
    expect(await recorded(space.spaceId, "transaction_needs_review")).toEqual([]);
  });
});

test("[control:B21-VISIBLE-SET] a superseded pending ID cannot belong to the current set", async () => {
  await stores.withCommittedSpace("EUR", "EUR", async (space) => {
    const posted = await insertInBase(db, space, after);
    const hidden = await insertInBase(db, space, { ...before, supersededById: posted });
    await expect(reset(space, "2026-10-31", [hidden])).rejects.toThrow("Pending set unavailable");
    expect(await db.select().from(tx).where(eq(tx.id, hidden))).toMatchObject([
      { supersededById: posted, removedAt: null },
    ]);
  });
});

test.each(["reset", "remove"] as const)(
  "[control:B21-INPUT-DATE] an empty Account cannot hide an invalid %s date",
  async (kind) => {
    await stores.withCommittedSpace("EUR", "EUR", async (space) => {
      const { spaceId, accountId } = space;
      const operation =
        kind === "reset"
          ? reset(space, "not-a-date")
          : applyPending(stores.jobContext(crypto.randomUUID()), {
              spaceId,
              accountId,
              kind,
              provider: "plaid",
              source: { origin: "live" },
              providerTxnId: "absent",
              removedAt: "not-a-timestamp",
            });
      await expect(operation).rejects.toThrow(ZodError);
    });
  },
);
