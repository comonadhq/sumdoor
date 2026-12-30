import { afterAll, expect, test } from "bun:test";

import { undoSource } from "@sumdoor/db/queries/activity-undo";
import { mergeState } from "@sumdoor/db/queries/duplicates";
import { listSplitsByTransaction } from "@sumdoor/db/queries/splits";
import { getTransactionById } from "@sumdoor/db/queries/transactions";
import { transferPairs } from "@sumdoor/db/queries/transfers";
import {
  attachments,
  duplicateCandidates as candidates,
  rejectedTransfers,
  tags,
  transactions as tx,
  transactionSplits as splits,
  transactionTags,
  transferSuggestions,
} from "@sumdoor/db/schema";
import { orderedIds } from "@sumdoor/ledger/candidates";
import { eq, sql } from "drizzle-orm";

import { openDatabase, userPrincipal } from "../../../__tests__/harness";
import { refusalOfThrown } from "../../../api/errors";
import { rlsContextStatement } from "../../../api/roles";
import { emit } from "../../emission";
import { createCategory, deleteCategory } from "../../enrichment/categories";
import { undoActivity } from "../../notifications/undo";
import { confirmMerge, detectDuplicates, dismissDuplicate, previewMerge } from "../duplicates";
import { reportRows } from "../read-contracts";
import { linkPair } from "../transfers";
import { moveLedgerAttachments } from "../write-contracts";
import { openRecomputeStores } from "./recompute-commits";
import { insertInBase, type MintedAccount } from "./recompute-fixture";
import { mintAccount } from "./snapshot-fixture";

const stores = openRecomputeStores(3);
const db = stores.owner;
const api = openDatabase();
afterAll(async () => {
  await stores.close();
  await api.$client.end();
});
function owner<T>(
  { userId, spaceId }: MintedAccount,
  work: (db: Parameters<typeof previewMerge>[0]) => Promise<T>,
) {
  return api.transaction(async (write) => {
    await write.execute(rlsContextStatement(userPrincipal(userId, spaceId)));
    return work(write);
  });
}
async function propose(
  spaceId: string,
  one: string,
  two: string,
  status: "open" | "dismissed" = "open",
) {
  const [aId, bId] = orderedIds(one, two);
  const [candidate] = await db
    .insert(candidates)
    .values({ spaceId, aId, bId, status, tier: 4, score: 1, evidence: { sameAmount: true } })
    .returning();
  if (!candidate) throw new Error("Missing proposal");
  return candidate.id;
}
async function fixture(space: MintedAccount) {
  const { spaceId, userId } = space;
  const canonicalId = await insertInBase(db, space, {
    providerTxnId: "p",
    rawDescription: "Shop",
    notes: "keep",
    lockedFields: ["notes"],
  });
  const loserId = await insertInBase(db, space, {
    rawDescription: "Shop",
    notes: "old",
    lockedFields: ["notes", "display_name"],
    displayName: "Chosen",
    flowTypeOverride: "essential_regular",
  });
  const candidateId = await propose(spaceId, canonicalId, loserId);
  const input = { candidateId, choice: canonicalId };
  const calls: string[] = [];
  const hooks = {
    requestId: crypto.randomUUID(),
    triggerAfterCommit: (id: string) => {
      calls.push(id);
    },
  };
  const preview = () => owner(space, (write) => previewMerge(write, spaceId, input));
  const merge = async (effect: string) =>
    owner(space, async (write) => {
      const outcome = await confirmMerge(write, spaceId, { ...input, effect }, hooks);
      expect(await write.execute(sql`select current_user as role`)).toMatchObject([
        { role: "authenticated" },
      ]);
      if (!outcome.ok) throw new Error(JSON.stringify(outcome.refusal));
      const [event] = await emit(
        write,
        {
          spaceId,
          actorKind: "user",
          actorId: userId,
          door: "trpc",
          correlationId: crypto.randomUUID(),
        },
        outcome.events,
      );
      if (!event?.activityId) throw new Error("Missing audit");
      return { ...outcome, id: event.activityId };
    });
  const undo = (id: string) =>
    owner(space, (write) =>
      undoActivity(write, userPrincipal(userId, spaceId), id, () => {}, hooks),
    );
  return { input, canonicalId, loserId, preview, merge, undo, calls, hooks };
}

