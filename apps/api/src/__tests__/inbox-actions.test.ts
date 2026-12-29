import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";

import { accounts, inboxItems } from "@sumdoor/db/schema";
import { requireDefinition } from "@sumdoor/notifications/registry";
import { sql } from "drizzle-orm";
import { z } from "zod";

import { CONFIRM_TOKEN_TTL_MS } from "../api/confirm";
import { createJobDispatcher } from "../services/jobs/dispatch";
import { jobDispatcherOf } from "../services/jobs/dispatcher-of";
import { TRANSACTION_DETAIL } from "../services/ledger/transactions";
import * as ledger from "../services/ledger/transactions";
import { appRouter } from "../trpc/routers/_app";
import { dataOf, DOORS, type FourDoors, openFourDoors, type Person, refusalOf } from "./four-doors";
import { contextFor, loginAs, openDatabase, userPrincipal } from "./harness";

const database = openDatabase();
const admin = openDatabase(loginAs("postgres", "postgres"));
const accountId = crypto.randomUUID();
const foreignId = crypto.randomUUID();
const name = "Pocket cash";
let doors: FourDoors, owner: Person, other: Person;
const sent: string[] = [];
const dispatcher = createJobDispatcher({
  database,
  env: { NODE_ENV: "production", TRIGGER_SECRET_KEY: "test" },
  triggerSender: async (taskId) => {
    sent.push(taskId);
    return { mode: "trigger", taskId, runId: "test-receipt" };
  },
});
const trigger = spyOn(jobDispatcherOf(database), "triggerAfterCommit").mockImplementation(
  dispatcher.triggerAfterCommit,
);
const home = { homeCountry: "IE", baseCurrency: "EUR" };
beforeAll(async () => {
  doors = await openFourDoors(database);
  owner = await doors.mintPerson("inbox-actions", home);
  other = await doors.mintPerson("other-inbox-actions", home);
  for (const [id, spaceId] of [
    [accountId, owner.spaceId],
    [foreignId, other.spaceId],
  ] as const)
    await admin.insert(accounts).values({
      id,
      spaceId,
      name,
      kind: "cash",
      classification: "asset",
      currency: "EUR",
      manual: true,
      historyCompleteFrom: "2026-10-01",
    });
});
afterAll(async () => {
  trigger.mockRestore();
  await owner?.user.drop();
  await other?.user.drop();
  await doors?.close();
  await Promise.all([admin.$client.end(), database.$client.end()]);
});
const address = z.object({ address: z.email().endsWith("@inbox.sumdoor.com") });
test("[control:INBOX-ROTATE] only an AAL2 owner can confirm rotation on each Door, leaving timestamp-only evidence", async () => {
  const bearer = owner.jwt;
  const procedure = "inbox.rotateAddress";
  const key = await doors.mintKey(owner, ["inbox.write"]);
  const read = async (door: (typeof DOORS)[number], token = bearer) =>
    address.parse(dataOf(await doors.call(door, { bearer: token, procedure: "inbox.address" })))
      .address;
  let current = await read("rest");
  const foreign = await read("rest", other.jwt);
  for (const principal of [
    userPrincipal(owner.user.id, owner.spaceId, "aal1"),
    userPrincipal(other.user.id, owner.spaceId, "aal2"),
  ]) {
    const caller = appRouter.createCaller(contextFor(database, principal));
    await expect(caller.inbox.rotateAddress()).rejects.toMatchObject({ code: "FORBIDDEN" });
  }
  for (const door of DOORS) {
    expect(refusalOf(await doors.call(door, { bearer: key, procedure })).code).toBe(
      "CAPABILITY_REQUIRED",
    );
    const request = { bearer, procedure, emptyBody: true, requestId: crypto.randomUUID() };
    const challenge = await doors.call(door, request);
    expect(refusalOf(challenge).code).toBe("CONFIRM_REQUIRED");
    if (challenge.ok || !challenge.confirmToken) throw new Error("Missing rotation challenge");
    if (door === "rest") {
      const bodyOnly = await doors.call(door, {
        ...request,
        emptyBody: false,
        input: { confirmToken: challenge.confirmToken },
      });
      expect(bodyOnly).toMatchObject({ status: 412, refusal: { code: "CONFIRM_REQUIRED" } });
    }
    const confirmed = { ...request, confirmToken: challenge.confirmToken };
    expect(refusalOf(await doors.call(door, { ...confirmed, bearer: other.jwt })).code).toBe(
      "CONFIRM_REQUIRED",
    );
    const clock = spyOn(Date, "now").mockReturnValue(Date.now() + CONFIRM_TOKEN_TTL_MS + 1);
    try {
      expect(refusalOf(await doors.call(door, confirmed)).code).toBe("CONFIRM_REQUIRED");
    } finally {
      clock.mockRestore();
    }
    expect(refusalOf(await doors.call(door, { ...request, confirmToken: "invalid" })).code).toBe(
      "CONFIRM_REQUIRED",
    );
    expect(await read(door)).toBe(current);
    const rotated = address.parse(dataOf(await doors.confirmed(door, request))).address;
    expect(rotated).not.toBe(current);
    expect(await read(door)).toBe(rotated);
    expect(await read(door, other.jwt)).toBe(foreign);
    current = rotated;
  }
  const rows = await admin.execute(
    sql`select band,priority,payload,undo from public.activities where space_id=${owner.spaceId} and type='inbox_address_rotated'`,
  );
  expect(rows).toHaveLength(8);
  for (const row of rows) {
    expect(row.undo).toBeNull();
    expect(row.payload).toEqual({ rotatedAt: expect.any(String) });
    expect(row.priority).toBe(row.band === "audit" ? 4 : 2);
  }
  const audit = await admin.execute(
    sql`select before,after from private.platform_audit where space_id=${owner.spaceId} and door=${procedure}`,
  );
  expect(audit).toHaveLength(4);
  for (const row of audit)
    expect(row).toEqual({
      before: null,
      after: { actorUserId: owner.user.id, rotatedAt: expect.any(String) },
    });
  expect(requireDefinition("inbox_address_rotated")).toMatchObject({
    email: "locked_on",
    push: "off",
    class: "security",
    priority: 2,
  });
  const mail = await admin.execute(
    sql`select d.channel from public.notification_deliveries d join public.activities a on a.id=d.activity_id where a.space_id=${owner.spaceId} and a.type='inbox_address_rotated'`,
  );
  expect(mail.map((row) => row.channel)).toEqual(Array(4).fill("email"));
}, 30000);

