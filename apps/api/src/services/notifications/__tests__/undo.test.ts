import { afterAll, beforeAll, beforeEach, expect, spyOn, test } from "bun:test";

import * as splitQueries from "@sumdoor/db/queries/splits";
import * as transactionQueries from "@sumdoor/db/queries/transactions";
import {
  accounts,
  activities,
  activityUndoReceipts,
  attachments,
  transactions,
  wallets,
} from "@sumdoor/db/schema";
import { and, count, eq, sql } from "drizzle-orm";
import { z } from "zod";

import {
  dataOf,
  DOORS,
  type FourDoors,
  openFourDoors,
  type Person,
  refusalOf,
} from "../../../__tests__/four-doors";
import {
  keepPatReadLastUsed,
  loginAs,
  openDatabase,
  SEED_PAT_READ,
  userPrincipal,
} from "../../../__tests__/harness";
import { asService, rlsContextStatement } from "../../../api/roles";
import * as categoryService from "../../enrichment/categories";
import { BALANCES_READ } from "../../ledger/balances";
import { TRANSACTION_DETAIL } from "../../ledger/transactions";
import { assertEmittable, registerActivityEvents } from "../events";
import { defaultActivityRegistry } from "../registry";
import { runUndoProcess } from "./undo-process";

const database = openDatabase();
let doors: FourDoors;
let person: Person;
let other: Person;
let bearer: string;
let restorePat: () => Promise<unknown>;
const accountId = crypto.randomUUID();
const posted = "2026-10-05";
beforeAll(async () => {
  doors = await openFourDoors(database);
  restorePat = await keepPatReadLastUsed(database);
  const home = { homeCountry: "DE", baseCurrency: "EUR" };
  person = await doors.mintPerson("undo", home);
  other = await doors.mintPerson("undo-other", home);
  await asService(database, "read write", (db) =>
    db.insert(accounts).values({
      id: accountId,
      spaceId: person.spaceId,
      name: "Current",
      kind: "checking",
      classification: "asset",
      currency: "EUR",
      manual: true,
      historyCompleteFrom: "2026-10-01",
    }),
  );
});
beforeEach(async () => {
  bearer = await doors.mintKey(person, [
    "transactions.read",
    "transactions.write",
    "notifications.write",
    "accounts.read",
    "accounts.write",
    "categories.read",
    "categories.write",
  ]);
});
afterAll(async () => {
  await person.user.drop();
  await other.user.drop();
  await restorePat();
  await doors.close();
  await database.$client.end();
});

async function insert(splitsStale = false) {
  const id = crypto.randomUUID();
  await asService(database, "read write", (db) =>
    db.insert(transactions).values({
      id,
      accountId,
      spaceId: person.spaceId,
      amountMinor: -100,
      bookedDate: posted,
      currency: "EUR",
      manual: true,
      status: "posted",
      splitsStale,
      rawDescription: "Market",
    }),
  );
  return id;
}

const audit = (correlationId: string) =>
  asService(database, "read only", (db) =>
    db
      .select()
      .from(activities)
      .where(
        and(eq(activities.spaceId, person.spaceId), eq(activities.correlationId, correlationId)),
      ),
  );
const receipts = (id: string) =>
  asService(database, "read only", (db) =>
    db.select().from(activityUndoReceipts).where(eq(activityUndoReceipts.activityId, id)),
  );
async function write(procedure: string, input: Record<string, unknown>, type: string) {
  const requestId = crypto.randomUUID();
  const data = dataOf(await doors.confirmed("rest", { procedure, input, bearer, requestId }));
  const source = (await audit(requestId)).find((row) => row.type === type);
  if (!source) throw new Error(`missing ${type}`);
  return { source, data };
}

type Source = Awaited<ReturnType<typeof write>>["source"];

async function change(procedure: string, input: Record<string, unknown>) {
  return (await write(procedure, input, "transaction_updated")).source.id;
}
const edit = (id: string, notes: string) => change("transactions.update", { id, notes });
const undo = (id: string) => ({
  procedure: "activities.undo",
  input: { id },
  bearer,
  requestId: crypto.randomUUID(),
});
async function token(id: string) {
  const call = undo(id);
  const ask = await doors.call("rest", call);
  if (ask.ok || !ask.confirmToken) throw new Error("confirmation required");
  expect(ask.status).toBe(412);
  expect(ask.refusal.code).toBe("CONFIRM_REQUIRED");
  return { ...call, confirmToken: ask.confirmToken };
}

async function readBack(id: string) {
  const rows = await Promise.all(
    DOORS.map(async (door) =>
      dataOf(await doors.call(door, { bearer, procedure: "transactions.get", input: { id } })),
    ),
  );
  const row = TRANSACTION_DETAIL.parse(rows[0]);
  for (const value of rows) expect(value).toEqual(row);
  return row;
}