test("[control:B21-INVERSE] I20_merge_precedence and I14_no_resurrection keep the preview, inverse and refusal keys together", async () => {
  await stores.withCommittedSpace("EUR", "EUR", async (space) => {
    const { spaceId } = space;
    const { canonicalId, loserId, preview, merge, undo, calls } = await fixture(space);
    const peer = await insertInBase(db, space);
    await propose(spaceId, peer, loserId, "dismissed");
    const collision = await propose(spaceId, peer, canonicalId);
    const decision = () => db.select().from(candidates).where(eq(candidates.id, collision));
    const tagId = crypto.randomUUID();
    await db.insert(tags).values({ id: tagId, spaceId, name: "Test" });
    await db
      .insert(transactionTags)
      .values([canonicalId, loserId].map((transactionId) => ({ tagId, transactionId, spaceId })));
    await db.insert(splits).values({
      transactionId: loserId,
      spaceId,
      currency: "EUR",
      amountMinor: -1000,
      note: "All",
    });
    const read = (id: string) => getTransactionById(db, spaceId, id);
    const before = await Promise.all([read(canonicalId), read(loserId)]);
    const first = await preview();
    if (!first.ok) throw new Error("Missing preview");
    const confirmed = await merge(first.result.effect);
    expect(confirmed.result).toEqual(first.result);
    expect(await decision()).toMatchObject([{ status: "dismissed" }]);
    expect(
      await db.select().from(candidates).where(eq(candidates.id, confirmed.result.candidateId)),
    ).toMatchObject([
      {
        status: "merged",
        evidence: {
          sameAmount: true,
          merge: { loserValues: first.result.loserValues, conflicts: first.result.conflicts },
        },
      },
    ]);
    const { survivingFields } = confirmed.result;
    const saved = await read(canonicalId);
    expect({ ...saved, feeOf: null, tags: saved?.tags.map((tag) => tag.id) }).toMatchObject(
      survivingFields,
    );
    expect(await read(loserId)).toBeNull();
    expect(await db.select().from(tx).where(eq(tx.id, loserId))).toMatchObject([
      { mergedIntoId: canonicalId },
    ]);
    expect(confirmed.events.map((e) => e.event)).toEqual([
      "duplicate.merged",
      "transaction.canonical_moved",
    ]);
    expect(await preview()).toEqual({ ok: false, refusal: { code: "FORBIDDEN" } });
    const restored = await undo(confirmed.id);
    expect(restored.result.type).toBe("duplicate_merged");
    expect(await decision()).toMatchObject([{ status: "open" }]);
    expect(await Promise.all([read(canonicalId), read(loserId)])).toEqual(before);
    await expect(undo(confirmed.id)).rejects.toThrow();
    const again = await preview();
    if (!again.ok) throw new Error("Missing restored pair");
    const second = await merge(again.result.effect);
    await db.update(tx).set({ notes: "edited" }).where(eq(tx.id, canonicalId));
    await db.update(tx).set({ notes: "keep" }).where(eq(tx.id, canonicalId));
    await expect(undo(second.id)).rejects.toThrow("Conflict");
    expect(await read(loserId)).toBeNull();
    expect(calls).toEqual(Array(3).fill("ledger.snapshot_balances"));
  });
});

test("[control:B21-OWNER] a foreign pair and a changed effect leave both rows and decisions untouched", async () => {
  await stores.withCommittedSpace("EUR", "EUR", async (space) => {
    const { spaceId } = space;
    const { input, loserId, canonicalId, preview, hooks } = await fixture(space);
    const seen = await preview();
    if (!seen.ok) throw new Error("Missing preview");
    const confirmed = { ...input, effect: seen.result.effect };
    await stores.withCommittedSpace("EUR", "EUR", async (other) => {
      for (const id of [other.spaceId, spaceId]) {
        await owner(other, async (write) => {
          const refused = { ok: false, refusal: { code: "FORBIDDEN" } } as const;
          expect(await previewMerge(write, id, input)).toEqual(refused);
          expect(await confirmMerge(write, id, confirmed, hooks)).toEqual(refused);
          expect(await dismissDuplicate(write, id, input.candidateId)).toEqual(refused);
        });
      }
    });
    await db.update(tx).set({ notes: "New" }).where(eq(tx.id, loserId));
    expect(await owner(space, (write) => confirmMerge(write, spaceId, confirmed, hooks))).toEqual({
      ok: false,
      refusal: { code: "CONFLICT", reason: "stale_merge" },
    });
    expect(await getTransactionById(db, spaceId, canonicalId)).toMatchObject({
      notes: "keep",
      displayName: null,
    });
    expect(await getTransactionById(db, spaceId, loserId)).toMatchObject({ notes: "New" });
    const dismiss = () =>
      owner(space, (write) => dismissDuplicate(write, spaceId, input.candidateId));
    expect(await dismiss()).toMatchObject({ ok: true, events: [{ event: "duplicate.dismissed" }] });
    expect(await dismiss()).toEqual({ ok: false, refusal: { code: "FORBIDDEN" } });
    expect(await preview()).toEqual({ ok: false, refusal: { code: "FORBIDDEN" } });
  });
});

