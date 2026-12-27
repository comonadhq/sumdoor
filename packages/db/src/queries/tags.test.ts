import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { eq } from "drizzle-orm";

import * as dbRoot from "../index";
import { transactions } from "../schema";
import { openRoleTestDb, type RoleTestDb, type SeededPersonas } from "../test/roles";
import { createAccount } from "./accounts";
import type { Db } from "./db";
import {
  addTransactionTags,
  findOrCreateTagByName,
  findTagsByNames,
  listTags,
  listTagsForTransaction,
  removeTransactionTags,
  setTransactionTags,
  uniqueTagNamesToAdd,
} from "./tags";

const REPO_ROOT = resolve(import.meta.dir, "../../../..");
const API_SRC_DIR = join(REPO_ROOT, "apps/api/src");
const TAGS_QUERY_FILE = join(import.meta.dir, "tags.ts");

let helper: RoleTestDb;
let personas: SeededPersonas;

beforeAll(async () => {
  helper = await openRoleTestDb();
  personas = await helper.seededPersonas();
});

afterAll(async () => {
  await helper?.close();
});

async function seedTransactions(
  tx: Db,
  spaceId: string,
  count: number,
  extra: Partial<typeof transactions.$inferInsert> = {},
): Promise<readonly string[]> {
  const { account } = await createAccount(tx, spaceId, {
    name: `Tag Acc ${count}`,
    kind: "checking",
    classification: "asset",
    currency: "GBP",
    manual: true,
  });
  const rows = await tx
    .insert(transactions)
    .values(
      Array.from({ length: count }, (_, idx) => ({
        spaceId,
        accountId: account.id,
        bookedDate: "2026-04-12",
        amountMinor: -(idx + 1) * 100,
        currency: "GBP",
        status: "posted" as const,
        rawDescription: `TAG TXN ${idx}`,
        manual: true,
        ...extra,
      })),
    )
    .returning({ id: transactions.id });
  return rows.map((row) => row.id);
}

