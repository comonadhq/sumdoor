import { afterAll, beforeAll, expect, test } from "bun:test";

import { mergeState } from "@sumdoor/db/queries/duplicates";
import {
  duplicateCandidates,
  rejectedTransfers,
  transactions,
  transferSuggestions,
} from "@sumdoor/db/schema";
import { orderedIds } from "@sumdoor/ledger/candidates";
import { eq } from "drizzle-orm";
import { z } from "zod";

import { openRecomputeStores } from "../services/ledger/__tests__/recompute-commits";
import { insertInBase } from "../services/ledger/__tests__/recompute-fixture";
import { mintAccount } from "../services/ledger/__tests__/snapshot-fixture";
import { detectDuplicates } from "../services/ledger/duplicates";
import { reviewVersion } from "../services/ledger/review";
import { linkPair } from "../services/ledger/transfers";
import { dataOf, DOORS, type FourDoors, openFourDoors, refusalOf } from "./four-doors";
import { openDatabase } from "./harness";

const api = openDatabase();
const stores = openRecomputeStores(3);
const db = stores.owner;
const sql = db.$client;
const home = { homeCountry: "DE", baseCurrency: "EUR" };
const audit = z.object({ activityId: z.guid() });
let doors: FourDoors;
beforeAll(async () => {
  doors = await openFourDoors(api);
});
afterAll(async () => {
  await doors.close();
  await stores.close();
  await api.$client.end();
});