test("[control:B21-ATOMIC] a short Attachment update rolls back the pair and restores the caller role", async () => {
  await stores.withCommittedSpace("EUR", "EUR", async (space) => {
    const { spaceId } = space;
    const { input, canonicalId, loserId, preview, hooks } = await fixture(space);
    const files =
      await db.execute(sql`insert into public.attachments (space_id,transaction_id,path,kind)
     values (${spaceId},${loserId},'synthetic-a.pdf','receipt'),(${spaceId},${loserId},'synthetic-b.pdf','receipt') returning id`);
    await db.execute(sql`create function public.b21_skip_file() returns trigger language plpgsql as
     'begin if old.path = ''synthetic-b.pdf'' and current_setting(''b21.test'',true) = old.space_id::text then return null; end if; return new; end'`);
    try {
      await db.execute(
        sql`create trigger b21_skip_file before update on public.attachments for each row execute function public.b21_skip_file()`,
      );
      const seen = await preview();
      if (!seen.ok) throw new Error("Missing preview");
      await owner(space, async (write) => {
        await write.execute(sql`select set_config('b21.test',${spaceId},true)`);
        await expect(
          confirmMerge(write, spaceId, { ...input, effect: seen.result.effect }, hooks),
        ).rejects.toThrow("Incomplete canonical Attachment move");
        expect(await write.execute(sql`select current_user as role`)).toMatchObject([
          { role: "authenticated" },
        ]);
        expect(
          (await getTransactionById(write, spaceId, loserId))?.attachments
            .map((file) => file.id)
            .sort(),
        ).toEqual(files.map((file) => String(file.id)).sort());
        expect(await getTransactionById(write, spaceId, canonicalId)).toMatchObject({
          displayName: null,
          attachments: [],
        });
        expect(await previewMerge(write, spaceId, input)).toEqual(seen);
      });
    } finally {
      await db.execute(sql`drop function public.b21_skip_file() cascade`);
    }
  });
});

test.each(["leg", "fee"])(
  "[control:B21-LINK] the %s and rejection memory follow the survivor and return together",
  async (mode) => {
    await stores.withCommittedSpace("EUR", "EUR", async (space) => {
      const { spaceId } = space;
      const { canonicalId, loserId, preview, merge, undo } = await fixture(space);
      const incoming = await mintAccount(db, spaceId, "EUR");
      const inflowId = await insertInBase(
        db,
        { ...space, accountId: incoming },
        { amountMinor: 1000 },
      );
      const peer = await insertInBase(db, { ...space, accountId: incoming }, { amountMinor: 1000 });
      const outflowId = mode === "leg" ? loserId : await insertInBase(db, space);
      if (mode === "fee") {
        for (const id of [canonicalId, loserId])
          await db
            .update(tx)
            .set({
              providerTxnId: id,
              method: "fee",
              providerMode: "fee",
              flowType: "fees_interest",
              flowTypeOverride: null,
            })
            .where(eq(tx.id, id));
      }
      await db.transaction((write) =>
        linkPair(write, spaceId, {
          outflowId,
          inflowId,
          feeTxnIds: mode === "fee" ? [loserId] : [],
        }),
      );
      for (const id of [loserId, canonicalId]) {
        const [aId, bId] = orderedIds(id, peer);
        await db.insert(rejectedTransfers).values({ spaceId, aId, bId, reason: id });
      }
      const keys = () =>
        db
          .select()
          .from(rejectedTransfers)
          .where(eq(rejectedTransfers.spaceId, spaceId))
          .orderBy(rejectedTransfers.id);
      const before = await keys();
      const first = await preview();
      if (!first.ok) throw new Error("Missing pair");
      const confirmed = await merge(first.result.effect);
      const linked = (id: string) => (mode === "leg" ? { outflowTxnId: id } : { feeTxnIds: [id] });
      expect(await transferPairs(db, spaceId)).toMatchObject([linked(canonicalId)]);
      expect(await keys()).toEqual(before.filter((row) => row.reason === canonicalId));
      await undo(confirmed.id);
      expect(await transferPairs(db, spaceId)).toMatchObject([linked(loserId)]);
      expect(await keys()).toEqual(before);
    });
  },
);

test("[control:B21-REPLAY] concurrent confirmations consume one open pair and keep the loser's other refusals", async () => {
  await stores.withCommittedSpace("EUR", "EUR", async (space) => {
    const { spaceId } = space;
    const { input, canonicalId, loserId, preview, hooks } = await fixture(space);
    const dismissed = await insertInBase(db, space);
    const refusedId = await propose(spaceId, loserId, dismissed, "dismissed");
    const alternative = await insertInBase(db, space);
    const otherId = await propose(spaceId, loserId, alternative);
    const seen = await preview();
    if (!seen.ok) throw new Error("Missing preview");
    const attempt = () =>
      owner(space, (write) =>
        confirmMerge(write, spaceId, { ...input, effect: seen.result.effect }, hooks),
      );
    const answers = await Promise.all([attempt(), attempt()]);
    expect(answers.filter((result) => result.ok)).toHaveLength(1);
    const [aId, bId] = orderedIds(canonicalId, dismissed);
    expect(await db.select().from(candidates).where(eq(candidates.id, refusedId))).toMatchObject([
      { aId, bId, status: "dismissed" },
    ]);
    expect(
      (
        await owner(space, (write) =>
          previewMerge(write, spaceId, { candidateId: otherId, choice: loserId }),
        )
      ).ok,
    ).toBe(false);
    expect(
      await stores.jobs.transaction((write) =>
        detectDuplicates(write, spaceId, { transactionId: loserId }),
      ),
    ).toEqual([]);
  });
});