test("[control:INBOX-SENDER] explicit sender changes are idempotent, private and readable on all Doors", async () => {
  const bearer = owner.jwt,
    senderPattern = "desk@example.test";
  for (const door of DOORS) {
    for (const blocked of [true, false]) {
      const request = {
        bearer,
        procedure: "inbox.setSenderBlock",
        input: { senderPattern, blocked, reason: "Private reason" },
      };
      for (let i = 0; i < 2; i++)
        expect(dataOf(await doors.call(door, request))).toEqual({ senderPattern, blocked });
      const list = async (token: string) =>
        dataOf(await doors.call(door, { bearer: token, procedure: "inbox.list", input: {} }));
      expect(await list(bearer)).toMatchObject({
        blocklist: blocked ? [{ senderPattern, reason: "Private reason" }] : [],
      });
      expect(await list(other.jwt)).toMatchObject({ blocklist: [] });
    }
  }
  const audit = await admin.execute(
    sql`select payload from public.activities where space_id=${owner.spaceId} and type='inbox_sender_block_changed'`,
  );
  expect(audit).toHaveLength(8);
  for (const row of audit)
    expect(row.payload).toEqual({ blockId: expect.any(String), blocked: expect.any(Boolean) });
}, 30000);

async function document() {
  const id = crypto.randomUUID();
  await admin.insert(inboxItems).values({
    id,
    spaceId: owner.spaceId,
    source: "upload",
    type: "receipt",
    status: "pending",
    filePaths: [owner.spaceId + "/inbox/" + id + ".pdf"],
  });
  return {
    id,
    accountId,
    description: "Pencil",
    amountMinor: -125,
    currency: "EUR",
    bookedDate: "2026-10-31",
  };
}
const totals = async () =>
  admin.execute(sql`select
 (select count(*)::int from transactions where space_id=${owner.spaceId}) as inserts,
 (select count(*)::int from attachments where space_id=${owner.spaceId}) as links,
 (select count(*)::int from activities where space_id=${owner.spaceId}) as events`);
