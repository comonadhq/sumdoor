import { afterAll, beforeAll, expect, test } from "bun:test";

import { duplicateCandidates } from "@sumdoor/db/schema";
import { orderedIds } from "@sumdoor/ledger/candidates";
import { z } from "zod";

import { openRecomputeStores } from "../services/ledger/__tests__/recompute-commits";
import { insertInBase } from "../services/ledger/__tests__/recompute-fixture";
import { mintAccount } from "../services/ledger/__tests__/snapshot-fixture";
import { detectDuplicates } from "../services/ledger/duplicates";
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