test.each(DOORS)(
  "[control:B09-S6-UNDO] %s requires confirmation and restores notes, Tags and locks exactly once",
  async (door) => {
    const id = await insert();
    const before = await readBack(id);
    const source = await change("transactions.update", { id, notes: "new", tags: ["Lunch"] });
    const call = undo(source);
    const ask = await doors.call(door, call);
    expect(refusalOf(ask)).toMatchObject({
      code: "CONFIRM_REQUIRED",
      reason: expect.stringContaining(id),
    });
    expect(await audit(call.requestId)).toEqual([]);
    expect(await receipts(source)).toEqual([]);
    expect((await readBack(id)).notes).toBe("new");
    expect(dataOf(await doors.confirmed(door, call))).toEqual({
      id: source,
      type: "transaction_updated",
    });
    expect(await readBack(id)).toEqual(before);
    const rows = await audit(call.requestId);
    expect(rows).toHaveLength(2);
    for (const row of rows)
      expect(row).toMatchObject({
        band: "audit",
        priority: 4,
        actorKind: "agent",
        actorId: person.user.id,
        door,
        undo: null,
      });
    const undone = rows.find((row) => row.type === "activity_undone");
    expect(undone?.payload).toMatchObject({ activityId: source, type: "transaction_updated" });
    expect(undone?.payload).not.toHaveProperty("undo");
    expect(rows.some((row) => row.type === "transaction_updated")).toBe(true);
    for (const row of rows)
      expect(refusalOf(await doors.call("rest", undo(row.id)))).toEqual({
        code: "CONFLICT",
        reason: "not_undoable",
      });
    expect(await receipts(source)).toHaveLength(1);
  },
);

test("bulk Tag add, remove and set preserve earlier sets", async () => {
  const id = await insert();
  await change("transactions.update", { id, tags: ["First", "Second"] });
  const before = await readBack(id);
  for (const patch of [
    { addTags: ["Third"] },
    { removeTags: ["Second"] },
    { addTags: ["Third"], removeTags: ["First"] },
  ]) {
    const source = await change("transactions.updateBulk", { ids: [id], ...patch });
    dataOf(await doors.confirmed("rest", undo(source)));
    expect(await readBack(id)).toEqual(before);
  }
});
test("Split save, replacement and parent override restore Split ids, Flow types and stale flag", async () => {
  const id = await insert(true);
  const before = await readBack(id);
  const splits = [
    { amountMinor: -20, categoryId: null },
    { amountMinor: -80, categoryId: null },
  ];
  const first = await change("transactions.split", { id, splits });
  const saved = await readBack(id);
  expect(saved.splitsStale).toBe(false);
  const override = await change("transactions.update", { id, flowTypeOverride: "fees_interest" });
  expect((await readBack(id)).splits.map((row) => row.flowType)).toEqual([
    "fees_interest",
    "fees_interest",
  ]);
  dataOf(await doors.confirmed("rest", undo(override)));
  expect(await readBack(id)).toEqual(saved);
  const clear = await change("transactions.split", { id, splits: [] });
  dataOf(await doors.confirmed("rest", undo(clear)));
  expect(await readBack(id)).toEqual(saved);
  dataOf(await doors.confirmed("rest", undo(first)));
  expect(await readBack(id)).toEqual(before);
});

test("exclude and removal refresh balances only on commit and restore visibility", async () => {
  const id = await insert();
  dataOf(
    await doors.call("rest", {
      bearer,
      procedure: "accounts.setValuation",
      input: {
        id: accountId,
        date: "2026-10-01",
        value: { amountMinor: 100000, currency: "EUR" },
        kind: "opening_anchor",
      },
    }),
  );
  const balance = async () => {
    const read = BALANCES_READ.parse(
      dataOf(
        await doors.call("rest", {
          bearer,
          procedure: "accounts.balances",
          input: { date: posted },
        }),
      ),
    );
    if (read.state !== "ready" && read.state !== "partial") throw new Error("no balances");
    const value = read.data.accounts.find((row) => row.accountId === accountId)?.balance;
    if (value?.state !== "ready") throw new Error("missing balance");
    return value.data.amountMinor;
  };
  const before = await readBack(id);
  const original = await balance();
  for (const procedure of ["transactions.exclude", "transactions.delete"]) {
    const source = await change(
      procedure,
      procedure === "transactions.exclude" ? { ids: [id], excluded: true } : { ids: [id] },
    );
    expect(await balance()).toBe(original + 100);
    const call = await token(source);
    expect(await balance()).toBe(original + 100);
    dataOf(await doors.call("rest", call));
    expect(await readBack(id)).toEqual(before);
    expect(await balance()).toBe(original);
  }
});

