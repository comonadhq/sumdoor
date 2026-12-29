import { afterAll, beforeAll, expect, test } from "bun:test";

import { openRoleTestDb, type RoleTestDb, type SeededPersonas } from "@sumdoor/db/test/roles";
import { sql } from "drizzle-orm";

import { recordTriggers } from "../../../__tests__/harness";
import { CREATE_FROM_INBOX, createTransactionFromInbox } from "../write-contracts";

let helper: RoleTestDb, people: SeededPersonas;
const input = {
  id: "b1900000-0000-4000-8000-000000000001",
  accountId: "00000000-0000-4000-8002-000000000001",
  description: "Coffee",
  amountMinor: -1385,
  currency: "GBP",
  bookedDate: "2025-11-04",
};
beforeAll(async () => {
  helper = await openRoleTestDb();
  people = await helper.seededPersonas();
});
afterAll(async () => {
  await helper.close();
});
const role = { role: "sumdoor_service" } as const;

test("[control:INBOX-CANONICAL] the Ledger read after creation includes the canonical link and one balance request", async () => {
  const { hooks, triggered } = recordTriggers();
  await helper.withRolledBackRole(role, async (db) => {
    const answer = await createTransactionFromInbox(db, people.owner.spaceId, input, hooks);
    if (!answer.ok) throw new Error("creation refused");
    expect(answer.result.attachments).toMatchObject([{ inboxItemId: input.id }]);
    expect(answer.events.map((row) => row.event)).toEqual([
      "transaction.posted",
      "transaction.updated",
    ]);
    expect(answer.events[0]?.payload.transactionId).toBe(answer.result.id);
    expect(triggered).toMatchObject([{ id: "ledger.snapshot_balances" }]);
  });
});

test("[control:INBOX-MANUAL] a signed amount and a manual Account in this Space and currency are required", async () => {
  const { hooks, triggered } = recordTriggers();
  expect(CREATE_FROM_INBOX.safeParse({ ...input, amountMinor: undefined }).success).toBeFalse();
  await helper.withRolledBackRole(role, async (db) => {
    for (const change of [
      { accountId: crypto.randomUUID() },
      { accountId: "00000000-0000-4000-8002-000000000101" },
      { accountId: "00000000-0000-4000-8b11-000000000001", currency: "EUR" },
      { currency: "EUR" },
    ])
      expect(
        (await createTransactionFromInbox(db, people.owner.spaceId, { ...input, ...change }, hooks))
          .ok,
      ).toBeFalse();
    expect(triggered).toHaveLength(0);
  });
});

test("[control:INBOX-FOREIGN] a foreign original fails after insert and rolls the entire write back", async () => {
  const { hooks } = recordTriggers();
  await helper.withRolledBackRole(role, async (db) => {
    const id = crypto.randomUUID();
    await db.execute(
      sql`insert into public.inbox_items(id,space_id,file_paths,source,type,status) values(${id},${people.other.spaceId},array['foreign.pdf'],'upload','receipt','pending')`,
    );
    const totals = () =>
      db.execute(
        sql`select count(*) from public.transactions where space_id=${people.owner.spaceId}`,
      );
    const before = await totals();
    await expect(
      db.transaction((tx) =>
        createTransactionFromInbox(tx, people.owner.spaceId, { ...input, id }, hooks),
      ),
    ).rejects.toThrow("Cannot link");
    expect(await totals()).toEqual(before);
  });
});