for (const door of DOORS)
  test(`[control:B21-REVIEW] ${door} counts before paging, binds preview and restores the same pair`, async () => {
    const owner = await doors.mintPerson("review", home);
    const other = await doors.mintPerson("elsewhere", home);
    try {
      const { spaceId } = owner;
      const scopes = ["transactions.read", "transactions.write", "notifications.write"];
      const bearer = await doors.mintKey(owner, scopes);
      const reader = await doors.mintKey(owner, ["transactions.read"]);
      const foreign = await doors.mintKey(other, scopes);
      const accountId = await mintAccount(db, spaceId, "EUR");
      const account = { spaceId, accountId, currency: "EUR" };
      const choice = await insertInBase(db, account, {
        rawDescription: "Station",
        notes: "keep",
        lockedFields: ["notes"],
      });
      const loserId = await insertInBase(db, account, {
        rawDescription: "Station",
        notes: "other",
        lockedFields: ["notes"],
        bookedDate: "2026-10-27",
      });
      const [aId, bId] = orderedIds(choice, loserId);
      const candidateId = crypto.randomUUID();
      const evidence = { sameAmount: true, daysApart: 3, descriptorSimilarity: 1 };
      await db
        .insert(duplicateCandidates)
        .values({ spaceId, id: candidateId, aId, bId, tier: 4, score: 1, evidence });
      const changed = await insertInBase(db, account, {
        rawDescription: "Changed amount",
        amountMinor: -1200,
        splitsStale: true,
      });
      const find = async (key = bearer, input: Record<string, unknown> = {}) =>
        dataOf(await doors.call(door, { bearer: key, procedure: "duplicates.find", input }));
      const card = { kind: "duplicate", id: candidateId, evidence, tier: 4 };
      const summary = {
        total: 2,
        affectsFigures: 2,
        byKind: {
          duplicate: 1,
          transfer_pair: 0,
          receipt_match: 0,
          splits_stale: 1,
          needs_review: 0,
          recurring_suggestion: 0,
        },
      };
      expect(await find(reader, { limit: 1 })).toMatchObject({
        summary,
        items: [{ kind: "splits_stale", id: changed }],
        nextOffset: 1,
      });
      expect(await find(reader, { limit: 1, offset: 1 })).toMatchObject({
        summary,
        items: [card],
        nextOffset: null,
      });
      expect(await find(foreign)).toMatchObject({
        summary: { total: 0, oldestAt: null },
        items: [],
      });
      const merge = { procedure: "duplicates.merge", input: { candidateId, choice } };
      const dismiss = { procedure: "duplicates.dismiss", input: { candidateId } };
      const deny = async (
        call: typeof merge | typeof dismiss | { procedure: string; input: { id: string } },
      ) => {
        expect(refusalOf(await doors.call(door, { ...call, bearer: reader })).code).toBe(
          "SCOPE_REQUIRED",
        );
        expect(refusalOf(await doors.call(door, { ...call, bearer: foreign })).code).toBe(
          "FORBIDDEN",
        );
      };
      const snapshot = () =>
        sql`select c.status,t.merged_into_id,(select count(*)::int from activities where space_id=${spaceId}) as audits from duplicate_candidates c join transactions t on t.id=${loserId} where c.id=${candidateId}`;
      const before = await snapshot();
      await deny(merge);
      await deny(dismiss);
      const challenge = await doors.call(door, { ...merge, bearer });
      if (challenge.ok || !challenge.confirmToken || !challenge.refusal.reason)
        throw new Error("Missing preview");
      expect(JSON.parse(challenge.refusal.reason)).toMatchObject({
        canonicalId: choice,
        loserId,
        survivingFields: { notes: "keep" },
        conflicts: expect.arrayContaining([
          { field: "notes", survivor: "keep", loser: "other", winner: "survivor" },
        ]),
      });
      const retry = { ...merge, bearer, confirmToken: challenge.confirmToken };
      expect(
        refusalOf(await doors.call(door, { ...retry, input: { candidateId, choice: loserId } }))
          .code,
      ).toBe("CONFIRM_REQUIRED");
      expect(refusalOf(await doors.call(door, { ...retry, bearer: owner.jwt })).code).toBe(
        "CONFIRM_REQUIRED",
      );
      expect(await snapshot()).toEqual(before);
      await sql`update transactions set notes='updated' where id=${choice}`;
      expect(refusalOf(await doors.call(door, retry)).code).toBe("CONFIRM_REQUIRED");
      const merged = dataOf(await doors.confirmed(door, { ...merge, bearer }));
      expect(merged).toMatchObject({ canonicalId: choice, loserId });
      expect(await find()).toMatchObject({ summary: { total: 1, byKind: { duplicate: 0 } } });
      const undo = { procedure: "activities.undo", input: { id: audit.parse(merged).activityId } };
      await deny(undo);
      expect(dataOf(await doors.confirmed(door, { ...undo, bearer }))).toMatchObject({
        type: "duplicate_merged",
      });
      expect(await find()).toMatchObject({ summary, items: [{ id: changed }, card] });
      const dismissed = audit.parse(dataOf(await doors.call(door, { ...dismiss, bearer })));
      expect(await sql`select type from activities where id=${dismissed.activityId}`).toMatchObject(
        [{ type: "duplicate_dismissed" }],
      );
      await db.transaction((tx) => detectDuplicates(tx, spaceId, { transactionId: choice }));
      expect(await find()).toMatchObject({ summary: { total: 1, byKind: { duplicate: 0 } } });
    } finally {
      await owner.user.drop();
      await other.user.drop();
    }
  }, 20000);

test("[control:B21-SOURCE] review keeps a reconnect outside the figures and refuses broken reads", async () => {
  const owner = await doors.mintPerson("reconnected", home);
  try {
    const { spaceId } = owner;
    const accountId = await mintAccount(db, spaceId, "EUR");
    const id = await insertInBase(
      db,
      { accountId, spaceId, currency: "EUR" },
      { status: "needs_review" },
    );
    const read = () =>
      doors.call("rest", { bearer: owner.jwt, procedure: "duplicates.find", input: {} });
    const payload = { matched: 5, leftover: 1, accountsRebound: 1 };
    await sql`insert into activities(space_id,type,band,priority,actor_kind,payload,status,dedup_key,correlation_id,user_id)
      values (${spaceId},'relink_merged','notify',2,'system',${JSON.stringify(payload)},'unread','reconnect','review',${owner.user.id})`;
    expect(dataOf(await read())).toMatchObject({
      complete: true,
      reconnect: payload,
      summary: { total: 1, affectsFigures: 1 },
      items: [{ kind: "needs_review", reason: "check_currency", id }],
    });
    await sql`insert into activities(space_id,type,band,priority,actor_kind,payload,status,dedup_key,correlation_id,user_id)
      values (${spaceId},'relink_merged','notify',2,'system','{}','unread','broken','review',${owner.user.id})`;
    expect((await read()).ok).toBe(false);
  } finally {
    await owner.user.drop();
  }
});