test("missing and foreign ids, both scopes and stale edits fail before confirmation", async () => {
  const id = await insert();
  const source = await edit(id, "one");
  const call = undo(source);
  const forbidden = async (id: string) =>
    doors.call("rest", { ...undo(id), bearer: other.jwt, requestId: call.requestId });
  const foreign = await forbidden(source);
  expect(foreign).toMatchObject({ status: 403, refusal: { code: "FORBIDDEN" } });
  expect(await forbidden(crypto.randomUUID())).toEqual(foreign);
  for (const [key, requiredScope] of [
    [SEED_PAT_READ, "notifications.write"],
    [await doors.mintKey(person, ["notifications.write"]), "transactions.write"],
  ] as const) {
    expect(await doors.call("rest", { ...call, bearer: key })).toMatchObject({
      status: 403,
      refusal: { code: "SCOPE_REQUIRED", requiredScope },
    });
  }
  const newer = await edit(id, "two");
  const stale = { status: 409, refusal: { code: "CONFLICT", reason: "undo_stale" } };
  expect(await doors.call("rest", call)).toMatchObject(stale);
  await change("transactions.exclude", { ids: [id], excluded: true });
  expect(await doors.call("rest", undo(newer))).toMatchObject(stale);
  expect(await receipts(source)).toEqual([]);
  expect(await receipts(newer)).toEqual([]);
  expect(await audit(call.requestId)).toEqual([]);
  expect((await readBack(id)).notes).toBe("two");
});

async function clearCategory(target: "Transaction" | "Split") {
  const id = await insert();
  const { id: categoryId } = z.object({ id: z.guid() }).parse(
    dataOf(
      await doors.call("rest", {
        procedure: "categories.create",
        bearer: person.jwt,
        input: { name: crypto.randomUUID() },
      }),
    ),
  );
  const remove = async () => {
    const result = await doors.confirmed("rest", {
      procedure: "categories.delete",
      bearer: person.jwt,
      input: { id: categoryId },
    });
    expect(dataOf(result)).toEqual({ id: categoryId });
  };
  if (target === "Transaction") {
    await change("transactions.update", { id, categoryId });
    return { id, remove, source: await change("transactions.update", { id, categoryId: null }) };
  }
  await change("transactions.split", {
    id,
    splits: [
      { amountMinor: -20, categoryId: null },
      { amountMinor: -80, categoryId },
    ],
  });
  return { id, remove, source: await change("transactions.split", { id, splits: [] }) };
}

const staleUndo = {
  status: 409,
  refusal: { code: "CONFLICT", reason: "undo_stale" },
  confirmToken: undefined,
};

for (const target of ["Transaction", "Split"] as const) {
  test(`a deleted ${target} Category prevents confirmation and replay`, async () => {
    const { source, remove } = await clearCategory(target);
    const confirmed = await token(source);
    await remove();
    const ask = await doors.call("rest", undo(source));
    const replay = await doors.call("rest", confirmed);
    expect([ask, replay]).toMatchObject([staleUndo, staleUndo]);
    expect(await receipts(source)).toEqual([]);
  });

  test(`a concurrent ${target} Category deletion rolls back undo and its receipt`, async () => {
    const { id, source, remove } = await clearCategory(target);
    const before = await readBack(id);
    const confirmed = await token(source);
    const restore = transactionQueries.restoreTransaction;
    const replace = splitQueries.replaceTransactionSplits;
    const write =
      target === "Transaction"
        ? spyOn(transactionQueries, "restoreTransaction").mockImplementationOnce(
            async (...args) => {
              await remove();
              return restore(...args);
            },
          )
        : spyOn(splitQueries, "replaceTransactionSplits").mockImplementationOnce(
            async (...args) => {
              await remove();
              return replace(...args);
            },
          );
    try {
      expect(await doors.call("rest", confirmed)).toMatchObject(staleUndo);
    } finally {
      write.mockRestore();
    }
    expect(await receipts(source)).toEqual([]);
    expect(await audit(confirmed.requestId)).toEqual([]);
    expect(await readBack(id)).toEqual(before);
  });
}

test("unhandled and service-only changes refuse undo before confirmation", async () => {
  for (const type of ["account_created", "transaction_updated"]) {
    const id = crypto.randomUUID();
    const transactionId = await insert();
    await asService(database, "read write", (db) =>
      db.insert(activities).values({
        id,
        spaceId: person.spaceId,
        type,
        band: "audit",
        priority: 4,
        actorKind: "system",
        payload: { transactionId, lockedFields: [], diff: [] },
        undo: {
          op: "transaction.revert",
          transactionId,
          columns: { before: { fx_rate: null }, after: { fx_rate: "1.25" } },
        },
        dedupKey: id,
        correlationId: id,
      }),
    );
    const call = undo(id);
    expect(await doors.call("rest", call)).toMatchObject({
      status: 409,
      refusal: { code: "CONFLICT", reason: "not_undoable" },
    });
    expect(await receipts(id)).toEqual([]);
    expect(await audit(call.requestId)).toEqual([]);
  }
});

