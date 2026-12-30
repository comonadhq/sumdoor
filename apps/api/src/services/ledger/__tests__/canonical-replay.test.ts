import { afterAll, expect, test } from "bun:test";

import { listLinkCandidates } from "@sumdoor/db/queries/accounts";
import { createImportBatch } from "@sumdoor/db/queries/import-batches";
import { getTransactionById, listTransactions } from "@sumdoor/db/queries/transactions";
import {
  attachments,
  duplicateCandidates,
  inboxItems,
  rejectedTransfers,
  transactions as t,
  transactionSplits,
  transfers,
} from "@sumdoor/db/schema";
import { assignOverlaps, orderedIds } from "@sumdoor/ledger/candidates";
import { scoreDuplicateCandidate } from "@sumdoor/matching";
import { eq, sql } from "drizzle-orm";

import { openDatabase, userPrincipal } from "../../../__tests__/harness";
import { confirmedSeries } from "../../../__tests__/series-fixture";
import { rlsContextStatement } from "../../../api/roles";
import {
  confirmMerge,
  detectDuplicates,
  duplicateRules,
  eligibleForSaltEdgeDuplicate,
  previewMerge,
} from "../duplicates";
import { applyPending } from "../pending";
import { reportRows } from "../read-contracts";
import { openSuggestions } from "../transfer-reads";
import { detectTransfers, linkPair, moveCanonical } from "../transfers";
import { mergeReceipt } from "./confirmed-merge";
import { openRecomputeStores } from "./recompute-commits";
import { insertInBase, type MintedAccount } from "./recompute-fixture";
import { mintAccount } from "./snapshot-fixture";

const stores = openRecomputeStores(3);
const db = stores.owner;
const api = openDatabase();
afterAll(() => api.$client.end());
afterAll(() => stores.close());

function replay(
  { spaceId, accountId }: MintedAccount,
  providerTxnId: string,
  amountMinor: number,
  provider: "saltedge" | "plaid" = "plaid",
) {
  return applyPending(stores.jobContext(crypto.randomUUID()), {
    spaceId,
    accountId,
    provider,
    source: { origin: "live" },
    kind: "modify",
    providerTxnId,
    amountMinor,
  });
}

async function chain(space: MintedAccount, lockedFields: string[] = []) {
  const canonical = await insertInBase(db, space, {
    providerTxnId: "survivor",
    rawDescription: "Station",
    lockedFields,
  });
  const loser = await insertInBase(db, space, { providerTxnId: "old", mergedIntoId: canonical });
  const pending = await insertInBase(db, space, {
    providerTxnId: "hold",
    status: "pending",
    supersededById: loser,
  });
  return { pending, loser, canonical };
}

async function stored(id: string) {
  const [row] = await db.select().from(t).where(eq(t.id, id));
  return row;
}

test("[control:B21-FORWARD] a modification follows supersession and merge without rewriting either predecessor", async () => {
  await stores.withCommittedSpace("EUR", "EUR", async (space) => {
    const { pending, loser, canonical } = await chain(space);
    const before = await Promise.all([stored(pending), stored(loser)]);
    await replay(space, "hold", -1234);
    expect(await getTransactionById(db, space.spaceId, canonical)).toMatchObject({
      providerTxnId: "survivor",
      amountMinor: -1234,
      baseAmountMinor: -1234,
    });
    const once = await stored(canonical);
    await replay(space, "old", -1234);
    expect(await stored(canonical)).toEqual(once);
    expect(await Promise.all([stored(pending), stored(loser)])).toEqual(before);
  });
});

function remove(
  { spaceId, accountId }: MintedAccount,
  providerTxnId: string,
  provider: "plaid" | "saltedge" = "plaid",
) {
  return applyPending(stores.jobContext(crypto.randomUUID()), {
    spaceId,
    accountId,
    provider,
    source: { origin: "live" },
    kind: "remove",
    providerTxnId,
    removedAt: "2026-10-31T14:00:00.000Z",
  });
}