async function proposePair(
  spaceId: string,
  accountId: string,
  description: string,
  { first, ...fields }: { first?: string } & Parameters<typeof insertInBase>[2] = {},
) {
  const account = { spaceId, accountId, currency: "EUR" };
  const row = () => insertInBase(db, account, { rawDescription: description, ...fields });
  return proposal(spaceId, first ?? (await row()), await row(), "open");
}

async function proposal(spaceId: string, one: string, two: string, status: "open" | "dismissed") {
  const [aId, bId] = orderedIds(one, two);
  const id = crypto.randomUUID();
  const evidence = { sameAmount: true, daysApart: 0, descriptorSimilarity: 1 };
  await db
    .insert(duplicateCandidates)
    .values({ spaceId, id, aId, bId, tier: 4, score: 1, evidence, status });
  return { candidateId: id, choice: aId, loserId: bId };
}

const selectedCards = z.object({
  items: z.array(z.object({ id: z.guid(), version: z.hash("sha256") })),
});

type ProposedPair = Awaited<ReturnType<typeof proposePair>>;

async function bulkMerge(bearer: string, pairs: ProposedPair[]) {
  const { items } = selectedCards.parse(
    dataOf(await doors.call("rest", { bearer, procedure: "duplicates.find", input: {} })),
  );
  const selection = pairs.map(({ candidateId, choice }) => {
    const card = items.find(({ id }) => id === candidateId);
    if (!card) throw new Error("Missing selected pair");
    return { candidateId, choice, version: card.version };
  });
  return { bearer, procedure: "duplicates.merge", input: { selection } };
}

async function expectCoupledRefusal(
  spaceId: string,
  bearer: string,
  pairs: ProposedPair[],
  extra: string[] = [],
) {
  const ids = [...pairs.flatMap(({ choice, loserId }) => [choice, loserId]), ...extra];
  const call = await bulkMerge(bearer, pairs);
  const snapshot = async () => ({
    state: await mergeState(db, spaceId, ids),
    audits: await sql`select id from activities where space_id=${spaceId} order by id`,
  });
  const before = await snapshot();
  const response = await doors.call("rest", call);
  expect(await snapshot()).toEqual(before);
  if (response.ok) throw new Error("Unexpected merge");
  expect(response.status).toBe(409);
  expect(response.refusal).toEqual({ code: "CONFLICT", reason: "stale_merge" });
  expect(response.confirmToken).toBeUndefined();
}

test.each(["transfers", "rejected_transfers", "transfer_suggestions"])(
  "[control:B21-SHARED-TRANSFER] bulk merge refuses shared %s before confirmation",
  async (relation) => {
    const owner = await doors.mintPerson("linked", home);
    try {
      const { spaceId } = owner;
      const bearer = await doors.mintKey(owner, ["transactions.read", "transactions.write"]);
      const out = await proposePair(spaceId, await mintAccount(db, spaceId, "EUR"), "Outgoing");
      const incoming = await proposePair(
        spaceId,
        await mintAccount(db, spaceId, "EUR"),
        "Incoming",
        {
          amountMinor: 1000,
        },
      );
      const [aId, bId] = orderedIds(out.loserId, incoming.loserId);
      if (relation === "transfers")
        await db.transaction((write) =>
          linkPair(write, spaceId, { outflowId: out.loserId, inflowId: incoming.loserId }),
        );
      else if (relation === "rejected_transfers")
        await db.insert(rejectedTransfers).values({ spaceId, aId, bId, reason: "Separate" });
      else
        await db
          .insert(transferSuggestions)
          .values({ spaceId, aId, bId, kind: "transfer", score: "0.8000", status: "open" });
      await expectCoupledRefusal(spaceId, bearer, [out, incoming]);
    } finally {
      await owner.user.drop();
    }
  },
);

const merchant = {
  merchantId: "b1800000-0000-4000-8000-000000000001",
  merchantSource: "exact" as const,
  merchantConfidence: 100,
};