const merchant = {
  merchantId: "b1800000-0000-4000-8000-000000000001",
  merchantSource: "exact" as const,
  merchantConfidence: 100,
};

test("a carried Merchant edit previews the purchase rate and restores the original credit on Undo", async () => {
  await stores.withCommittedSpace("EUR", "EUR", async (space) => {
    const { spaceId } = space;
    const { canonicalId, loserId, preview, merge, undo } = await fixture(space);
    await insertInBase(db, space, { ...merchant, bookedDate: "2026-10-29" });
    const credit = { amountMinor: 1000, baseAmountMinor: 1000 };
    await db.update(tx).set(credit).where(eq(tx.id, canonicalId));
    await db
      .update(tx)
      .set({ ...credit, ...merchant, lockedFields: ["merchant_id"] })
      .where(eq(tx.id, loserId));
    const seen = await preview();
    if (!seen.ok) throw new Error("Missing credit preview");
    expect(seen.result.survivingFields).toMatchObject({ kind: "refund", fxRateDate: "2026-10-29" });
    const confirmed = await merge(seen.result.effect);
    expect(await getTransactionById(db, spaceId, canonicalId)).toMatchObject({
      kind: "refund",
      fxRateDate: "2026-10-29",
    });
    await undo(confirmed.id);
    expect(await getTransactionById(db, spaceId, canonicalId)).toMatchObject({
      merchantId: null,
      kind: "standard",
      fxRateDate: "2026-10-30",
    });
  });
});

test("a locked Merchant removal also rechecks credits for the previous Merchant", async () => {
  await stores.withCommittedSpace("EUR", "EUR", async (space) => {
    const { spaceId } = space;
    const { canonicalId, loserId, preview, merge, undo } = await fixture(space);
    await db.update(tx).set(merchant).where(eq(tx.id, canonicalId));
    await db
      .update(tx)
      .set({ lockedFields: ["merchant_id"] })
      .where(eq(tx.id, loserId));
    const id = await insertInBase(db, space, { ...merchant, amountMinor: 500, kind: "refund" });
    const seen = await preview();
    if (!seen.ok) throw new Error("Missing purchase preview");
    const confirmed = await merge(seen.result.effect);
    expect(await getTransactionById(db, spaceId, id)).toMatchObject({ kind: "standard" });
    await undo(confirmed.id);
    expect(await getTransactionById(db, spaceId, id)).toMatchObject({ kind: "refund" });
  });
});

test("an edited authorisation date changes the snapshot date and Undo restores both", async () => {
  await stores.withCommittedSpace("EUR", "EUR", async (space) => {
    const { spaceId } = space;
    const { canonicalId, loserId, preview, merge, undo } = await fixture(space);
    await db
      .update(tx)
      .set({
        authorizedDate: "2026-10-28",
        fxRateDate: "2026-10-28",
        lockedFields: ["authorized_date"],
      })
      .where(eq(tx.id, loserId));
    const seen = await preview();
    if (!seen.ok) throw new Error("Missing date preview");
    expect(seen.result.survivingFields).toMatchObject({
      authorizedDate: "2026-10-28",
      fxRateDate: "2026-10-28",
    });
    const confirmed = await merge(seen.result.effect);
    const read = () => getTransactionById(db, spaceId, canonicalId);
    expect(await read()).toMatchObject({ effectiveDate: "2026-10-28", bookedDate: "2026-10-30" });
    await undo(confirmed.id);
    expect(await read()).toMatchObject({
      effectiveDate: "2026-10-30",
      authorizedDate: null,
      fxRateDate: "2026-10-30",
    });
  });
});