describe("packages/db/src/queries/tags.ts", () => {
  test("[control:B07-S6-TAGS-CRUD] deduplicates tag names trimmed/case-insensitively and sets, adds, and removes transaction tags under authenticated role", async () => {
    await helper.withRolledBackRole(
      { role: "authenticated", userId: personas.owner.userId },
      async (tx) => {
        const suffix = crypto.randomUUID().slice(0, 8);
        const travelRes = await findOrCreateTagByName(
          tx,
          personas.owner.spaceId,
          `  Travel-${suffix}  `,
        );
        const travel = travelRes.tag;
        expect(travelRes.created).toBe(true);
        expect(travelRes.events).toEqual([
          {
            event: "tag.created",
            keyParts: [travel.id],
            payload: { tagId: travel.id },
            undo: null,
          },
        ]);
        const travelAgainRes = await findOrCreateTagByName(
          tx,
          personas.owner.spaceId,
          `TRAVEL-${suffix.toUpperCase()}`,
        );
        expect(travelAgainRes.tag.id).toBe(travel.id);
        expect(travelAgainRes.created).toBe(false);
        expect(travelAgainRes.events).toEqual([]);
        expect(travel.name).toBe(`Travel-${suffix}`);

        const { tag: cafe } = await findOrCreateTagByName(
          tx,
          personas.owner.spaceId,
          `CAFÉ-${suffix}`,
        );
        const { tag: cafeLower } = await findOrCreateTagByName(
          tx,
          personas.owner.spaceId,
          `café-${suffix.toUpperCase()}`,
        );
        expect(cafeLower.id).toBe(cafe.id);

        const { tag: zeta } = await findOrCreateTagByName(
          tx,
          personas.owner.spaceId,
          `Zeta-${suffix}`,
        );
        const { tag: work } = await findOrCreateTagByName(
          tx,
          personas.owner.spaceId,
          `work-${suffix}`,
        );

        await expect(
          findOrCreateTagByName(tx, personas.owner.spaceId, "   "),
        ).rejects.toMatchObject({ name: "TagsQueryError", code: "invalid_input" });

        const allTags = await listTags(tx, personas.owner.spaceId);
        const createdIds = new Set([travel.id, cafe.id, work.id, zeta.id]);
        expect(allTags.filter((row) => createdIds.has(row.id)).map((row) => row.id)).toEqual([
          cafe.id,
          travel.id,
          work.id,
          zeta.id,
        ]);

        const [txn1, txn2] = await seedTransactions(tx, personas.owner.spaceId, 2);
        if (!txn1 || !txn2) throw new Error("expected 2 seeded transactions");

        const replaced = await setTransactionTags(tx, personas.owner.spaceId, txn1, [
          work.id,
          cafe.id,
          work.id,
        ]);
        expect(replaced?.tags.map((row) => row.id)).toEqual([cafe.id, work.id]);
        const sortedCafeWork = [cafe.id, work.id].sort();
        expect(replaced?.events).toEqual([
          {
            event: "transaction.updated",
            keyParts: [txn1],
            payload: {
              transactionId: txn1,
              diff: [{ field: "tags", old: [], new: sortedCafeWork }],
              lockedFields: [],
            },
            undo: {
              op: "transaction.revert",
              transactionId: txn1,
              tags: { op: "set", before: [], after: sortedCafeWork },
            },
          },
        ]);

        const updatedSet = await setTransactionTags(tx, personas.owner.spaceId, txn1, [travel.id]);
        expect(updatedSet?.tags.map((row) => row.id)).toEqual([travel.id]);
        expect(updatedSet?.events[0]?.undo).toEqual({
          op: "transaction.revert",
          transactionId: txn1,
          tags: { op: "set", before: sortedCafeWork, after: [travel.id] },
        });
        const unchangedSet = await setTransactionTags(tx, personas.owner.spaceId, txn1, [
          travel.id,
        ]);
        expect(unchangedSet?.events).toEqual([]);

        const seededOverlap = await setTransactionTags(tx, personas.owner.spaceId, txn1, [
          travel.id,
          work.id,
        ]);
        const overlapTravelWork = [travel.id, work.id].sort();
        expect(seededOverlap?.events[0]?.undo).toEqual({
          op: "transaction.revert",
          transactionId: txn1,
          tags: { op: "set", before: [travel.id], after: overlapTravelWork },
        });
        const partialOverlapSet = await setTransactionTags(tx, personas.owner.spaceId, txn1, [
          work.id,
          cafe.id,
        ]);
        expect(partialOverlapSet?.events).toEqual([
          {
            event: "transaction.updated",
            keyParts: [txn1],
            payload: {
              transactionId: txn1,
              diff: [{ field: "tags", old: overlapTravelWork, new: sortedCafeWork }],
              lockedFields: [],
            },
            undo: {
              op: "transaction.revert",
              transactionId: txn1,
              tags: { op: "set", before: overlapTravelWork, after: sortedCafeWork },
            },
          },
        ]);
        const partialRemoveWithUnattached = await removeTransactionTags(
          tx,
          personas.owner.spaceId,
          [txn1],
          [cafe.id, travel.id],
        );
        expect(partialRemoveWithUnattached.events).toEqual([
          {
            event: "transaction.updated",
            keyParts: [txn1],
            payload: {
              transactionId: txn1,
              diff: [{ field: "tags", old: sortedCafeWork, new: [work.id] }],
              lockedFields: [],
            },
            undo: {
              op: "transaction.revert",
              transactionId: txn1,
              tags: { op: "attach", tagIds: [cafe.id] },
            },
          },
        ]);
        await setTransactionTags(tx, personas.owner.spaceId, txn1, [travel.id]);

        await expect(
          findOrCreateTagByName(tx, personas.owner.spaceId, "bad\uD800tag"),
        ).rejects.toMatchObject({ name: "TagsQueryError", code: "invalid_input" });
        await expect(
          findOrCreateTagByName(tx, personas.owner.spaceId, "bad\u0000tag"),
        ).rejects.toMatchObject({ name: "TagsQueryError", code: "invalid_input" });

        const sortPairs = (
          pairs: ReadonlyArray<{ readonly transactionId: string; readonly tagId: string }>,
        ) =>
          [...pairs].sort((a, b) =>
            a.transactionId < b.transactionId
              ? -1
              : a.transactionId > b.transactionId
                ? 1
                : a.tagId < b.tagId
                  ? -1
                  : a.tagId > b.tagId
                    ? 1
                    : 0,
          );

        const emptyAdd = await addTransactionTags(tx, personas.owner.spaceId, [txn1, txn2], []);
        expect(emptyAdd).toEqual({
          ok: true,
          updatedTransactionIds: [],
          missingTransactionIds: [],
          addedPairs: [],
          addedCount: 0,
          events: [],
        });

        const emptyRemove = await removeTransactionTags(
          tx,
          personas.owner.spaceId,
          [txn1, txn2],
          [],
        );
        expect(emptyRemove).toEqual({
          ok: true,
          updatedTransactionIds: [],
          missingTransactionIds: [],
          removedPairs: [],
          removedCount: 0,
          events: [],
        });

        await expect(
          Reflect.apply(addTransactionTags, undefined, [tx, personas.owner.spaceId, [], [work.id]]),
        ).rejects.toMatchObject({ name: "TagsQueryError", code: "invalid_input" });
        await expect(
          Reflect.apply(removeTransactionTags, undefined, [
            tx,
            personas.owner.spaceId,
            [],
            [work.id],
          ]),
        ).rejects.toMatchObject({ name: "TagsQueryError", code: "invalid_input" });

        const partialOverlapAdd = await addTransactionTags(
          tx,
          personas.owner.spaceId,
          [txn1, txn2],
          [travel.id],
        );
        expect(partialOverlapAdd).toEqual({
          ok: true,
          updatedTransactionIds: [txn2],
          missingTransactionIds: [],
          addedPairs: [{ transactionId: txn2, tagId: travel.id }],
          addedCount: 1,
          events: [
            {
              event: "transaction.updated",
              keyParts: [txn2],
              payload: {
                transactionId: txn2,
                diff: [{ field: "tags", old: [], new: [travel.id] }],
                lockedFields: [],
              },
              undo: {
                op: "transaction.revert",
                transactionId: txn2,
                tags: { op: "detach", tagIds: [travel.id] },
              },
            },
          ],
        });

        const bulkAdd = await addTransactionTags(
          tx,
          personas.owner.spaceId,
          [txn1, txn2],
          [travel.id, work.id],
        );
        const sortedTravelWork = [travel.id, work.id].sort();
        expect(bulkAdd).toEqual({
          ok: true,
          updatedTransactionIds: [txn1, txn2],
          missingTransactionIds: [],
          addedPairs: sortPairs([
            { transactionId: txn1, tagId: work.id },
            { transactionId: txn2, tagId: work.id },
          ]),
          addedCount: 2,
          events: [
            {
              event: "transaction.updated",
              keyParts: [txn1],
              payload: {
                transactionId: txn1,
                diff: [{ field: "tags", old: [travel.id], new: sortedTravelWork }],
                lockedFields: [],
              },
              undo: {
                op: "transaction.revert",
                transactionId: txn1,
                tags: { op: "detach", tagIds: [work.id] },
              },
            },
            {
              event: "transaction.updated",
              keyParts: [txn2],
              payload: {
                transactionId: txn2,
                diff: [{ field: "tags", old: [travel.id], new: sortedTravelWork }],
                lockedFields: [],
              },
              undo: {
                op: "transaction.revert",
                transactionId: txn2,
                tags: { op: "detach", tagIds: [work.id] },
              },
            },
          ],
        });
        expect(
          (await listTagsForTransaction(tx, personas.owner.spaceId, txn2)).map((r) => r.id),
        ).toEqual([travel.id, work.id]);

        const bulkRemove = await removeTransactionTags(
          tx,
          personas.owner.spaceId,
          [txn1, txn2],
          [work.id],
        );
        expect(bulkRemove).toEqual({
          ok: true,
          updatedTransactionIds: [txn1, txn2],
          missingTransactionIds: [],
          removedPairs: sortPairs([
            { transactionId: txn1, tagId: work.id },
            { transactionId: txn2, tagId: work.id },
          ]),
          removedCount: 2,
          events: [
            {
              event: "transaction.updated",
              keyParts: [txn1],
              payload: {
                transactionId: txn1,
                diff: [{ field: "tags", old: sortedTravelWork, new: [travel.id] }],
                lockedFields: [],
              },
              undo: {
                op: "transaction.revert",
                transactionId: txn1,
                tags: { op: "attach", tagIds: [work.id] },
              },
            },
            {
              event: "transaction.updated",
              keyParts: [txn2],
              payload: {
                transactionId: txn2,
                diff: [{ field: "tags", old: sortedTravelWork, new: [travel.id] }],
                lockedFields: [],
              },
              undo: {
                op: "transaction.revert",
                transactionId: txn2,
                tags: { op: "attach", tagIds: [work.id] },
              },
            },
          ],
        });
        expect(
          (await listTagsForTransaction(tx, personas.owner.spaceId, txn1)).map((r) => r.id),
        ).toEqual([travel.id]);

        const clearedTags = await setTransactionTags(tx, personas.owner.spaceId, txn1, []);
        expect(clearedTags?.tags).toEqual([]);
        expect(clearedTags?.events).toHaveLength(1);

        const partialOverlapRemove = await removeTransactionTags(
          tx,
          personas.owner.spaceId,
          [txn1, txn2],
          [travel.id],
        );
        expect(partialOverlapRemove).toEqual({
          ok: true,
          updatedTransactionIds: [txn2],
          missingTransactionIds: [],
          removedPairs: [{ transactionId: txn2, tagId: travel.id }],
          removedCount: 1,
          events: [
            {
              event: "transaction.updated",
              keyParts: [txn2],
              payload: {
                transactionId: txn2,
                diff: [{ field: "tags", old: [travel.id], new: [] }],
                lockedFields: [],
              },
              undo: {
                op: "transaction.revert",
                transactionId: txn2,
                tags: { op: "attach", tagIds: [travel.id] },
              },
            },
          ],
        });
      },
    );
  });

  test("[control:B07-S6-TAGS-ISOLATION] enforces Space isolation and all-or-nothing bulk tag mutations under BYPASSRLS beside positive controls", async () => {
    await helper.withRolledBackRole({ role: "sumdoor_service" }, async (tx) => {
      const { tag: ownerTag } = await findOrCreateTagByName(tx, personas.owner.spaceId, "OwnerTag");
      const { tag: otherTag } = await findOrCreateTagByName(tx, personas.other.spaceId, "OtherTag");
      const { tag: otherTagTwo } = await findOrCreateTagByName(
        tx,
        personas.other.spaceId,
        "OtherTagTwo",
      );
      const { tag: ownerShared } = await findOrCreateTagByName(
        tx,
        personas.owner.spaceId,
        "SharedTag",
      );
      const { tag: otherShared } = await findOrCreateTagByName(
        tx,
        personas.other.spaceId,
        "SharedTag",
      );
      expect(ownerShared.id).not.toBe(otherShared.id);
      expect(ownerShared.spaceId).toBe(personas.owner.spaceId);
      expect(otherShared.spaceId).toBe(personas.other.spaceId);
      expect(
        (await findOrCreateTagByName(tx, personas.owner.spaceId, "  sharedtag  ")).tag.id,
      ).toBe(ownerShared.id);
      expect(
        (await findOrCreateTagByName(tx, personas.other.spaceId, "  SHAREDTAG  ")).tag.id,
      ).toBe(otherShared.id);
      const [ownerTxn] = await seedTransactions(tx, personas.owner.spaceId, 1);
      const [otherTxn] = await seedTransactions(tx, personas.other.spaceId, 1);
      const [hiddenTxn] = await seedTransactions(tx, personas.owner.spaceId, 1, {
        removedAt: "2026-04-13T00:00:00Z",
      });
      if (!ownerTxn || !otherTxn || !hiddenTxn) throw new Error("expected transactions");

      await setTransactionTags(tx, personas.owner.spaceId, ownerTxn, [ownerTag.id]);
      await setTransactionTags(tx, personas.other.spaceId, otherTxn, [otherTag.id]);

      const ownerTags = await listTags(tx, personas.owner.spaceId);
      const otherTags = await listTags(tx, personas.other.spaceId);
      expect(ownerTags.some((row) => row.id === ownerTag.id)).toBe(true);
      expect(ownerTags.some((row) => row.id === otherTag.id)).toBe(false);
      expect(otherTags.some((row) => row.id === otherTag.id)).toBe(true);
      expect(otherTags.some((row) => row.id === ownerTag.id)).toBe(false);

      expect(await listTagsForTransaction(tx, personas.other.spaceId, ownerTxn)).toEqual([]);

      expect(await setTransactionTags(tx, personas.other.spaceId, ownerTxn, [])).toBeNull();
      expect(
        (await listTagsForTransaction(tx, personas.owner.spaceId, ownerTxn)).map((r) => r.id),
      ).toEqual([ownerTag.id]);

      await expect(
        setTransactionTags(tx, personas.owner.spaceId, ownerTxn, [otherTag.id]),
      ).rejects.toMatchObject({ name: "TagsQueryError", code: "invalid_tag_id" });
      await expect(
        addTransactionTags(tx, personas.owner.spaceId, [ownerTxn], [otherTag.id]),
      ).rejects.toMatchObject({ name: "TagsQueryError", code: "invalid_tag_id" });

      const mixedAdd = await addTransactionTags(
        tx,
        personas.other.spaceId,
        [otherTxn, ownerTxn],
        [otherTagTwo.id],
      );
      expect(mixedAdd).toEqual({
        ok: false,
        updatedTransactionIds: [],
        missingTransactionIds: [ownerTxn],
        addedPairs: [],
        addedCount: 0,
        events: [],
      });
      expect(
        (await listTagsForTransaction(tx, personas.other.spaceId, otherTxn)).map((r) => r.id),
      ).toEqual([otherTag.id]);

      const mixedRemove = await removeTransactionTags(
        tx,
        personas.other.spaceId,
        [otherTxn, ownerTxn],
        [otherTag.id],
      );
      expect(mixedRemove).toEqual({
        ok: false,
        updatedTransactionIds: [],
        missingTransactionIds: [ownerTxn],
        removedPairs: [],
        removedCount: 0,
        events: [],
      });
      expect(
        (await listTagsForTransaction(tx, personas.other.spaceId, otherTxn)).map((r) => r.id),
      ).toEqual([otherTag.id]);

      expect(
        await setTransactionTags(tx, personas.owner.spaceId, hiddenTxn, [ownerTag.id]),
      ).toBeNull();

      await tx
        .update(transactions)
        .set({ removedAt: "2026-04-14T00:00:00Z" })
        .where(eq(transactions.id, ownerTxn));
      expect(await listTagsForTransaction(tx, personas.owner.spaceId, ownerTxn)).toEqual([]);
    });
  });

  test("filters by escaped case-insensitive search, paginates deterministically with afterId and limit, and isolates Spaces under BYPASSRLS", async () => {
    await helper.withRolledBackRole({ role: "sumdoor_service" }, async (tx) => {
      const prefix = `r22-${crypto.randomUUID().slice(0, 6)}`;
      const ownerNames = [
        `${prefix}-100% wool`,
        `${prefix}-1000 cotton`,
        `${prefix}-a_b line`,
        `${prefix}-axb line`,
        `${prefix}-path\\slash`,
        `${prefix}-pathslash`,
        `${prefix}-Zulu`,
      ];
      const ownerCreated = [];
      for (const name of ownerNames) {
        ownerCreated.push((await findOrCreateTagByName(tx, personas.owner.spaceId, name)).tag);
      }
      const { tag: otherMatch } = await findOrCreateTagByName(
        tx,
        personas.other.spaceId,
        `${prefix}-100% wool`,
      );
      const { tag: otherTrailing } = await findOrCreateTagByName(
        tx,
        personas.other.spaceId,
        `${prefix}-Zulu`,
      );

      const percentHits = await listTags(tx, personas.owner.spaceId, {
        search: `  ${prefix.toUpperCase()}-100%  `,
      });
      expect(percentHits.map((row) => row.name)).toEqual([`${prefix}-100% wool`]);
      expect(percentHits.every((row) => row.spaceId === personas.owner.spaceId)).toBe(true);

      const underscoreHits = await listTags(tx, personas.owner.spaceId, {
        search: `${prefix}-a_b`,
      });
      expect(underscoreHits.map((row) => row.name)).toEqual([`${prefix}-a_b line`]);

      const backslashHits = await listTags(tx, personas.owner.spaceId, {
        search: `${prefix}-path\\slash`,
      });
      expect(backslashHits.map((row) => row.name)).toEqual([`${prefix}-path\\slash`]);

      const expectedPrefixOrder = await listTags(tx, personas.owner.spaceId, {
        search: prefix,
      });
      expect(expectedPrefixOrder).toHaveLength(ownerNames.length);
      expect(expectedPrefixOrder.some((row) => row.id === otherMatch.id)).toBe(false);
      expect(expectedPrefixOrder.some((row) => row.id === otherTrailing.id)).toBe(false);

      const walkedIds: string[] = [];
      let afterId: string | undefined;
      while (true) {
        const page = await listTags(tx, personas.owner.spaceId, {
          search: prefix,
          limit: 2,
          ...(afterId === undefined ? {} : { afterId }),
        });
        if (page.length === 0) break;
        expect(page.length).toBeLessThanOrEqual(2);
        walkedIds.push(...page.map((row) => row.id));
        afterId = page.at(-1)?.id;
      }
      expect(walkedIds).toEqual(expectedPrefixOrder.map((row) => row.id));

      await expect(
        listTags(tx, personas.owner.spaceId, { afterId: otherMatch.id }),
      ).rejects.toMatchObject({ name: "TagsQueryError", code: "invalid_after_id" });
      await expect(
        listTags(tx, personas.owner.spaceId, { afterId: crypto.randomUUID() }),
      ).rejects.toMatchObject({ name: "TagsQueryError", code: "invalid_after_id" });
      await expect(listTags(tx, personas.owner.spaceId, { limit: 0 })).rejects.toMatchObject({
        name: "TagsQueryError",
        code: "invalid_limit",
      });
      await expect(listTags(tx, personas.owner.spaceId, { limit: 501 })).rejects.toMatchObject({
        name: "TagsQueryError",
        code: "invalid_limit",
      });
      await expect(listTags(tx, personas.owner.spaceId, { search: "   " })).rejects.toMatchObject({
        name: "TagsQueryError",
        code: "invalid_input",
      });
    });
  });

  test("resolves via @sumdoor/db/queries/tags from apps/api with no root export, client import, or relations()", () => {
    const resolved = Bun.resolveSync("@sumdoor/db/queries/tags", API_SRC_DIR);
    expect(resolved).toBe(TAGS_QUERY_FILE);
    expect("listTags" in dbRoot).toBe(false);

    const source = readFileSync(TAGS_QUERY_FILE, "utf8");
    expect(source).not.toContain("../client");
    expect(source).not.toContain("process.env");
    expect(source).not.toContain("relations(");
    expect(source).not.toContain("with:");
    expect(source).toContain("on conflict (space_id, lower(btrim(name))) do nothing");
    const assertTagsBody = source.slice(
      source.indexOf("async function assertTagsInSpace"),
      source.indexOf("async function lockVisibleTransactions"),
    );
    expect(assertTagsBody).toContain(".orderBy(asc(tags.id))");
  });

  test("[control:B09-S3-FIND-TAGS-BY-NAMES] findTagsByNames resolves existing Tags case-insensitively without creating missing Tags or crossing Spaces", async () => {
    await helper.withRolledBackRole({ role: "sumdoor_service" }, async (tx) => {
      const ownerTag = await findOrCreateTagByName(tx, personas.owner.spaceId, "Work Travel");
      await findOrCreateTagByName(tx, personas.other.spaceId, "Other Secret Tag");

      const found = await findTagsByNames(tx, personas.owner.spaceId, [
        "  work travel  ",
        "Does Not Exist",
        "Other Secret Tag",
      ]);
      expect(found.map((tag) => tag.id)).toEqual([ownerTag.tag.id]);

      const listed = await listTags(tx, personas.owner.spaceId, { search: "Does Not Exist" });
      expect(listed).toEqual([]);
      expect(await findTagsByNames(tx, personas.owner.spaceId, [])).toEqual([]);
    });
  });

  test("orders Tag inserts by database key and keeps the first spelling of each Tag", async () => {
    await helper.withRolledBackRole({ role: "sumdoor_service" }, async (tx) => {
      const names = ["  Zebra ", "alpha", "ALPHA", "Beta", "  beta  "];
      expect(await uniqueTagNamesToAdd(tx, names)).toEqual(["alpha", "Beta", "Zebra"]);
      expect(await uniqueTagNamesToAdd(tx, ["Tag-10", "Tag-02", "tag-01", "TAG-02"])).toEqual([
        "tag-01",
        "Tag-02",
        "Tag-10",
      ]);
      expect(await uniqueTagNamesToAdd(tx, names, ["  zEBRA"])).toBeNull();
    });
  });

  test("findTagsByNames uses the Tag index spelling rules for İstanbul", async () => {
    await helper.withRolledBackRole({ role: "sumdoor_service" }, async (tx) => {
      const { spaceId } = personas.owner;
      const { tag } = await findOrCreateTagByName(tx, spaceId, "İstanbul");
      expect(await findTagsByNames(tx, spaceId, ["İstanbul"])).toEqual([tag]);
      expect(await findTagsByNames(tx, spaceId, ["  İstanbul  "])).toEqual([tag]);

      const names = ["İstanbul", "istanbul", "i\u0307stanbul", "  İstanbul  "];
      const expected = new Set<string>();
      for (const name of names) {
        const match = await findOrCreateTagByName(tx, spaceId, name);
        expected.add(match.tag.id);
        expect(await uniqueTagNamesToAdd(tx, ["İstanbul"], [name])).toEqual(
          match.tag.id === tag.id ? null : ["İstanbul"],
        );
      }
      const found = await findTagsByNames(tx, spaceId, names);
      expect(found.map(({ id }) => id).sort()).toEqual([...expected].sort());
      expect(await findTagsByNames(tx, spaceId, [...names].reverse())).toEqual(found);
    });
  });

  test("validates lookup names and returns each Tag once across a large set of names", async () => {
    await helper.withRolledBackRole({ role: "sumdoor_service" }, async (tx) => {
      const { spaceId } = personas.owner;
      for (const name of ["  ", "bad\u0000tag", "bad\uD800tag"]) {
        await expect(findTagsByNames(tx, spaceId, [name])).rejects.toMatchObject({
          name: "TagsQueryError",
          code: "invalid_input",
        });
      }
      const { tag } = await findOrCreateTagByName(tx, spaceId, "Travel");
      const missing = Array.from({ length: 65_534 }, (_, i) => `absent-${i}`);
      expect(await findTagsByNames(tx, spaceId, ["Travel", ...missing, "travel"])).toEqual([tag]);
    });
  });

  test("batches addTransactionTags and removeTransactionTags across 200 Transactions and 115 Tags without MAX_PARAMETERS_EXCEEDED", async () => {
    await helper.withRolledBackRole(
      { role: "authenticated", userId: personas.owner.userId },
      async (tx) => {
        const txnIds = await seedTransactions(tx, personas.owner.spaceId, 200);
        const [firstTxn, ...restTxns] = txnIds;
        if (firstTxn === undefined) throw new Error("expected 200 seeded transactions");
        const bulkTxnIds: readonly [string, ...string[]] = [firstTxn, ...restTxns];

        const suffix = crypto.randomUUID().slice(0, 8);
        const tagIds: string[] = [];
        for (let i = 0; i < 115; i += 1) {
          const { tag } = await findOrCreateTagByName(
            tx,
            personas.owner.spaceId,
            `BatchTag-${suffix}-${String(i).padStart(3, "0")}`,
          );
          tagIds.push(tag.id);
        }

        const added = await addTransactionTags(tx, personas.owner.spaceId, bulkTxnIds, tagIds);
        expect(added.ok).toBe(true);
        if (!added.ok) throw new Error("expected bulk add to succeed");
        expect(added.updatedTransactionIds).toHaveLength(200);
        expect(added.addedCount).toBe(200 * 115);
        expect(added.events).toHaveLength(200);

        const firstAttached = await listTagsForTransaction(tx, personas.owner.spaceId, firstTxn);
        expect(firstAttached).toHaveLength(115);

        const removed = await removeTransactionTags(tx, personas.owner.spaceId, bulkTxnIds, tagIds);
        expect(removed.ok).toBe(true);
        if (!removed.ok) throw new Error("expected bulk remove to succeed");
        expect(removed.updatedTransactionIds).toHaveLength(200);
        expect(removed.removedCount).toBe(200 * 115);
        expect(removed.events).toHaveLength(200);

        const afterRemove = await listTagsForTransaction(tx, personas.owner.spaceId, firstTxn);
        expect(afterRemove).toEqual([]);
      },
    );
  }, 30_000);
});