test("[control:B09-S6-WAITING] W1 handlers are registered and preflight admits only their own audit events", () => {
  const registry = defaultActivityRegistry;
  for (const type of [
    "account_updated",
    "wallet_updated",
    "transactions_posted",
    "valuation_anchored",
    "category_created",
    "category_updated",
    "category_deleted",
  ])
    expect(registry.handlerFor(type)).toBeDefined();
  const envelope = {
    actorKind: "system",
    spaceId: person.spaceId,
    door: null,
    correlationId: "coverage",
  } as const;
  const check = (event: string) =>
    assertEmittable(envelope, [{ event, keyParts: ["id"], payload: {}, undo: { op: "reverse" } }]);
  for (const { event, activities } of registry.list()) {
    const reversible = activities.some(
      (spec) => spec.band === "audit" && registry.handlerFor(spec.type, event),
    );
    if (reversible) check(event);
    else expect(() => check(event)).toThrow("Missing undo handler");
  }
  registerActivityEvents(
    ["planted"],
    [{ event: "test.planted", activities: [{ band: "audit", priority: 4, type: "planted" }] }],
  );
  try {
    expect(() => check("test.planted")).toThrow("Missing undo handler for planted");
  } finally {
    registry.unregister("test.planted");
  }
});

async function noOpSource() {
  const transactionId = await insert();
  const id = crypto.randomUUID();
  const values = { notes: null };
  await asService(database, "read write", (db) =>
    db.insert(activities).values({
      id,
      spaceId: person.spaceId,
      type: "transaction_updated",
      band: "audit",
      priority: 4,
      actorKind: "user",
      actorId: person.user.id,
      door: "rest",
      payload: {
        transactionId,
        lockedFields: [],
        diff: [{ field: "notes", old: null, new: null }],
      },
      undo: { op: "transaction.revert", transactionId, columns: { before: values, after: values } },
      dedupKey: id,
      correlationId: id,
    }),
  );
  return id;
}

const already = { status: 409, refusal: { code: "CONFLICT", reason: "already_undone" } };

test.each(["null", "copied"])(
  "a notice with a %s inverse cannot consume the paired audit Activity's Undo",
  async (inverse) => {
    const id = await insert();
    const { source } = await write(
      "transactions.update",
      { id, notes: "edited" },
      "transaction_updated",
    );
    const noticeId = crypto.randomUUID();
    await asService(database, "read write", (db) =>
      db.insert(activities).values({
        ...source,
        undo: inverse === "copied" ? source.undo : null,
        id: noticeId,
        band: "notify",
        priority: 2,
        userId: person.user.id,
        status: "unread",
      }),
    );
    const notice = undo(noticeId);
    const foreign = { ...undo(source.id), bearer: other.jwt };
    for (const call of [notice, foreign]) {
      expect(await doors.call("rest", call)).toMatchObject({
        status: 403,
        refusal: { code: "FORBIDDEN" },
        confirmToken: undefined,
      });
      await expectClean(call.input.id, call.requestId);
    }
    expect((await readBack(id)).notes).toBe("edited");
    expect(dataOf(await doors.confirmed("rest", undo(source.id)))).toEqual({
      id: source.id,
      type: source.type,
    });
    const replay = undo(source.id);
    expect(await doors.call("rest", replay)).toMatchObject(already);
    expect(await audit(replay.requestId)).toEqual([]);
    expect(await receipts(source.id)).toHaveLength(1);
    expect((await readBack(id)).notes).toBeNull();
  },
);

test("[control:B09-S6-RACE] concurrent valid confirmations of a reversible no-op invoke the inverse once", async () => {
  const source = await noOpSource();
  const first = await token(source);
  const second = await token(source);
  const entered = Promise.withResolvers<void>();
  const release = Promise.withResolvers<void>();
  const original = transactionQueries.restoreTransaction;
  const inverse = spyOn(transactionQueries, "restoreTransaction").mockImplementation(
    async (...args) => {
      entered.resolve();
      await release.promise;
      return original(...args);
    },
  );
  const maintenance = openDatabase(loginAs("postgres", "postgres"));
  try {
    const winner = doors.call("rest", first);
    await entered.promise;
    const loser = doors.call("rest", second);
    const waiting = async () => {
      const [row] = await maintenance.execute(sql`select exists(select from pg_stat_activity
      where usename='sumdoor_api' and wait_event_type='Lock' and query like '%activity_undo_receipts%') as blocked`);
      return row?.blocked;
    };
    for (let tries = 0; tries < 100 && !(await waiting()); tries++) await Bun.sleep(10);
    const blocked = await waiting();
    release.resolve();
    expect(dataOf(await winner)).toEqual({ id: source, type: "transaction_updated" });
    expect(await loser).toMatchObject(already);
    expect(blocked).toBe(true);
    expect(inverse).toHaveBeenCalledTimes(1);
    expect(await audit(second.requestId)).toEqual([]);
    expect(await receipts(source)).toHaveLength(1);
    expect(await doors.call("rest", undo(source))).toMatchObject(already);
  } finally {
    release.resolve();
    inverse.mockRestore();
    await maintenance.$client.end();
  }
});