test("clearing the authorisation date locks credits through the booking window and Undo restores them", async () => {
  await stores.withCommittedSpace("EUR", "EUR", async (space) => {
    const { spaceId } = space;
    const { canonicalId, loserId, preview, merge, undo } = await fixture(space);
    await db
      .update(tx)
      .set({
        ...merchant,
        authorizedDate: "2026-10-10",
        bookedDate: "2026-10-20",
        fxRateDate: "2026-10-10",
      })
      .where(eq(tx.id, canonicalId));
    await db
      .update(tx)
      .set({
        authorizedDate: null,
        bookedDate: "2026-10-17",
        fxRateDate: "2026-10-17",
        lockedFields: ["authorized_date"],
      })
      .where(eq(tx.id, loserId));
    const creditId = await insertInBase(db, space, {
      ...merchant,
      bookedDate: "2027-04-17",
      amountMinor: 500,
    });
    const credit = () => getTransactionById(db, spaceId, creditId);
    const original = { kind: "standard", fxRateDate: "2027-04-17" };
    expect(await credit()).toMatchObject(original);
    const seen = await preview();
    if (!seen.ok) throw new Error("Missing purchase preview");
    const confirmed = await merge(seen.result.effect);
    expect(await getTransactionById(db, spaceId, canonicalId)).toMatchObject({
      authorizedDate: null,
      effectiveDate: "2026-10-20",
    });
    expect(await credit()).toMatchObject({ kind: "refund", fxRateDate: "2027-04-17" });
    expect((await undo(confirmed.id)).result.type).toBe("duplicate_merged");
    expect(await getTransactionById(db, spaceId, canonicalId)).toMatchObject({
      authorizedDate: "2026-10-10",
      effectiveDate: "2026-10-10",
    });
    expect(await credit()).toMatchObject(original);
  });
});

test("a moved purchase date rechecks the previous refund window in both directions", async () => {
  await stores.withCommittedSpace("EUR", "EUR", async (space) => {
    const { spaceId } = space;
    const { canonicalId, loserId, preview, merge, undo } = await fixture(space);
    await db
      .update(tx)
      .set({ ...merchant, authorizedDate: "2026-10-26", fxRateDate: "2026-10-26" })
      .where(eq(tx.id, canonicalId));
    await db
      .update(tx)
      .set({ lockedFields: ["authorized_date"] })
      .where(eq(tx.id, loserId));
    const id = await insertInBase(db, space, {
      ...merchant,
      bookedDate: "2026-10-27",
      amountMinor: 500,
      kind: "refund",
    });
    const seen = await preview();
    if (!seen.ok) throw new Error("Missing purchase preview");
    const confirmed = await merge(seen.result.effect);
    expect(await getTransactionById(db, spaceId, id)).toMatchObject({ kind: "standard" });
    await undo(confirmed.id);
    expect(await getTransactionById(db, spaceId, id)).toMatchObject({
      kind: "refund",
      fxRateDate: "2026-10-26",
    });
  });
});

test.each(["GBP", "EUR"])(
  "a changed outflow date refreshes the %s Transfer spread until Undo",
  async (currency) => {
    await stores.withCommittedSpace("GBP", "GBP", async (space) => {
      const { spaceId } = space;
      const { canonicalId, loserId, preview, merge, undo } = await fixture(space);
      await db
        .update(tx)
        .set({ originalCurrency: "GBP", originalAmountMinor: -1000 })
        .where(eq(tx.id, canonicalId));
      await db
        .update(tx)
        .set({
          authorizedDate: "2026-10-28",
          fxRateDate: "2026-10-28",
          lockedFields: ["authorized_date"],
        })
        .where(eq(tx.id, loserId));
      const amountMinor = currency === "GBP" ? 1000 : 1180;
      const accountId = await mintAccount(db, spaceId, currency);
      const inflowId = await insertInBase(
        db,
        { spaceId, accountId, currency },
        {
          amountMinor,
          originalAmountMinor: amountMinor,
          originalCurrency: currency,
        },
      );
      await db.transaction((write) =>
        linkPair(write, spaceId, { outflowId: canonicalId, inflowId }),
      );
      const fxSpreadCurrency = currency === "GBP" ? null : "GBP";
      const original = {
        outflowTxnId: canonicalId,
        fxRateDate: "2026-10-30",
        fxSpreadMinor: currency === "GBP" ? null : 16,
        fxSpreadCurrency,
      };
      expect(await transferPairs(db, spaceId)).toMatchObject([original]);
      const seen = await preview();
      if (!seen.ok) throw new Error("Missing outflow preview");
      const confirmed = await merge(seen.result.effect);
      expect(await transferPairs(db, spaceId)).toMatchObject([
        {
          fxRateDate: "2026-10-28",
          fxSpreadMinor: currency === "GBP" ? null : 11,
          fxSpreadCurrency,
        },
      ]);
      await undo(confirmed.id);
      expect(await transferPairs(db, spaceId)).toMatchObject([original]);
    });
  },
);