test("[control:B21-TOMBSTONE] removal refreshes dependent credits once and no old ID can restore the purchase", async () => {
  await stores.withCommittedSpace("EUR", "EUR", async (space) => {
    const { pending, loser, canonical } = await chain(space);
    const merchant = {
      merchantId: "b1800000-0000-4000-8000-000000000001",
      merchantSource: "exact",
      merchantConfidence: 100,
    } as const;
    await db
      .update(t)
      .set({ ...merchant, bookedDate: "2026-10-26" })
      .where(eq(t.id, canonical));
    const credit = { ...merchant, amountMinor: 1000, kind: "refund", flowType: "refund" } as const;
    const refund = await insertInBase(db, space, credit);
    const locked = await insertInBase(db, space, {
      ...credit,
      lockedFields: ["kind", "flow_type"],
    });
    const before = await Promise.all([stored(pending), stored(loser)]);
    await remove(space, "hold");
    expect(await getTransactionById(db, space.spaceId, canonical)).toBeNull();
    const tombstone = await stored(canonical);
    expect(Date.parse(tombstone?.removedAt ?? "")).toBe(Date.parse("2026-10-31T14:00:00Z"));
    expect(await stored(refund)).toMatchObject({ kind: "standard", flowType: "income" });
    expect(await stored(locked)).toMatchObject(credit);
    await remove(space, "old");
    await replay(space, "hold", -600);
    await replay(space, "survivor", -600);
    expect(await stored(canonical)).toEqual(tombstone);
    expect(await Promise.all([stored(pending), stored(loser)])).toEqual(before);
  });
});

test("[control:B21-FLAG] only the owner's confirmed Salt Edge merge permits a duplicate flag", () => {
  const canonical = {
    id: "first",
    providerTxnId: "posted-a",
    spaceId: "one",
    accountId: "cash",
    provider: "saltedge",
    synthetic: false,
    status: "posted",
  } as const;
  const loser = {
    ...canonical,
    id: "second",
    providerTxnId: "posted-b",
    mergedIntoId: canonical.id,
  };
  const confirmed = { kind: "confirmed", tier: 3, ownerId: "owner", actorId: "owner" } as const;
  expect(eligibleForSaltEdgeDuplicate(confirmed, canonical, loser)).toBe(true);
  expect(eligibleForSaltEdgeDuplicate({ ...confirmed, actorId: "other" }, canonical, loser)).toBe(
    false,
  );
  expect(eligibleForSaltEdgeDuplicate({ ...confirmed, kind: "preview" }, canonical, loser)).toBe(
    false,
  );
  expect(eligibleForSaltEdgeDuplicate({ ...confirmed, kind: "dismissed" }, canonical, loser)).toBe(
    false,
  );
  for (const tier of [1, 1.5, 2, "2b"] as const) {
    expect(eligibleForSaltEdgeDuplicate({ kind: "automatic", tier }, canonical, loser)).toBe(false);
  }
  for (const provider of ["plaid", "manual", "csv"] as const) {
    expect(eligibleForSaltEdgeDuplicate(confirmed, { ...canonical, provider }, loser)).toBe(false);
    expect(eligibleForSaltEdgeDuplicate(confirmed, canonical, { ...loser, provider })).toBe(false);
    expect(
      eligibleForSaltEdgeDuplicate(confirmed, { ...canonical, provider }, { ...loser, provider }),
    ).toBe(false);
  }
  expect(eligibleForSaltEdgeDuplicate(confirmed, canonical, { ...loser, mergedIntoId: null })).toBe(
    false,
  );
  expect(eligibleForSaltEdgeDuplicate(confirmed, canonical, { ...loser, spaceId: "other" })).toBe(
    false,
  );
  expect(
    eligibleForSaltEdgeDuplicate(confirmed, canonical, { ...loser, providerTxnId: null }),
  ).toBe(false);
});