test.each(["purchase first", "refund first", "projected date"])(
  "[control:B21-REFUND-PAIR] bulk merge refuses refund coupling (%s)",
  async (order) => {
    const owner = await doors.mintPerson("refund", home);
    try {
      const { spaceId, jwt } = owner;
      const account = await mintAccount(db, spaceId, "EUR");
      const purchase = await proposePair(spaceId, account, "Purchase", {
        bookedDate: "2026-10-29",
      });
      await db.update(transactions).set(merchant).where(eq(transactions.id, purchase.loserId));
      await db
        .update(transactions)
        .set({ lockedFields: ["merchant_id"] })
        .where(eq(transactions.id, purchase.choice));
      const refund = await proposePair(spaceId, account, "Refund", {
        ...merchant,
        amountMinor: 1000,
        kind: "refund",
      });
      if (order === "projected date") {
        await db
          .update(transactions)
          .set({ authorizedDate: "2026-10-27" })
          .where(eq(transactions.id, refund.choice));
        await db
          .update(transactions)
          .set({ bookedDate: "2026-10-28", lockedFields: ["authorized_date"] })
          .where(eq(transactions.id, refund.loserId));
      }
      await expectCoupledRefusal(
        spaceId,
        jwt,
        order === "refund first" ? [refund, purchase] : [purchase, refund],
      );
    } finally {
      await owner.user.drop();
    }
  },
);

test("[control:B21-SHARED-CREDIT] bulk merge refuses two purchases that reclassify one locked credit", async () => {
  const owner = await doors.mintPerson("purchases", home);
  try {
    const { spaceId, jwt } = owner;
    const accountId = await mintAccount(db, spaceId, "EUR");
    const first = await proposePair(spaceId, accountId, "First", merchant);
    const second = await proposePair(spaceId, accountId, "Second", merchant);
    const pairs = [first, second];
    const independent = await doors.call("rest", await bulkMerge(jwt, pairs));
    expect(refusalOf(independent).code).toBe("CONFIRM_REQUIRED");
    const credit = await insertInBase(
      db,
      { spaceId, accountId, currency: "EUR" },
      {
        ...merchant,
        amountMinor: 500,
        kind: "refund",
        lockedFields: ["kind"],
      },
    );
    await expectCoupledRefusal(spaceId, jwt, pairs, [credit]);
  } finally {
    await owner.user.drop();
  }
});

test("[control:B21-MOVE-DISMISSAL] bulk merge moves an unrelated dismissal and Undo restores its original pair", async () => {
  const owner = await doors.mintPerson("dismissal", home);
  try {
    const { spaceId, jwt } = owner;
    const accountId = await mintAccount(db, spaceId, "EUR");
    const first = await proposePair(spaceId, accountId, "Market");
    const second = await proposePair(spaceId, accountId, "Station");
    const peer = await insertInBase(db, { spaceId, accountId, currency: "EUR" });
    const dismissed = await proposal(spaceId, first.loserId, peer, "dismissed");
    const read = async (id: string) => {
      const [row] = await db
        .select()
        .from(duplicateCandidates)
        .where(eq(duplicateCandidates.id, id));
      if (!row) throw new Error("Missing decision");
      return { aId: row.aId, bId: row.bId, status: row.status, evidence: row.evidence };
    };
    const before = await read(dismissed.candidateId);
    const call = await bulkMerge(jwt, [first, second]);
    const challenge = await doors.call("rest", call);
    if (challenge.ok) throw new Error("Missing preview");
    expect(challenge.status).toBe(412);
    const response = await doors.call("rest", { ...call, confirmToken: challenge.confirmToken });
    const [merged] = z
      .object({ decisions: z.array(audit).length(2) })
      .parse(dataOf(response)).decisions;
    if (!merged) throw new Error("Missing merge audit");
    const [aId, bId] = orderedIds(first.choice, peer);
    expect(await read(dismissed.candidateId)).toEqual({ ...before, aId, bId });
    expect(await read(first.candidateId)).toMatchObject({
      status: "merged",
      evidence: {
        merge: {
          before: {
            decisions: expect.arrayContaining([
              { id: dismissed.candidateId, aId: before.aId, bId: before.bId, status: "dismissed" },
            ]),
          },
        },
      },
    });
    const other = await read(second.candidateId);
    const undo = {
      bearer: jwt,
      procedure: "activities.undo",
      input: { id: merged.activityId },
    };
    expect(dataOf(await doors.confirmed("rest", undo))).toMatchObject({ type: "duplicate_merged" });
    expect(await read(dismissed.candidateId)).toEqual(before);
    expect(await read(first.candidateId)).toMatchObject({ status: "open" });
    expect(await read(second.candidateId)).toEqual(other);
  } finally {
    await owner.user.drop();
  }
});