test.each(["confirm", "dismiss", "undo"])(
  "%s refuses a credit committed while the purchase lock waits",
  async (operation) => {
    await stores.withCommittedSpace("EUR", "EUR", async (space) => {
      const { spaceId, userId } = space;
      const { canonicalId, input, preview, merge, hooks } = await fixture(space);
      await db.update(tx).set(merchant).where(eq(tx.id, canonicalId));
      const seen = await preview();
      if (!seen.ok) throw new Error("Missing purchase");
      const merged = operation === "undo" ? await merge(seen.result.effect) : null;
      const held = Promise.withResolvers<void>();
      const writer = Promise.withResolvers<number>();
      const [credit, decision] = await Promise.allSettled([
        db.transaction(async (holder) => {
          await holder.execute(
            sql`select id from public.transactions where id = ${canonicalId} for update`,
          );
          held.resolve();
          const pid = await writer.promise;
          const deadline = Date.now() + 3000;
          for (;;) {
            const [wait] = await holder.execute(
              sql`select pg_backend_pid() = any(pg_blocking_pids(${pid}::int)) as blocked`,
            );
            if (wait?.blocked) break;
            if (Date.now() > deadline) throw new Error("Decision did not wait for the purchase");
            await Bun.sleep(5);
          }
          await insertInBase(holder, space, {
            ...merchant,
            amountMinor: 500,
            bookedDate: "2026-10-31",
          });
        }),
        owner(space, async (write) => {
          const [backend] = await write.execute(sql`select pg_backend_pid() as pid`);
          writer.resolve(Number(backend?.pid));
          await held.promise;
          if (merged)
            return undoActivity(write, userPrincipal(userId, spaceId), merged.id, () => {}, hooks);
          if (operation === "dismiss") return dismissDuplicate(write, spaceId, input.candidateId);
          return confirmMerge(write, spaceId, { ...input, effect: seen.result.effect }, hooks);
        }),
      ]);
      if (credit.status === "rejected") throw credit.reason;
      if (merged) {
        expect(decision).toMatchObject({
          status: "rejected",
          reason: { code: "CONFLICT", cause: { doorError: { reason: "undo_stale" } } },
        });
      } else {
        expect(decision).toMatchObject({
          status: "fulfilled",
          value: { ok: false, refusal: { code: "CONFLICT", reason: "refund_inputs_changed" } },
        });
      }
      expect(
        await db.select().from(candidates).where(eq(candidates.id, input.candidateId)),
      ).toMatchObject([{ status: merged ? "merged" : "open" }]);
    });
  },
);

test.each(["essential_regular", "uncategorised"] as const)(
  "preview and evidence compare the final flow and %s Split with both inputs",
  async (flowType) => {
    await stores.withCommittedSpace("EUR", "EUR", async (space) => {
      const { spaceId } = space;
      const { input, loserId, preview, merge } = await fixture(space);
      await db
        .update(tx)
        .set({
          flowType: "essential_regular",
          authorizedDate: "2026-10-28",
          fxRateDate: "2026-10-28",
          lockedFields: ["authorized_date"],
        })
        .where(eq(tx.id, loserId));
      await db
        .insert(splits)
        .values({ transactionId: loserId, spaceId, currency: "EUR", amountMinor: -1000, flowType });
      const seen = await preview();
      if (!seen.ok) throw new Error("Missing Split preview");
      expect(seen.result.survivingFields).toMatchObject({
        flowType: "essential_regular",
        fxRateDate: "2026-10-28",
        splits: [{ flowType: "essential_regular" }],
      });
      expect(seen.result.conflicts).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ field: "flowType", winner: "loser" }),
          expect.objectContaining({ field: "fxRateDate", winner: "loser" }),
          expect.objectContaining({
            field: "splits",
            winner: flowType === "essential_regular" ? "loser" : "derived",
          }),
        ]),
      );
      await merge(seen.result.effect);
      const [stored] = await db
        .select()
        .from(candidates)
        .where(eq(candidates.id, input.candidateId));
      expect(stored?.evidence).toMatchObject({ merge: { conflicts: seen.result.conflicts } });
    });
  },
);

test("a Merchant assignment carries its unlocked display name and Undo restores the previous name", async () => {
  await stores.withCommittedSpace("EUR", "EUR", async (space) => {
    const { canonicalId, loserId, preview, merge, undo } = await fixture(space);
    await db.update(tx).set({ displayName: "Old name" }).where(eq(tx.id, canonicalId));
    await db
      .update(tx)
      .set({
        ...merchant,
        merchantSource: "user",
        displayName: "New name",
        lockedFields: ["merchant_id", "merchant_source", "merchant_confidence"],
      })
      .where(eq(tx.id, loserId));
    const seen = await preview();
    if (!seen.ok) throw new Error("Missing assignment preview");
    const expected = { merchantId: merchant.merchantId, displayName: "New name" };
    expect(seen.result.survivingFields).toMatchObject(expected);
    const confirmed = await merge(seen.result.effect);
    const read = () => getTransactionById(db, space.spaceId, canonicalId);
    expect(await read()).toMatchObject(expected);
    await undo(confirmed.id);
    expect(await read()).toMatchObject({ merchantId: null, displayName: "Old name" });
  });
});