test("[control:B21-LOCKED-REPLAY] a forwarded amount respects the survivor's locks before checking its Splits", async () => {
  await stores.withCommittedSpace("EUR", "EUR", async (space) => {
    const { canonical } = await chain(space, ["amount_minor"]);
    await db.insert(transactionSplits).values({
      spaceId: space.spaceId,
      transactionId: canonical,
      amountMinor: -1000,
      currency: "EUR",
    });
    const read = () => getTransactionById(db, space.spaceId, canonical);
    const before = await read();
    await replay(space, "hold", -1300);
    expect(await read()).toEqual(before);
    await db.update(t).set({ lockedFields: [] }).where(eq(t.id, canonical));
    const results = await Promise.all([replay(space, "hold", -1300), replay(space, "old", -1300)]);
    expect(results.flatMap((result) => result.review)).toEqual([
      { transactionId: canonical, reason: "splits_stale" },
    ]);
    expect(await read()).toMatchObject({
      splitsStale: true,
      amountMinor: -1000,
      splits: [{ amountMinor: -1000 }],
    });
    await remove(space, "old");
    expect(await read()).toBeNull();
    expect(await stored(canonical)).toMatchObject({ splitsStale: true, amountMinor: -1000 });
  });
});

test("[control:B21-PATH-REFUSAL] cycles and a hop outside the Account reject both changes without partial writes", async () => {
  await stores.withCommittedSpace("EUR", "EUR", async (space) => {
    const { canonical, pending } = await chain(space);
    const refuse = async (target: string, reason: string) => {
      await db.update(t).set({ mergedIntoId: target }).where(eq(t.id, canonical));
      const rows = () => db.select().from(t).where(eq(t.spaceId, space.spaceId)).orderBy(t.id);
      const before = await rows();
      await expect(replay(space, "hold", -800)).rejects.toThrow(reason);
      await expect(remove(space, "old")).rejects.toThrow(reason);
      expect(await rows()).toEqual(before);
    };
    await refuse(pending, "Canonical cycle");
    const accountId = await mintAccount(db, space.spaceId, "EUR");
    const elsewhere = await insertInBase(db, { ...space, accountId }, { providerTxnId: "hold" });
    await refuse(elsewhere, "Canonical target unavailable");
  });
});

test("[control:B21-FLAG-PAIR] the Salt Edge flag requires the committed direction of the owner's merge", async () => {
  await stores.withCommittedSpace("EUR", "EUR", async (space) => {
    const { spaceId, userId } = space;
    const canonicalId = await insertInBase(db, space, {
      providerTxnId: "first",
      rawDescription: "Station",
    });
    const loserId = await insertInBase(db, space, {
      providerTxnId: "second",
      rawDescription: "Station",
    });
    const decision = { kind: "confirmed", ownerId: userId, actorId: userId, tier: 4 } as const;
    const saltEdge = async (id: string) => {
      const row = await stored(id);
      if (!row) throw new Error("Missing Salt Edge fixture");
      return { ...row, provider: "saltedge" } as const;
    };
    expect(
      eligibleForSaltEdgeDuplicate(decision, await saltEdge(canonicalId), await saltEdge(loserId)),
    ).toBe(false);
    await mergeReceipt(api, db, { spaceId, user: { id: userId } }, loserId, canonicalId);
    const survivor = await saltEdge(canonicalId);
    const merged = await saltEdge(loserId);
    expect(eligibleForSaltEdgeDuplicate(decision, survivor, merged)).toBe(true);
    expect(eligibleForSaltEdgeDuplicate(decision, merged, survivor)).toBe(false);
    expect(eligibleForSaltEdgeDuplicate(decision, survivor, { ...merged, synthetic: true })).toBe(
      false,
    );
    await remove(space, "second", "saltedge");
    expect(eligibleForSaltEdgeDuplicate(decision, await saltEdge(canonicalId), merged)).toBe(false);
  });
});

function visibleTo(user: MintedAccount, target: MintedAccount) {
  return api.transaction(async (tx) => {
    await tx.execute(rlsContextStatement(userPrincipal(user.userId, user.spaceId)));
    const page = await listTransactions(tx, target.spaceId, {
      filters: { accountId: target.accountId },
    });
    return page.items.map(({ id, amountMinor }) => ({ id, amountMinor }));
  });
}