test.each(["open destination", "selected survivor", "selected loser"])(
  "[control:B21-DISMISSAL-COLLISION] bulk merge refuses a dismissal collision (%s)",
  async (collision) => {
    const owner = await doors.mintPerson("collision", home);
    try {
      const { spaceId, jwt } = owner;
      const accountId = await mintAccount(db, spaceId, "EUR");
      const first = await proposePair(spaceId, accountId, "Market");
      const second = await proposePair(spaceId, accountId, "Station");
      const peer =
        collision === "open destination"
          ? await insertInBase(db, { spaceId, accountId, currency: "EUR" })
          : collision === "selected survivor"
            ? second.choice
            : second.loserId;
      await proposal(spaceId, first.loserId, peer, "dismissed");
      if (collision === "open destination") await proposal(spaceId, first.choice, peer, "open");
      await expectCoupledRefusal(spaceId, jwt, [first, second]);
    } finally {
      await owner.user.drop();
    }
  },
);

for (const door of DOORS)
  test(`[control:B21-BULK] ${door} confirms exactly two pairs and audits and restores each once`, async () => {
    const owner = await doors.mintPerson("bulk", home);
    try {
      const { spaceId } = owner;
      const scopes = ["transactions.read", "transactions.write", "notifications.write"];
      const bearer = await doors.mintKey(owner, scopes);
      const account = await mintAccount(db, spaceId, "EUR");
      const first = await proposePair(spaceId, account, "Market");
      const second = await proposePair(spaceId, account, "Station");
      const untouched = await proposePair(spaceId, account, "Bakery");
      const find = async () =>
        dataOf(await doors.call(door, { bearer, procedure: "duplicates.find", input: {} }));
      const selection = async () => {
        const { items } = selectedCards.parse(await find());
        return [second, first].map(({ candidateId, choice }) => {
          const card = items.find((item) => item.id === candidateId);
          if (!card) throw new Error("Missing selected pair");
          return { candidateId, choice, version: card.version };
        });
      };
      const untouchedCard = async () =>
        selectedCards.parse(await find()).items.find(({ id }) => id === untouched.candidateId);
      const original = await untouchedCard();
      expect(original?.id).toBe(untouched.candidateId);
      const input = { selection: await selection() };
      const merge = { procedure: "duplicates.merge", bearer, input };
      const challenge = await doors.call(door, merge);
      if (challenge.ok || !challenge.confirmToken || !challenge.refusal.reason)
        throw new Error("Missing selection preview");
      expect(JSON.parse(challenge.refusal.reason)).toMatchObject({
        decisions: [second, first].map(({ candidateId, choice, loserId }) => ({
          candidateId,
          canonicalId: choice,
          loserId,
        })),
      });
      const retry = { ...merge, confirmToken: challenge.confirmToken };
      const result = z
        .object({ decisions: z.array(audit).length(2) })
        .parse(dataOf(await doors.call(door, retry)));
      expect(refusalOf(await doors.call(door, retry)).code).toBe("FORBIDDEN");
      expect(await find()).toMatchObject({
        summary: { total: 1 },
        items: [{ id: untouched.candidateId }],
      });
      expect(await untouchedCard()).toEqual(original);
      expect(
        await sql`select type,count(*)::int as count from activities where space_id=${spaceId} and type in ('duplicate_merged','transaction_canonical_moved') group by type order by type`,
      ).toMatchObject([
        { type: "duplicate_merged", count: 2 },
        { type: "transaction_canonical_moved", count: 2 },
      ]);
      for (const { activityId } of result.decisions) {
        const undo = { bearer, procedure: "activities.undo", input: { id: activityId } };
        expect(dataOf(await doors.confirmed(door, undo))).toMatchObject({
          type: "duplicate_merged",
        });
        expect((await doors.confirmed(door, undo)).ok).toBe(false);
      }
      const dismiss = {
        procedure: "duplicates.dismiss",
        bearer,
        input: {
          selection: (await selection()).map(({ candidateId, version }) => ({
            candidateId,
            version,
          })),
        },
      };
      const dismissed = z
        .object({ decisions: z.array(audit).length(2) })
        .parse(dataOf(await doors.call(door, dismiss)));
      expect(refusalOf(await doors.call(door, dismiss)).code).toBe("FORBIDDEN");
      expect(await find()).toMatchObject({
        summary: { total: 1 },
        items: [{ id: untouched.candidateId }],
      });
      expect(await untouchedCard()).toEqual(original);
      for (const { activityId } of dismissed.decisions)
        expect(await sql`select type from activities where id=${activityId}`).toMatchObject([
          { type: "duplicate_dismissed" },
        ]);
    } finally {
      await owner.user.drop();
    }
  }, 30000);