test("[control:B09-S6-ROLLBACK] a late inverse failure rolls back the row and reservation, then the same token succeeds", async () => {
  const id = await insert();
  const source = await edit(id, "committed");
  const call = await token(source);
  const original = transactionQueries.restoreTransaction;
  const write = spyOn(transactionQueries, "restoreTransaction").mockImplementation(
    async (...args) => {
      await original(...args);
      return undefined;
    },
  );
  try {
    expect(await doors.call("rest", call)).toMatchObject({
      status: 409,
      refusal: { reason: "undo_stale" },
    });
  } finally {
    write.mockRestore();
  }
  expect(await receipts(source)).toEqual([]);
  expect(await audit(call.requestId)).toEqual([]);
  expect((await readBack(id)).notes).toBe("committed");
  dataOf(await doors.call("rest", call));
  expect((await readBack(id)).notes).toBeNull();
});

test("[control:B09-S6-RESTART] a receipt survives termination between the database inverse and audit emission", async () => {
  const source = await noOpSource();
  const valid = await token(source);
  const run = (mode: "commit" | "retry") =>
    runUndoProcess(person.user.id, person.spaceId, source, mode);
  const maintenance = openDatabase(loginAs("postgres", "postgres"));
  try {
    await maintenance.transaction(async (db) => {
      await db.execute(sql`lock table public.activities in share mode`);
      const worker = run("commit");
      try {
        for (
          let i = 0;
          i < 250 && worker.exitCode === null && !(await receipts(source)).length;
          i++
        )
          await Bun.sleep(20);
        expect(await receipts(source)).toHaveLength(1);
        expect(worker.exitCode).toBeNull();
        for (const call of [valid, undo(source)])
          expect(await doors.call("rest", call)).toMatchObject(already);
      } finally {
        worker.kill("SIGKILL");
        await worker.exited;
      }
    });
    expect(await run("retry").exited).toBe(0);
    const auditRows = await maintenance.execute(
      sql`select id from public.activities where space_id=${person.spaceId} and type='activity_undone' and payload->>'activityId'=${source}`,
    );
    expect(auditRows).toHaveLength(0);
  } finally {
    await maintenance.$client.end();
  }
}, 15000);

async function expectClean(id: string, requestId: string) {
  expect(await receipts(id)).toEqual([]);
  expect(await audit(requestId)).toEqual([]);
}

async function snapshots() {
  const [row] = await asService(database, "read only", (db) =>
    db
      .select({ total: count() })
      .from(activities)
      .where(
        and(eq(activities.spaceId, person.spaceId), eq(activities.type, "balances_snapshotted")),
      ),
  );
  if (!row) throw new Error("missing snapshot count");
  return row.total;
}

async function replay(
  source: Source,
  requiredScope: string,
  effect: string,
  inverse: string | null,
) {
  const { id, type } = source;
  const refresh = type === "transactions_posted" || type === "valuation_anchored";
  const before = await snapshots();
  const call = undo(id);
  const limited = await doors.mintKey(person, ["notifications.write"]);
  expect(await doors.call("rest", { ...call, bearer: limited })).toMatchObject({
    status: 403,
    refusal: { code: "SCOPE_REQUIRED", requiredScope },
    confirmToken: undefined,
  });
  await expectClean(id, call.requestId);
  const ask = await doors.call("rest", call);
  expect(ask).toMatchObject({ status: 412, refusal: { code: "CONFIRM_REQUIRED", reason: effect } });
  if (ask.ok || !ask.confirmToken) throw new Error("missing Confirm token");
  await expectClean(id, call.requestId);
  expect(await snapshots()).toBe(before);
  expect(dataOf(await doors.call("rest", { ...call, confirmToken: ask.confirmToken }))).toEqual({
    id,
    type,
  });
  const rows = await audit(call.requestId);
  expect(rows.map((row) => row.type).sort()).toEqual(
    (inverse ? ["activity_undone", inverse] : ["activity_undone"]).sort(),
  );
  for (const row of rows)
    expect(row).toMatchObject({ band: "audit", undo: null, actorId: person.user.id });
  expect(rows.find((row) => row.type === "activity_undone")?.payload).toMatchObject({
    activityId: id,
    type,
  });
  expect(await receipts(id)).toHaveLength(1);
  expect(await doors.call("rest", undo(id))).toMatchObject(already);
  if (refresh) expect(await snapshots()).toBe(before + 1);
}