test("[control:INBOX-ADMIN] a Platform Admin has no access to another Space's document or rotation", async () => {
  const person = await doors.mintPerson("inbox-governance", home);
  try {
    await admin.execute(sql`insert into private.platform_admin (user_id, capabilities)
      values (${person.user.id}, array['governance'])`);
    const input = await document();
    const before = await totals();
    for (const door of DOORS) {
      const call = { bearer: person.jwt, procedure: "inbox.createTransaction", input };
      expect(refusalOf(await doors.call(door, call)).code).toBe("FORBIDDEN");
    }
    const caller = appRouter.createCaller(
      contextFor(database, userPrincipal(person.user.id, owner.spaceId, "aal2")),
    );
    await expect(caller.inbox.rotateAddress()).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect(await totals()).toEqual(before);
  } finally {
    await person.user.drop();
  }
}, 30000);
test.each(DOORS)("%s requires transactions.write before resolving an Account", async (door) => {
  const bearer = await doors.mintKey(owner, ["inbox.write"]);
  const input = await document();
  for (const accountId of [input.accountId, foreignId, crypto.randomUUID(), name]) {
    const answer = await doors.call(door, {
      procedure: "inbox.createTransaction",
      bearer,
      input: { ...input, accountId },
    });
    expect(refusalOf(answer)).toMatchObject({
      code: "SCOPE_REQUIRED",
      requiredScope: "transactions.write",
    });
  }
});

test("[control:INBOX-SCOPES] both write scopes are required before a single insert, link, audit or dispatch", async () => {
  const procedure = "inbox.createTransaction";
  const inbox = await doors.mintKey(owner, ["inbox.write"]);
  const tx = await doors.mintKey(owner, ["transactions.write"]);
  const both = await doors.mintKey(owner, ["transactions.write", "inbox.write"]);
  const names = await doors.mintKey(owner, ["transactions.write", "inbox.write", "accounts.read"]);
  for (const door of DOORS) {
    const input = await document();
    const before = await totals();
    sent.length = 0;
    for (const [bearer, requiredScope] of [
      [inbox, "transactions.write"],
      [tx, "inbox.write"],
    ] as const) {
      expect(refusalOf(await doors.call(door, { procedure, bearer, input }))).toMatchObject({
        code: "SCOPE_REQUIRED",
        requiredScope,
      });
    }
    expect(refusalOf(await doors.call(door, { procedure, bearer: other.jwt, input })).code).toBe(
      "FORBIDDEN",
    );
    expect(await totals()).toEqual(before);
    expect(sent).toEqual([]);
    const result = TRANSACTION_DETAIL.parse(
      dataOf(
        await doors.call(door, { procedure, bearer: both, input, requestId: crypto.randomUUID() }),
      ),
    );
    expect(result.attachments).toMatchObject([{ inboxItemId: input.id }]);
    expect(sent.filter((task) => task === "ledger.snapshot_balances")).toHaveLength(1);
    expect(refusalOf(await doors.call(door, { procedure, bearer: both, input })).code).toBe(
      "CONFLICT",
    );
    expect(sent.filter((task) => task === "ledger.snapshot_balances")).toHaveLength(1);
    const [after] = await totals();
    expect(after).toMatchObject({
      inserts: Number(before[0]?.inserts) + 1,
      links: Number(before[0]?.links) + 1,
    });
    for (const reader of DOORS) {
      expect(
        dataOf(
          await doors.call(reader, {
            bearer: owner.jwt,
            procedure: "inbox.get",
            input: { id: input.id },
          }),
        ),
      ).toMatchObject({ status: "matched", link: { transactionId: result.id } });
      expect(
        dataOf(
          await doors.call(reader, {
            bearer: owner.jwt,
            procedure: "transactions.get",
            input: { id: result.id },
          }),
        ),
      ).toMatchObject({ attachments: result.attachments });
    }
  }
  const audit = await admin.execute(
    sql`select type from activities where space_id=${owner.spaceId} and type in ('inbox_transaction_created','transactions_posted') and band='audit'`,
  );
  expect(audit).toHaveLength(8);
  const input = { ...(await document()), accountId: name };
  expect(refusalOf(await doors.call("mcp", { procedure, input, bearer: both }))).toMatchObject({
    code: "SCOPE_REQUIRED",
    requiredScope: "accounts.read",
  });
  const created = TRANSACTION_DETAIL.parse(
    dataOf(await doors.call("mcp", { procedure, input, bearer: names })),
  );
  expect(created.accountId).toBe(accountId);
  expect(
    dataOf(
      await doors.call("rest", {
        procedure: "inbox.unmatch",
        input: { id: input.id },
        bearer: inbox,
      }),
    ),
  ).toMatchObject({ transactionId: created.id, suggestionId: null });
  expect(
    dataOf(
      await doors.call("rest", {
        procedure: "inbox.get",
        input: { id: input.id },
        bearer: owner.jwt,
      }),
    ),
  ).toMatchObject({ link: null, status: "pending" });
}, 30000);