test("Undo refuses a deleted Category from the original Transaction without changing the merge", async () => {
  await stores.withCommittedSpace("EUR", "EUR", async (space) => {
    const { spaceId } = space;
    const { canonicalId, loserId, preview, merge, undo, calls, hooks } = await fixture(space);
    const created = await owner(space, (write) =>
      createCategory(write, spaceId, { name: "Original purchase" }),
    );
    if (!created.ok) throw new Error("Missing Category");
    const categoryId = created.category.id;
    await db.update(tx).set({ categoryId }).where(eq(tx.id, canonicalId));
    await db
      .update(tx)
      .set({ lockedFields: ["category_id"] })
      .where(eq(tx.id, loserId));
    const seen = await preview();
    if (!seen.ok) throw new Error("Missing preview");
    const confirmed = await merge(seen.result.effect);
    expect(confirmed.result.survivingFields.categoryId).toBeNull();
    expect(await owner(space, (write) => deleteCategory(write, spaceId, categoryId))).toMatchObject(
      {
        ok: true,
      },
    );
    const read = () => mergeState(db, spaceId, [canonicalId, loserId]);
    const before = await read();
    const result = await undo(confirmed.id).catch((error: unknown) =>
      refusalOfThrown(error, {
        requestId: hooks.requestId,
        path: "activities.undo",
        type: "mutation",
        principalKind: "user",
      }),
    );
    expect(result).toMatchObject({ status: 409, body: { code: "CONFLICT", reason: "undo_stale" } });
    expect(await read()).toEqual(before);
    expect(await undoSource(db, spaceId, confirmed.id)).toMatchObject({ receipt: null });
    expect(calls).toEqual(["ledger.snapshot_balances"]);
  });
});

test("a hidden Split protects its Category until Undo without entering reports", async () => {
  await stores.withCommittedSpace("EUR", "EUR", async (space) => {
    const { spaceId } = space;
    const { canonicalId, loserId, preview, merge, undo } = await fixture(space);
    const created = await owner(space, (write) =>
      createCategory(write, spaceId, { name: "Only on the hidden Split" }),
    );
    if (!created.ok) throw new Error("Missing Category");
    const categoryId = created.category.id;
    const part = { spaceId, currency: "EUR", amountMinor: -1000 };
    await db.insert(splits).values([
      { ...part, transactionId: canonicalId },
      { ...part, transactionId: loserId, categoryId },
    ]);
    const read = () => listSplitsByTransaction(db, spaceId, loserId);
    const before = await read();
    const seen = await preview();
    if (!seen.ok) throw new Error("Missing Split preview");
    const confirmed = await merge(seen.result.effect);
    expect(await read()).toEqual([]);
    for (const basis of ["cash", "accrual"] as const) {
      const report = await reportRows(db, spaceId, { from: "2026-10-01", to: "2026-10-31", basis });
      if (report.state !== "ready" && report.state !== "partial") throw new Error("Missing report");
      expect(report.data.rows).toMatchObject([
        { id: canonicalId, splits: [{ amountMinor: -1000, categoryId: null }] },
      ]);
    }
    const deletion = await owner(space, (write) => deleteCategory(write, spaceId, categoryId));
    expect((await undo(confirmed.id)).result.type).toBe("duplicate_merged");
    expect(deletion).toEqual({
      ok: false,
      refusal: { code: "CONFLICT", reason: "category_in_use" },
    });
    expect(await read()).toEqual(before);
  });
});

async function attachmentPair(space: MintedAccount) {
  const { spaceId } = space;
  const to = await insertInBase(db, space, { id: "a" + crypto.randomUUID().slice(1) });
  const from = await insertInBase(db, space, {
    id: "b" + crypto.randomUUID().slice(1),
    mergedIntoId: to,
  });
  const id = crypto.randomUUID();
  await db
    .insert(attachments)
    .values({ id, spaceId, transactionId: from, kind: "receipt", path: "original.pdf" });
  return { id, from, to };
}

test("Attachment moves accept uppercase IDs in both directions and deny a foreign Space", async () => {
  await stores.withCommittedSpace("EUR", "EUR", async (space) => {
    const { spaceId } = space;
    const { from, to, id } = await attachmentPair(space);
    await stores.withCommittedSpace("EUR", "EUR", (other) =>
      owner(other, async (write) => {
        await expect(
          moveLedgerAttachments(write, spaceId, from, to, [id], "forward"),
        ).rejects.toThrow("Invalid canonical pair");
      }),
    );
    await owner(space, async (write) => {
      const ids = [id.toUpperCase()];
      expect(
        await moveLedgerAttachments(
          write,
          spaceId,
          from.toUpperCase(),
          to.toUpperCase(),
          ids,
          "forward",
        ),
      ).toEqual([{ id }]);
      await expect(moveLedgerAttachments(write, spaceId, to, from, ids, "forward")).rejects.toThrow(
        "Invalid canonical pair",
      );
      expect(
        await moveLedgerAttachments(
          write,
          spaceId,
          to.toUpperCase(),
          from.toUpperCase(),
          ids,
          "undo",
        ),
      ).toEqual([{ id }]);
      expect(await write.execute(sql`select current_user as role`)).toMatchObject([
        { role: "authenticated" },
      ]);
    });
  });
});