test("[control:B21-REPLAY-RLS] a job cannot cross Spaces and each User sees only their own survivor", async () => {
  await stores.withCommittedSpace("EUR", "EUR", async (owner) => {
    await stores.withCommittedSpace("EUR", "EUR", async (other) => {
      const first = await chain(owner);
      const second = await chain(other);
      const foreign = () => db.select().from(t).where(eq(t.spaceId, other.spaceId)).orderBy(t.id);
      const before = await foreign();
      const crossed = { ...owner, accountId: other.accountId };
      await expect(replay(crossed, "hold", -2500)).rejects.toThrow("Account unavailable");
      await expect(remove(crossed, "old")).rejects.toThrow("Account unavailable");
      await replay(owner, "hold", -1500);
      expect(await visibleTo(owner, owner)).toEqual([{ id: first.canonical, amountMinor: -1500 }]);
      expect(await visibleTo(other, owner)).toEqual([]);
      expect(await visibleTo(owner, other)).toEqual([]);
      expect(await visibleTo(other, other)).toEqual([{ id: second.canonical, amountMinor: -1000 }]);
      await remove(owner, "old");
      await replay(owner, "hold", -900);
      expect(await visibleTo(owner, owner)).toEqual([]);
      expect(await visibleTo(other, owner)).toEqual([]);
      expect(await visibleTo(other, other)).toEqual([{ id: second.canonical, amountMinor: -1000 }]);
      expect(await foreign()).toEqual(before);
    });
  });
});

test.each(["excluded", "needs_review", "pending"] as const)(
  "[control:B21-STABLE-STATUS] Salt Edge removal uses only stable IDs for %s Transactions",
  async (status) => {
    await stores.withCommittedSpace("EUR", "EUR", async (space) => {
      const id = await insertInBase(db, space, { status, providerTxnId: "target" });
      const before = await stored(id);
      await remove(space, "target", "saltedge");
      if (status === "pending") {
        expect(await stored(id)).toEqual(before);
      } else {
        expect(Date.parse((await stored(id))?.removedAt ?? "")).toBe(
          Date.parse("2026-10-31T14:00:00Z"),
        );
        expect(await getTransactionById(db, space.spaceId, id)).toBeNull();
      }
    });
  },
);

test("[control:B21-STABLE-LOSER] Salt Edge forwards a modification through a User-excluded predecessor", async () => {
  await stores.withCommittedSpace("EUR", "EUR", async (space) => {
    const survivor = await insertInBase(db, space, { providerTxnId: "new" });
    const old = await insertInBase(db, space, {
      providerTxnId: "old",
      status: "excluded",
      mergedIntoId: survivor,
      lockedFields: ["status"],
    });
    const before = await stored(old);
    await replay(space, "old", -1666, "saltedge");
    expect(await stored(survivor)).toMatchObject({ amountMinor: -1666, baseAmountMinor: -1666 });
    expect(await stored(old)).toEqual(before);
  });
});

test.each(["modify", "remove"] as const)(
  "[control:B21-EXPANDED] concurrent confirmation redirects a waiting %s to the survivor",
  async (kind) => {
    await stores.withCommittedSpace("EUR", "EUR", async (space) => {
      const { spaceId, userId } = space;
      const [aId, bId] = orderedIds(crypto.randomUUID(), crypto.randomUUID());
      const row = { rawDescription: "Station" };
      await insertInBase(db, space, { ...row, id: bId, providerTxnId: "conc-old" });
      await insertInBase(db, space, { ...row, id: aId, providerTxnId: "conc-surv" });
      const candidateId = crypto.randomUUID();
      await db.insert(duplicateCandidates).values({
        id: candidateId,
        spaceId,
        aId,
        bId,
        tier: 4,
        score: 1,
        evidence: { sameAmount: true },
      });
      const { waiting, blocked } = await api.transaction(async (write) => {
        await write.execute(rlsContextStatement(userPrincipal(userId, spaceId)));
        const input = { candidateId, choice: aId };
        const preview = await previewMerge(write, spaceId, input);
        if (!preview.ok) throw new Error("Missing preview");
        await write.select({ id: t.id }).from(t).where(eq(t.id, bId)).for("update");
        const writer = Promise.withResolvers<number>();
        const context = stores.jobContext(crypto.randomUUID(), {
          transact: (work) =>
            stores.jobs.transaction(async (job) => {
              const [backend] = await job.execute(sql`select pg_backend_pid() as pid`);
              writer.resolve(Number(backend?.pid));
              return work(job);
            }),
        });
        const waiting = applyPending(context, {
          spaceId,
          accountId: space.accountId,
          source: { origin: "live" },
          provider: "plaid",
          providerTxnId: "conc-old",
          ...(kind === "modify"
            ? { kind, amountMinor: -1888 }
            : { kind, removedAt: "2026-10-31T14:00:00Z" }),
        });
        const pid = await writer.promise;
        const deadline = Date.now() + 3000;
        for (;;) {
          const [wait] = await write.execute(
            sql`select pg_backend_pid() = any(pg_blocking_pids(${pid}::int)) as blocked`,
          );
          if (wait?.blocked || Date.now() > deadline) {
            const merge = await confirmMerge(
              write,
              spaceId,
              { ...input, effect: preview.result.effect },
              {
                requestId: crypto.randomUUID(),
                triggerAfterCommit: () => {},
              },
            );
            if (!merge.ok) throw new Error("Merge refused");
            return { waiting, blocked: wait?.blocked };
          }
          await Bun.sleep(5);
        }
      });
      await waiting;
      expect(blocked).toBe(true);
      expect(await stored(bId)).toMatchObject({
        mergedIntoId: aId,
        amountMinor: -1000,
        removedAt: null,
      });
      if (kind === "modify")
        expect(await stored(aId)).toMatchObject({ amountMinor: -1888, baseAmountMinor: -1888 });
      else
        expect(Date.parse((await stored(aId))?.removedAt ?? "")).toBe(
          Date.parse("2026-10-31T14:00:00Z"),
        );
    });
  },
);