async function expectStale(source: Source) {
  const call = undo(source.id);
  expect(await doors.call("rest", call)).toMatchObject(staleUndo);
  await expectClean(source.id, call.requestId);
}

const idOf = (data: unknown) => z.object({ id: z.guid() }).parse(data).id;
async function read(procedure: string, input: Record<string, unknown> = {}) {
  const results = await Promise.all(
    DOORS.map(async (door) => dataOf(await doors.call(door, { procedure, input, bearer }))),
  );
  const [first] = results;
  for (const result of results) expect(result).toEqual(first);
  return first;
}

async function manualAccount() {
  return idOf(
    (
      await write(
        "accounts.createManual",
        {
          name: "Current",
          kind: "checking",
          currency: "EUR",
          manual: true,
          openedAt: "2026-10-01",
        },
        "account_created",
      )
    ).data,
  );
}

test("account_updated restores only the changed fields and refuses a later edit", async () => {
  const id = await manualAccount();
  const walletId = idOf(
    (await write("wallets.upsert", { name: "Personal" }, "wallet_created")).data,
  );
  const update = (input: Record<string, unknown>) =>
    write("accounts.update", { id, ...input }, "account_updated");
  await update({ walletId });
  const before = await read("accounts.get", { id });
  const { source } = await update({ name: "New", enabled: false, walletId: null, kind: "savings" });
  await replay(
    source,
    "accounts.write",
    `Restore the previous values for account ${id}?`,
    "account_updated",
  );
  expect(await read("accounts.get", { id })).toEqual(before);
  const first = await update({ name: "First" });
  await update({ name: "Second" });
  await expectStale(first.source);
  expect(await read("accounts.get", { id })).toMatchObject({ data: { name: "Second" } });
});

test("wallet_updated restores the name and refuses a second rename", async () => {
  const id = idOf((await write("wallets.upsert", { name: "Before" }, "wallet_created")).data);
  const rename = (name: string) => write("wallets.upsert", { id, name }, "wallet_updated");
  const before = await read("wallets.list");
  const { source } = await rename("New");
  await replay(
    source,
    "accounts.write",
    `Restore the previous name for Wallet ${id}?`,
    "wallet_updated",
  );
  expect(await read("wallets.list")).toEqual(before);
  const first = await rename("First");
  await rename("Second");
  await expectStale(first.source);
  expect(await read("wallets.list")).toMatchObject({
    data: expect.arrayContaining([expect.objectContaining({ id, name: "Second" })]),
  });
});

const anchor = (id: string, amountMinor: number, note: string) =>
  write(
    "accounts.setValuation",
    {
      id,
      date: "2026-10-01",
      value: { amountMinor, currency: "EUR" },
      kind: "opening_anchor",
      note,
    },
    "valuation_anchored",
  );
const post = (id: string, extra: Record<string, unknown> = {}) =>
  write(
    "transactions.create",
    {
      accountId: id,
      bookedDate: posted,
      amountMinor: -125,
      currency: "EUR",
      description: "Market",
      ...extra,
    },
    "transactions_posted",
  );

async function expectBalance(id: string, amountMinor: number | null) {
  const value =
    amountMinor === null
      ? ({ state: "not_available", reason: "no_balance" } as const)
      : ({ state: "ready", data: { amountMinor, currency: "EUR" } } as const);
  expect(await read("accounts.get", { id })).toMatchObject({ data: { current: value } });
  const balances = BALANCES_READ.parse(await read("accounts.balances", { date: posted }));
  if (balances.state === "ready" || balances.state === "partial") {
    expect(balances.data.accounts.find((row) => row.accountId === id)?.balance).toEqual(value);
  } else expect(balances).toMatchObject(value);
}

test("valuation_anchored restores a replaced Valuation with a later flow, then removes the last anchor", async () => {
  const id = await manualAccount();
  const first = await anchor(id, 1000, "Original");
  const before = await read("accounts.valuations", { id });
  const second = await anchor(id, 2000, "Replacement");
  await post(id);
  await expectBalance(id, 1875);
  await expectStale(first.source);
  await replay(
    second.source,
    "accounts.write",
    `Restore the previous Valuation for account ${id} on 2026-10-01?`,
    "valuation_anchored",
  );
  expect(await read("accounts.valuations", { id })).toEqual(before);
  await expectBalance(id, 875);
  await replay(
    first.source,
    "accounts.write",
    `Remove the Valuation for account ${id} on 2026-10-01?`,
    null,
  );
  expect(await read("accounts.valuations", { id })).toMatchObject({ data: { valuations: [] } });
  await expectBalance(id, null);
});