test.each([
  "removed source",
  "removed target",
  "merged target",
  "superseded target",
  "wrong direction",
])("Attachment moves refuse a %s", async (mode) => {
  await stores.withCommittedSpace("EUR", "EUR", async (space) => {
    const { spaceId } = space;
    const { from, to, id } = await attachmentPair(space);
    if (mode.startsWith("removed"))
      await db
        .update(tx)
        .set({ removedAt: "2026-10-31T00:00:00Z" })
        .where(eq(tx.id, mode === "removed source" ? from : to));
    if (mode === "merged target" || mode === "superseded target") {
      const next = await insertInBase(db, space);
      await db
        .update(tx)
        .set(mode === "merged target" ? { mergedIntoId: next } : { supersededById: next })
        .where(eq(tx.id, to));
    }
    await owner(space, async (write) => {
      const direction = mode === "wrong direction" ? "undo" : "forward";
      await expect(
        moveLedgerAttachments(write, spaceId, from, to, [id], direction),
      ).rejects.toThrow("Invalid canonical pair");
      expect(await write.execute(sql`select current_user as role`)).toMatchObject([
        { role: "authenticated" },
      ]);
    });
    expect(await db.select().from(attachments).where(eq(attachments.id, id))).toMatchObject([
      { transactionId: from },
    ]);
  });
});

test.each(["linked", "unlinked"])(
  "[control:B21-SUGGESTIONS] Undo restores only open Transfer suggestions closed by the merge (%s)",
  async (mode) => {
    const linked = mode === "linked";
    await stores.withCommittedSpace("EUR", "EUR", async (space) => {
      const { spaceId } = space;
      const { canonicalId, loserId, preview, merge, undo } = await fixture(space);
      const accountId = await mintAccount(db, spaceId, "EUR");
      const incoming = () => insertInBase(db, { ...space, accountId }, { amountMinor: 1000 });
      if (linked) {
        const inflowId = await incoming();
        await db.transaction((write) => linkPair(write, spaceId, { outflowId: loserId, inflowId }));
      }
      const [aId, bId] = orderedIds(canonicalId, await incoming());
      const suggestion = { spaceId, aId, bId, kind: "transfer" as const, score: "0.8000" };
      const id = crypto.randomUUID();
      await db.insert(transferSuggestions).values([
        { ...suggestion, id, status: "open" },
        { ...suggestion, status: "rejected" },
      ]);
      const read = () =>
        db
          .select({ id: transferSuggestions.id, status: transferSuggestions.status })
          .from(transferSuggestions)
          .where(eq(transferSuggestions.spaceId, spaceId))
          .orderBy(transferSuggestions.id);
      const before = await read();
      const seen = await preview();
      if (!seen.ok) throw new Error("Missing Transfer preview");
      const confirmed = await merge(seen.result.effect);
      expect(await read()).toEqual(
        linked ? before.map((row) => ({ ...row, status: "rejected" })) : before,
      );
      await undo(confirmed.id);
      expect(await read()).toEqual(before);
    });
  },
);

test("I5 [control:S10-UNMERGE] restore a competing suggestion only after its refusal returns to the loser", async () => {
  await stores.withCommittedSpace("EUR", "EUR", async (space) => {
    const { spaceId } = space;
    const { canonicalId, loserId, preview, merge, undo } = await fixture(space);
    const counter = await insertInBase(
      db,
      { ...space, accountId: await mintAccount(db, spaceId, "EUR") },
      { amountMinor: 1000 },
    );
    const [aId, bId] = orderedIds(counter, canonicalId);
    const [a, b] = orderedIds(counter, loserId);
    const [suggestion] = await db
      .insert(transferSuggestions)
      .values({
        spaceId,
        aId,
        bId,
        status: "open",
        kind: "transfer",
        score: "0.8000",
        evidence: {},
      })
      .returning();
    if (!suggestion) throw new Error("Missing suggestion");
    await db.insert(rejectedTransfers).values({ spaceId, aId: a, bId: b });
    const read = () =>
      db.select().from(transferSuggestions).where(eq(transferSuggestions.id, suggestion.id));
    const seen = await preview();
    if (!seen.ok) throw new Error("Missing preview");
    const confirmed = await merge(seen.result.effect);
    expect(await read()).toMatchObject([{ status: "rejected", aId, bId }]);
    expect((await undo(confirmed.id)).result.type).toBe("duplicate_merged");
    expect(await read()).toMatchObject([{ status: "open", aId, bId }]);
    expect(
      await db.select().from(rejectedTransfers).where(eq(rejectedTransfers.spaceId, spaceId)),
    ).toMatchObject([{ aId: a, bId: b }]);
  });
});