test.each([
  ["blank Space", { spaceId: " " }, { spaceId: " " }],
  ["blank Account", { accountId: "" }, { accountId: "" }],
  ["blank survivor and merge target", { id: " " }, { mergedIntoId: " " }],
  ["blank loser", {}, { id: "" }],
  ["blank merge target", {}, { mergedIntoId: " " }],
  ["same Transaction", {}, { id: " first " }],
  ["same Provider ID", {}, { providerTxnId: " p1 " }],
] as const)("[control:B21-FLAG-IDS] Salt Edge refuses a %s", (_, first, second) => {
  const decision = { kind: "confirmed", tier: 3, ownerId: "owner", actorId: "owner" } as const;
  const row = {
    spaceId: "one",
    accountId: "cash",
    provider: "saltedge",
    synthetic: false,
    status: "posted",
  } as const;
  const canonical = { ...row, id: "first", providerTxnId: "p1", ...first };
  const loser = { ...row, id: "second", providerTxnId: "p2", mergedIntoId: "first", ...second };
  expect(eligibleForSaltEdgeDuplicate(decision, canonical, loser)).toBe(false);
});

for (const change of ["merge", "supersession", "relink"] as const) {
  test.each([-1000, 1000])(
    `I5 [control:S10-REFUSAL] ${change} keeps both refusals after replay of %i`,
    async (amountMinor) => {
      await stores.withCommittedSpace("EUR", "EUR", async (space) => {
        const { spaceId, accountId, userId } = space;
        const payment = { amountMinor, rawDescription: "Station" };
        const to = await insertInBase(db, space, { ...payment, providerTxnId: "current" });
        const counter = await insertInBase(
          db,
          { ...space, accountId: await mintAccount(db, spaceId, "EUR") },
          { amountMinor: -amountMinor },
        );
        const transfers = (transactionId: string) =>
          stores.jobs.transaction((tx) => detectTransfers(tx, spaceId, { transactionId }));
        expect((await transfers(to)).events).toMatchObject([{ event: "transfer.suggested" }]);
        const from = await insertInBase(db, space, {
          ...payment,
          providerTxnId: "prior",
          status: change === "supersession" ? "pending" : "posted",
        });
        const peer = await insertInBase(db, space, payment);
        const pair = (one: string, two: string) => {
          const [aId, bId] = orderedIds(one, two);
          return { spaceId, aId, bId };
        };
        await db.insert(rejectedTransfers).values(pair(from, counter));
        await db.insert(duplicateCandidates).values({
          ...pair(from, peer),
          tier: 4,
          score: 1,
          evidence: { sameAmount: true },
          status: "dismissed",
        });
        if (change === "merge") {
          await mergeReceipt(api, db, { spaceId, user: { id: userId } }, from, to);
        } else if (change === "supersession") {
          const result = await applyPending(stores.jobContext(crypto.randomUUID()), {
            spaceId,
            accountId,
            provider: "plaid",
            kind: "link",
            source: { origin: "live" },
          });
          expect(result.moved).toEqual([to]);
        } else {
          const prior = await stored(from);
          const current = await stored(to);
          if (!prior || !current) throw new Error("Missing relink pair");
          const match = scoreDuplicateCandidate(
            { ...prior, provider: "plaid", description: prior.rawDescription },
            { ...current, provider: "plaid", description: current.rawDescription },
            duplicateRules,
          );
          if (match.kind !== "proposal" || match.tier === 3)
            throw new Error("Missing relink score");
          const links = assignOverlaps("relink", [
            { loserId: from, canonicalId: to, tier: match.tier, evidence: match.evidence },
          ]);
          expect(links).toEqual([{ loserId: from, canonicalId: to }]);
          for (const { loserId, canonicalId } of links) {
            await stores.jobs.transaction((tx) =>
              moveCanonical(tx, spaceId, loserId, canonicalId, change),
            );
          }
        }
        for (const transactionId of [from, to, peer, to]) {
          expect(
            await stores.jobs.transaction((tx) => detectDuplicates(tx, spaceId, { transactionId })),
          ).toEqual([]);
        }
        for (const id of [from, to, to]) expect((await transfers(id)).events).toEqual([]);
        expect(
          await db.select().from(rejectedTransfers).where(eq(rejectedTransfers.spaceId, spaceId)),
        ).toMatchObject([pair(to, counter)]);
        expect(
          await db
            .select()
            .from(duplicateCandidates)
            .where(eq(duplicateCandidates.spaceId, spaceId)),
        ).toContainEqual(expect.objectContaining({ ...pair(to, peer), status: "dismissed" }));
        expect(await openSuggestions(db, spaceId)).toEqual([]);
        expect(await getTransactionById(db, spaceId, from)).toBeNull();
        expect(await stored(from)).toMatchObject(
          change === "supersession" ? { supersededById: to } : { mergedIntoId: to },
        );
      });
    },
  );
}