test("[control:INBOX-DIRECT-UNDO] Undo needs Inbox write access and restores the existing Transaction without a second insert", async () => {
  const bearer = owner.jwt;
  const input = await document();
  const created = TRANSACTION_DETAIL.parse(
    dataOf(await doors.call("rest", { bearer, procedure: "inbox.createTransaction", input })),
  );
  const original = await totals();
  const { id } = input;
  dataOf(await doors.call("rest", { bearer, procedure: "inbox.unmatch", input: { id } }));
  const [row] = await admin.execute(sql`select id from activities
    where space_id=${owner.spaceId} and type='receipt_unmatched' and band='audit'
    and payload->>'inboxItemId'=${id}`);
  const request = { procedure: "activities.undo", input: { id: z.guid().parse(row?.id) } };
  const limited = await doors.mintKey(owner, ["notifications.write"]);
  expect(refusalOf(await doors.call("rest", { ...request, bearer: limited }))).toMatchObject({
    code: "SCOPE_REQUIRED",
    requiredScope: "inbox.write",
  });
  const writer = await doors.mintKey(owner, ["notifications.write", "inbox.write"]);
  sent.length = 0;
  dataOf(await doors.confirmed("rest", { ...request, bearer: writer }));
  expect(
    dataOf(await doors.call("rest", { bearer, procedure: "inbox.get", input: { id } })),
  ).toMatchObject({
    status: "matched",
    link: { transactionId: created.id },
  });
  expect((await totals())[0]).toMatchObject({
    inserts: original[0]?.inserts,
    links: original[0]?.links,
  });
  expect(sent).not.toContain("ledger.snapshot_balances");
});

test("[control:INBOX-ROLLBACK] a failed final read rolls back insert and attachment and discards all callbacks", async () => {
  const input = await document();
  const before = await totals();
  sent.length = 0;
  const get = spyOn(ledger, "getTransaction").mockResolvedValueOnce(null);
  try {
    const answer = await doors.call("trpc", {
      procedure: "inbox.createTransaction",
      bearer: owner.jwt,
      input,
    });
    expect(answer.ok).toBeFalse();
    expect(get).toHaveBeenCalledTimes(1);
    expect(await totals()).toEqual(before);
    expect(sent).toEqual([]);
  } finally {
    get.mockRestore();
  }
});