test("transactions_posted removes the unedited manual Transaction with its original locks and refreshes balances", async () => {
  const id = await manualAccount();
  await anchor(id, 1000, "Original");
  const { data, source } = await post(id, { notes: "Original" });
  const transactionId = idOf(data);
  await expectBalance(id, 875);
  await replay(
    source,
    "transactions.write",
    `Remove transaction ${transactionId} from every list?`,
    "transaction_updated",
  );
  await expectBalance(id, 1000);
  const [row] = await asService(database, "read only", (db) =>
    db.select().from(transactions).where(eq(transactions.id, transactionId)),
  );
  expect(row?.removedAt).toEqual(expect.any(String));
  expect(row?.lockedFields).toEqual(["notes", "removed_at"]);
});

test("transactions_posted refuses edits even if the original notes were already locked", async () => {
  const { data, source } = await post(accountId, { notes: "Original" });
  const id = idOf(data);
  const confirmed = await token(source.id);
  await edit(id, "Changed");
  await expectStale(source);
  expect(await doors.call("rest", confirmed)).toMatchObject(staleUndo);
  await expectClean(source.id, confirmed.requestId);
  expect((await readBack(id)).notes).toBe("Changed");
});

const createCategory = (input: Record<string, unknown> = {}) =>
  write("categories.create", { name: crypto.randomUUID(), ...input }, "category_created");
const updateCategory = (id: string, input: Record<string, unknown>) =>
  write("categories.update", { id, ...input }, "category_updated");
const deleteCategory = (id: string) => write("categories.delete", { id }, "category_deleted");
const categories = () => read("categories.list", { seeded: false });

test("category_created removes an unused Category and refuses a later change", async () => {
  const before = await categories();
  const { source, data } = await createCategory({ icon: "leaf", colour: "chart-1" });
  await replay(source, "categories.write", `Delete Category ${idOf(data)}?`, "category_deleted");
  expect(await categories()).toEqual(before);
  const edited = await createCategory();
  await updateCategory(idOf(edited.data), { icon: "leaf" });
  await expectStale(edited.source);
});

test.each(["child", "Transaction", "Split"])(
  "category_created refuses a new %s before confirmation and on replay",
  async (reference) => {
    const { source, data } = await createCategory();
    const categoryId = idOf(data);
    const confirmed = await token(source.id);
    if (reference === "child") await createCategory({ parentId: categoryId });
    if (reference === "Transaction") await post(accountId, { categoryId });
    if (reference === "Split")
      await change("transactions.split", {
        id: await insert(),
        splits: [
          { amountMinor: -80, categoryId },
          { amountMinor: -20, categoryId: null },
        ],
      });
    const before = await categories();
    await expectStale(source);
    expect(await doors.call("rest", confirmed)).toMatchObject(staleUndo);
    await expectClean(source.id, confirmed.requestId);
    expect(await categories()).toEqual(before);
  },
);

test("category_updated restores a move and nullable values, and refuses a changed field", async () => {
  const parentId = idOf((await createCategory()).data);
  const id = idOf((await createCategory({ parentId, flowTypeDefault: "fees_interest" })).data);
  const before = await categories();
  const { source } = await updateCategory(id, {
    name: "Changed",
    parentId: null,
    icon: "leaf",
    colour: "chart-4",
    flowTypeDefault: null,
  });
  await replay(
    source,
    "categories.write",
    `Restore the previous values for Category ${id}?`,
    "category_updated",
  );
  expect(await categories()).toEqual(before);
  const changed = await updateCategory(id, { icon: "leaf" });
  await updateCategory(id, { icon: "wallet" });
  await expectStale(changed.source);
});

test("category_deleted restores the original id, slug and values and refuses a reused sibling name", async () => {
  const id = idOf((await createCategory({ icon: "leaf", colour: "chart-1" })).data);
  await updateCategory(id, { name: "Restored" });
  const before = await categories();
  const { source } = await deleteCategory(id);
  await replay(source, "categories.write", `Restore deleted Category ${id}?`, "category_created");
  expect(await categories()).toEqual(before);
  const deleted = await deleteCategory(id);
  await createCategory({ name: "RESTORED" });
  await expectStale(deleted.source);
});

test.each(["update", "delete"])("Category %s cannot restore a missing parent", async (verb) => {
  const parentId = idOf((await createCategory()).data);
  const id = idOf((await createCategory({ parentId })).data);
  const { source } =
    verb === "update" ? await updateCategory(id, { parentId: null }) : await deleteCategory(id);
  const confirmed = await token(source.id);
  await deleteCategory(parentId);
  await expectStale(source);
  expect(await doors.call("rest", confirmed)).toMatchObject(staleUndo);
  await expectClean(source.id, confirmed.requestId);
});