for (const door of DOORS)
  test(`[control:B21-SELECTION] ${door} refuses a changed, overlapping or inaccessible set before writing`, async () => {
    const owner = await doors.mintPerson("selection", home);
    const other = await doors.mintPerson("separate", home);
    try {
      const { spaceId } = owner;
      const bearer = await doors.mintKey(owner, ["transactions.read", "transactions.write"]);
      const reader = await doors.mintKey(owner, ["transactions.read"]);
      const account = await mintAccount(db, spaceId, "EUR");
      const first = await proposePair(spaceId, account, "Market");
      const second = await proposePair(spaceId, account, "Library");
      const shared = await proposePair(spaceId, account, "Market", { first: first.choice });
      const foreign = await proposePair(
        other.spaceId,
        await mintAccount(db, other.spaceId, "EUR"),
        "Private",
      );
      const find = async () =>
        selectedCards.parse(
          dataOf(await doors.call(door, { bearer, procedure: "duplicates.find", input: {} })),
        ).items;
      const before = await find();
      const select = ({ candidateId, choice }: typeof first) => ({
        candidateId,
        choice,
        version: z.string().parse(before.find(({ id }) => id === candidateId)?.version),
      });
      const one = select(first);
      const two = select(second);
      const selection = [one, two];
      const merge = { bearer, procedure: "duplicates.merge", input: { selection } };
      const challenge = await doors.call(door, merge);
      if (challenge.ok || !challenge.confirmToken) throw new Error("Missing preview");
      const retry = { ...merge, confirmToken: challenge.confirmToken };
      const hidesAnotherCard = [{ ...one, choice: first.loserId }, two];
      expect(
        refusalOf(await doors.call(door, { ...merge, input: { selection: hidesAnotherCard } }))
          .code,
      ).toBe("CONFLICT");
      for (const changed of [[one], [two, one], [one, { ...two, choice: second.loserId }]])
        expect(
          refusalOf(await doors.call(door, { ...retry, input: { selection: changed } })).code,
        ).toBe("CONFIRM_REQUIRED");
      expect(refusalOf(await doors.call(door, { ...retry, bearer: owner.jwt })).code).toBe(
        "CONFIRM_REQUIRED",
      );
      const unchanged = async () => {
        expect(
          await sql`select count(*)::int as decisions from activities where space_id=${spaceId} and type in ('duplicate_merged','duplicate_dismissed','transaction_canonical_moved')`,
        ).toMatchObject([{ decisions: 0 }]);
        expect((await find()).map(({ id }) => id)).toEqual(before.map(({ id }) => id));
      };
      for (const procedure of ["duplicates.merge", "duplicates.dismiss"]) {
        const call = (rows: typeof selection, key = bearer) =>
          doors.call(door, {
            procedure,
            bearer: key,
            input: {
              selection:
                procedure === merge.procedure
                  ? rows
                  : rows.map(({ candidateId, version }) => ({ candidateId, version })),
            },
          });
        expect(refusalOf(await call(selection, reader)).code).toBe("SCOPE_REQUIRED");
        const mixed = await call([one, { ...two, candidateId: foreign.candidateId }]);
        expect(refusalOf(mixed).code).toBe("FORBIDDEN");
        expect(refusalOf(mixed)).toEqual(
          refusalOf(await call([one, { ...two, candidateId: crypto.randomUUID() }])),
        );
        expect(JSON.stringify(mixed)).not.toContain(foreign.candidateId);
        expect(JSON.stringify(mixed)).not.toContain("Private");
        for (const invalid of [
          [one, one],
          [one, select(shared)],
        ])
          expect(refusalOf(await call(invalid)).code).toBe("CONFLICT");
      }
      expect(await find()).toEqual(before);
      await unchanged();
      await sql`insert into transaction_splits(space_id,transaction_id,currency,amount_minor,note) values (${spaceId},${second.choice},'EUR',-1000,'New split')`;
      expect(refusalOf(await doors.call(door, retry)).code).toBe("CONFIRM_REQUIRED");
      await unchanged();
      await sql`update duplicate_candidates set evidence=jsonb_set(evidence,'{daysApart}','2') where id=${second.candidateId}`;
      expect(refusalOf(await doors.call(door, retry)).code).toBe("CONFLICT");
      const dismiss = {
        bearer,
        procedure: "duplicates.dismiss",
        input: {
          selection: selection.map(({ candidateId, version }) => ({ candidateId, version })),
        },
      };
      expect(refusalOf(await doors.call(door, dismiss)).code).toBe("CONFLICT");
      await unchanged();
      await sql`update transactions set notes='New note' where id=${first.choice}`;
      expect(
        refusalOf(
          await doors.call(door, {
            ...dismiss,
            input: { selection: [{ candidateId: one.candidateId, version: one.version }] },
          }),
        ).code,
      ).toBe("CONFLICT");
      await unchanged();
      dataOf(
        await doors.call(door, {
          bearer,
          procedure: "duplicates.dismiss",
          input: { candidateId: two.candidateId },
        }),
      );
      expect(refusalOf(await doors.call(door, dismiss)).code).toBe("FORBIDDEN");
      expect((await find()).map(({ id }) => id)).toContain(one.candidateId);
    } finally {
      await owner.user.drop();
      await other.user.drop();
    }
  }, 30000);