test.each(["merge first", "supersede first"])(
  "I14_no_resurrection [control:S10-ORDER] I18_csv_overlap_links and I20_merge_precedence preserve one history (%s)",
  async (order) => {
    await stores.withCommittedSpace("EUR", "EUR", async (space) => {
      const { spaceId, accountId, userId, currency } = space;
      const batch = await createImportBatch(db, spaceId, {
        accountId,
        source: "csv",
        fileSha256: "8".repeat(64),
        signage: "outflow_negative",
        status: "completed",
      });
      if (!batch) throw new Error("Missing Import");
      const csv = await insertInBase(db, space, {
        importBatchId: batch.id,
        bookedDate: "2026-10-27",
        rawDescription: " RAIL ",
        reconciledAt: "2026-10-30T11:00:00Z",
      });
      const candidates = await listLinkCandidates(db, spaceId);
      expect(candidates.find((row) => row.accountId === accountId)?.syncFromDateDefault).toBe(
        "2026-10-28",
      );
      const pending = await insertInBase(db, space, {
        providerTxnId: "pending",
        status: "pending",
        rawDescription: "PENDING - Rail",
        notes: "Ticket",
        lockedFields: ["notes"],
      });
      const posted = await insertInBase(db, space, {
        providerTxnId: "posted",
        pendingProviderId: "pending",
        rawDescription: "Rail",
      });
      const imported = await stored(csv);
      const bank = await stored(posted);
      if (!imported || !bank) throw new Error("Missing overlap");
      const match = scoreDuplicateCandidate(
        { ...imported, provider: "csv", description: imported.rawDescription },
        { ...bank, provider: "plaid", description: bank.rawDescription },
        duplicateRules,
      );
      if (match.kind !== "proposal" || match.tier !== 4) throw new Error("Missing fingerprint");
      const links = assignOverlaps("csv", [
        { loserId: csv, canonicalId: posted, tier: match.tier, evidence: match.evidence },
      ]);
      expect(links).toEqual([{ loserId: csv, canonicalId: posted }]);
      const seriesId = await confirmedSeries(db, spaceId, accountId, csv);
      await db.update(t).set({ recurringSeriesId: seriesId }).where(eq(t.id, csv));
      const inboxItemId = crypto.randomUUID();
      const path = spaceId + "/inbox/" + inboxItemId + ".pdf";
      const attachmentId = crypto.randomUUID();
      await db.insert(inboxItems).values({
        id: inboxItemId,
        spaceId,
        source: "upload",
        type: "receipt",
        status: "matched",
        filePaths: [path],
      });
      await db.insert(attachments).values({
        id: attachmentId,
        spaceId,
        transactionId: pending,
        inboxItemId,
        path,
        kind: "receipt",
      });
      const splitId = crypto.randomUUID();
      await db
        .insert(transactionSplits)
        .values({ id: splitId, spaceId, currency, transactionId: csv, amountMinor: -1000 });
      const credit = await insertInBase(
        db,
        { ...space, accountId: await mintAccount(db, spaceId, currency) },
        { amountMinor: 1000 },
      );
      await db.transaction((tx) => linkPair(tx, spaceId, { outflowId: pending, inflowId: credit }));
      const transferId = (await stored(pending))?.transferId;
      if (!transferId) throw new Error("Missing Transfer");
      const merge = async () => {
        for (const { loserId, canonicalId } of links) {
          const change = await mergeReceipt(
            api,
            db,
            { spaceId, user: { id: userId } },
            loserId,
            canonicalId,
          );
          expect(await change.deliver()).toEqual([]);
        }
      };
      const supersede = () =>
        applyPending(stores.jobContext(crypto.randomUUID()), {
          spaceId,
          accountId,
          provider: "plaid",
          kind: "link",
          source: { origin: "live" },
        });
      if (order === "merge first") await merge();
      expect((await supersede()).moved).toEqual([posted]);
      if (order === "supersede first") await merge();

      const snapshot = async () => {
        const visible = await visibleTo(space, space);
        const detail = await getTransactionById(db, spaceId, posted);
        const pair = await db.select().from(transfers).where(eq(transfers.spaceId, spaceId));
        const reports = [];
        for (const basis of ["cash", "accrual"] as const) {
          const report = await reportRows(db, spaceId, {
            basis,
            from: "2026-10-01",
            to: "2026-10-31",
          });
          if (report.state !== "ready" && report.state !== "partial")
            throw new Error("Missing report");
          expect(report.data.rows.map((row) => row.id).sort()).toEqual([posted, credit].sort());
          expect(report.data.rows.find((row) => row.id === posted)).toMatchObject({
            amountMinor: -1000,
            spendOrIncome: false,
            splits: [{ id: splitId, amountMinor: -1000 }],
          });
          reports.push(report);
        }
        return {
          visible,
          detail,
          pair,
          reports,
          csv: await stored(csv),
          pending: await stored(pending),
        };
      };
      const first = await snapshot();
      expect(first).toMatchObject({
        visible: [{ id: posted, amountMinor: -1000 }],
        detail: {
          notes: "Ticket",
          providerTxnId: "posted",
          transferId,
          recurringSeriesId: seriesId,
          reconciledAt: imported.reconciledAt,
          attachments: [{ id: attachmentId, inboxItemId, path }],
          splits: [{ id: splitId }],
        },
        pair: [{ id: transferId, outflowTxnId: posted, inflowTxnId: credit }],
        csv: { mergedIntoId: posted, supersededById: null, removedAt: null },
        pending: { supersededById: posted, mergedIntoId: null, removedAt: null },
      });
      expect((await supersede()).moved).toEqual([]);
      await replay(space, "pending", -1000);
      for (const transactionId of [pending, csv, posted]) {
        await stores.jobs.transaction(async (tx) => {
          expect(await detectDuplicates(tx, spaceId, { transactionId })).toEqual([]);
          expect((await detectTransfers(tx, spaceId, { transactionId })).events).toEqual([]);
        });
      }
      expect(await snapshot()).toEqual(first);
    });
  },
);