test("account_updated requires the former Wallet even if the Account is still ungrouped", async () => {
  const id = await manualAccount();
  const walletId = idOf((await write("wallets.upsert", { name: "Former" }, "wallet_created")).data);
  await write("accounts.update", { id, walletId }, "account_updated");
  const { source } = await write("accounts.update", { id, walletId: null }, "account_updated");
  const confirmed = await token(source.id);
  await asService(database, "read write", (db) =>
    db.delete(wallets).where(eq(wallets.id, walletId)),
  );
  await expectStale(source);
  expect(await doors.call("rest", confirmed)).toMatchObject(staleUndo);
  await expectClean(source.id, confirmed.requestId);
});

test.each(["split", "attached", "removed", "tagged", "locked", "changed amount"])(
  "transactions_posted refuses a Transaction that is %s",
  async (changeKind) => {
    const { data, source } = await post(accountId);
    const id = idOf(data);
    switch (changeKind) {
      case "split":
        await change("transactions.split", {
          id,
          splits: [
            { amountMinor: -25, categoryId: null },
            { amountMinor: -100, categoryId: null },
          ],
        });
        break;
      case "attached":
        await asService(database, "read write", (db) =>
          db.insert(attachments).values({
            spaceId: person.spaceId,
            transactionId: id,
            kind: "receipt",
            path: `${person.spaceId}/attachments/${crypto.randomUUID()}.pdf`,
          }),
        );
        break;
      case "removed":
        await change("transactions.delete", { ids: [id] });
        break;
      case "tagged":
        await change("transactions.update", { id, tags: ["Market"] });
        break;
      case "locked":
      case "changed amount":
        await asService(database, "read write", (db) =>
          db
            .update(transactions)
            .set(changeKind === "locked" ? { lockedFields: ["notes"] } : { amountMinor: -126 })
            .where(eq(transactions.id, id)),
        );
        break;
      default: {
        const exhaustive: never = changeKind;
        return exhaustive;
      }
    }
    await expectStale(source);
  },
);

test("category_updated refuses a new cycle and a name taken at the original location", async () => {
  const parentId = idOf((await createCategory()).data);
  const id = idOf((await createCategory({ name: "Child", parentId })).data);
  const { source } = await updateCategory(id, { parentId: null });
  await updateCategory(parentId, { parentId: id });
  await expectStale(source);
  await updateCategory(parentId, { parentId: null });
  await createCategory({ name: "child", parentId });
  await expectStale(source);
});

test.each(["missing parent", "name conflict"])(
  "category_deleted rolls back a concurrent %s after its check",
  async (reason) => {
    const parentId = idOf((await createCategory()).data);
    const name = crypto.randomUUID();
    const id = idOf((await createCategory({ parentId, name })).data);
    const { source } = await deleteCategory(id);
    const confirmed = await token(source.id);
    const restore = categoryService.undoCategoryDeleted;
    const write = spyOn(categoryService, "undoCategoryDeleted").mockImplementationOnce(
      async (...args) => {
        await database.transaction(async (tx) => {
          await tx.execute(rlsContextStatement(userPrincipal(person.user.id, person.spaceId)));
          await tx.execute(
            reason === "missing parent"
              ? sql`delete from public.categories where id = ${parentId}`
              : sql`insert into public.categories (space_id, name, parent_id) values (${person.spaceId}, ${name}, ${parentId})`,
          );
        });
        return restore(...args);
      },
    );
    try {
      expect(await doors.call("rest", confirmed)).toMatchObject(staleUndo);
      expect(write).toHaveBeenCalledTimes(1);
    } finally {
      write.mockRestore();
    }
    await expectClean(source.id, confirmed.requestId);
    expect(await categories()).not.toMatchObject({
      data: expect.arrayContaining([expect.objectContaining({ id })]),
    });
  },
);

async function earlierSource(source: Source, original: Record<string, string | string[]>) {
  const id = crypto.randomUUID();
  const [row] = await asService(database, "read write", (db) =>
    db
      .insert(activities)
      .values({ ...source, id, undo: original, correlationId: id })
      .returning(),
  );
  if (!row) throw new Error("missing original Activity");
  return row;
}

test("pre-T36 creation records use the audit trail to detect subsequent edits", async () => {
  const category = await createCategory();
  const categoryId = idOf(category.data);
  const created = await earlierSource(category.source, { op: "category.delete", categoryId });
  const transaction = await post(accountId, { notes: "First" });
  const id = idOf(transaction.data);
  const posted = await earlierSource(transaction.source, { op: "transactions_delete", ids: [id] });
  await token(created.id);
  await token(posted.id);
  await updateCategory(categoryId, { icon: "leaf" });
  await edit(id, "Second");
  await expectStale(created);
  await expectStale(posted);
});