test("[control:B21-RACE] opposite selection orders acquire the same locks and only one request commits", async () => {
  const owner = await doors.mintPerson("ordered", home);
  try {
    const { spaceId } = owner;
    const account = await mintAccount(db, spaceId, "EUR");
    await proposePair(spaceId, account, "Tram");
    await proposePair(spaceId, account, "Station");
    const bearer = owner.jwt;
    const { items } = selectedCards.parse(
      dataOf(await doors.call("rest", { bearer, procedure: "duplicates.find", input: {} })),
    );
    const dismiss = (cards: typeof items) =>
      doors.call("rest", {
        bearer,
        procedure: "duplicates.dismiss",
        input: { selection: cards.map(({ id, version }) => ({ candidateId: id, version })) },
      });
    const answers = await Promise.all([dismiss(items), dismiss([...items].reverse())]);
    expect(answers.filter((answer) => answer.ok)).toHaveLength(1);
    for (const answer of answers)
      if (!answer.ok) expect(["CONFLICT", "FORBIDDEN"]).toContain(answer.refusal.code);
    expect(
      await sql`select count(*)::int as count from activities where space_id=${spaceId} and type='duplicate_dismissed'`,
    ).toMatchObject([{ count: 2 }]);
  } finally {
    await owner.user.drop();
  }
});

test("[control:B21-VERSION] reviewVersion binds the evidence and both ordered Transaction versions", () => {
  const pair = {
    id: "candidate",
    aId: "first",
    bId: "second",
    tier: 4,
    score: 1,
    evidence: { sameAmount: true, daysApart: 1, descriptorSimilarity: 1 },
    updatedAt: "2026-10-31T12:00:00Z",
  };
  const version = reviewVersion(pair, "10", "11");
  expect(reviewVersion({ ...pair }, "10", "11")).toBe(version);
  expect(
    reviewVersion({ ...pair, evidence: { ...pair.evidence, daysApart: 2 } }, "10", "11"),
  ).not.toBe(version);
  expect(reviewVersion(pair, "12", "11")).not.toBe(version);
  expect(reviewVersion(pair, "10", "12")).not.toBe(version);
  expect(reviewVersion(pair, "11", "10")).not.toBe(version);
});
