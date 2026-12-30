import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";

import { createAccount } from "@sumdoor/db/queries/accounts";
import { createImportBatch } from "@sumdoor/db/queries/import-batches";
import { markImportRows } from "@sumdoor/db/queries/imports";
import {
  activities,
  attachments,
  tags,
  transactions,
  transactionSplits,
  transactionTags,
} from "@sumdoor/db/schema";
import type { ImportBatchStatus } from "@sumdoor/db/vocabularies";
import { and, eq, sql } from "drizzle-orm";

import {
  dataOf,
  DOORS,
  type FourDoors,
  openFourDoors,
  type Person,
} from "../../../__tests__/four-doors";
import { keepPatReadLastUsed, openDatabase, SEED_PAT_READ } from "../../../__tests__/harness";
import { confirmedSeries } from "../../../__tests__/series-fixture";
import { emit } from "../../notifications/events";
import { BALANCES_READ } from "../balances";
import { IMPORT_UNDO, IMPORT_UNDONE, IMPORTS_READ } from "../import-contract";
import { restoreImport, reviewImportRows } from "../import-undo";
import { TRANSACTIONS_READ } from "../transactions";
import { linkPair } from "../transfers";
import { openRecomputeStores } from "./recompute-commits";
import { insertRow } from "./snapshot-fixture";

const database = openDatabase();
const stores = openRecomputeStores(1);
const db = stores.owner;
const query = db.$client;
const created = "2026-10-30T15:04:22.123Z";
const mark = "2026-10-31T16:30:21.456Z";
let doors: FourDoors;
let owner: Person;
let other: Person;
let bearer: string;
let restorePat: () => Promise<unknown>;

beforeAll(async () => {
  doors = await openFourDoors(database);
  restorePat = await keepPatReadLastUsed(database);
  const home = { homeCountry: "DE", baseCurrency: "EUR" };
  owner = await doors.mintPerson("import-owner", home);
  other = await doors.mintPerson("import-other", home);
  bearer = await doors.mintKey(owner, [
    "transactions.read",
    "transactions.write",
    "notifications.write",
    "accounts.read",
    "accounts.write",
  ]);
});

afterAll(async () => {
  try {
    await owner?.user.drop();
    await other?.user.drop();
    await restorePat?.();
  } finally {
    await doors?.close();
    await stores.close();
    await database.$client.end();
  }
});

async function batch(status: ImportBatchStatus, person = owner) {
  const { spaceId } = person;
  const { account } = await createAccount(db, spaceId, {
    name: "Rail fares",
    kind: "checking",
    classification: "asset",
    currency: "EUR",
    manual: true,
  });
  const row = await createImportBatch(db, spaceId, {
    accountId: account.id,
    source: "csv",
    fileSha256: "1".repeat(64),
    signage: "outflow_negative",
    status,
  });
  if (!row) throw new Error("Missing batch");
  await query`update import_batches set created_at=${created} where id=${row.id}`;
  const insert = (fields: Partial<Parameters<typeof insertRow>[1]> = {}) =>
    insertRow(db, {
      spaceId,
      accountId: account.id,
      importBatchId: row.id,
      currency: "EUR",
      ...fields,
    });
  return { id: row.id, accountId: account.id, insert };
}

const undo = (id: string) => ({
  procedure: "imports.undo",
  input: { id },
  bearer,
  requestId: crypto.randomUUID(),
});
const restore = (id: string) => ({ ...undo(id), procedure: "activities.undo" });
const history = (token = bearer) => ({ procedure: "imports.list", input: {}, bearer: token });
const conflict = (reason: string) =>
  ({ status: 409, refusal: { code: "CONFLICT", reason } }) as const;
const audit = (id: string) =>
  db
    .select()
    .from(activities)
    .where(
      and(
        eq(activities.spaceId, owner.spaceId),
        sql`${activities.payload}->>'importBatchId' = ${id}`,
      ),
    );
const rows = async (id: string) => [
  ...(await query`select to_jsonb(t) as stored from transactions t where import_batch_id=${id} order by id`),
];
const stored = async (id: string) => [
  ...(await query`select to_jsonb(b) as stored from import_batches b where id=${id}`),
];

async function visible(id: string) {
  const result = TRANSACTIONS_READ.parse(
    dataOf(
      await doors.call("trpc", {
        bearer,
        procedure: "transactions.list",
        input: { importBatchId: id },
      }),
    ),
  );
  return result.state === "empty" ? [] : result.data.items.map((row) => row.id).sort();
}

async function balance(accountId: string) {
  const read = BALANCES_READ.parse(
    dataOf(
      await doors.call("rest", {
        bearer,
        procedure: "accounts.balances",
        input: { date: "2026-10-30" },
      }),
    ),
  );
  if (read.state !== "ready" && read.state !== "partial") throw new Error("Missing balances");
  const value = read.data.accounts.find((row) => row.accountId === accountId)?.balance;
  if (value?.state !== "ready") throw new Error("Missing Daily balance");
  const [account] =
    await query`select history_complete_from::text as day from accounts where id=${accountId}`;
  expect(account?.day).toBe("2026-10-01");
  return value.data.amountMinor;
}

async function ask(id: string) {
  const call = undo(id);
  const response = await doors.call("rest", call);
  if (response.ok || !response.confirmToken) throw new Error("Expected a Confirm token");
  expect(response.status).toBe(412);
  expect(response.refusal).toMatchObject({
    code: "CONFIRM_REQUIRED",
    reason: expect.stringContaining("untouched transactions"),
  });
  return { ...call, confirmToken: response.confirmToken };
}

async function concurrentUndo(id: string, before: Awaited<ReturnType<typeof rows>>) {
  const clock = spyOn(Date, "now").mockReturnValue(Date.parse(mark));
  try {
    const calls = await Promise.all([ask(id), ask(id)]);
    expect(await rows(id)).toEqual(before);
    expect(await audit(id)).toHaveLength(0);
    const answers = await Promise.all(calls.map((call) => doors.call("rest", call)));
    expect(answers.filter((answer) => answer.ok)).toHaveLength(1);
    expect(answers.find((answer) => !answer.ok)).toMatchObject(conflict("already_undone"));
    const winner = answers.find((answer) => answer.ok);
    if (!winner) throw new Error("Neither claim won");
    return IMPORT_UNDONE.parse(winner.data);
  } finally {
    clock.mockRestore();
  }
}

test("I19_import_undo_scope [control:B11-REVIEW] protect edits, links and both sides of a merge in D6 order", async () => {
  const { id, accountId, insert } = await batch("completed");
  const locked = await insert({
    lockedFields: ["notes"],
    notes: "Edited",
    flowTypeOverride: "income",
  });
  const override = await insert({ flowTypeOverride: "income", notes: "Earlier reason" });
  const noted = await insert({ notes: "Keep this" });
  const tagged = await insert();
  const attached = await insert();
  const split = await insert();
  const canonical = await insert();
  const merged = await insert({ mergedIntoId: canonical });
  const spaceId = owner.spaceId;
  const tagId = crypto.randomUUID();
  await db.insert(tags).values({ spaceId, id: tagId, name: "Rail" });
  await db
    .insert(transactionTags)
    .values([noted, tagged].map((transactionId) => ({ spaceId, transactionId, tagId })));
  await db.insert(attachments).values(
    [tagged, attached].map((transactionId) => ({
      spaceId,
      transactionId,
      kind: "receipt" as const,
      path: spaceId + "/receipts/" + transactionId,
    })),
  );
  await db.insert(transactionSplits).values(
    [attached, split].flatMap((transactionId) =>
      [-600, -400].map((amountMinor) => ({
        spaceId,
        transactionId,
        currency: "EUR",
        amountMinor,
      })),
    ),
  );
  await insert({ removedAt: created, lockedFields: ["removed_at"] });
  await insert({ removedAt: mark });
  const protectedRows = await rows(id);
  const plain = await insert();
  const blank = await insert({ notes: "" });
  const claimed = [plain, blank].sort();
  await query`update import_batches set row_count=12, invalid_rows='[{"line":14,"reason":"date_missing"}]' where id=${id}`;
  dataOf(
    await doors.call("trpc", {
      bearer,
      procedure: "accounts.setValuation",
      input: {
        id: accountId,
        date: "2026-10-01",
        kind: "opening_anchor",
        value: { amountMinor: 30000, currency: "EUR" },
      },
    }),
  );
  const before = await rows(id);
  const original = await balance(accountId);
  const live = await visible(id);
  expect(live).toContain(plain);
  expect(live).toContain(blank);
  const applied = await concurrentUndo(id, before);
  expect(applied).toMatchObject({ id, undone_at: mark, softDeletedIds: claimed });
  expect(Object.fromEntries(applied.keptForReview.map((row) => [row.id, row.reason]))).toEqual({
    [locked]: "locked_fields",
    [override]: "flow_type_override",
    [noted]: "notes",
    [tagged]: "tags",
    [attached]: "attachments",
    [split]: "splits",
    [merged]: "merged_into_id",
    [canonical]: "canonical",
  });
  expect(applied.keptForReview).toHaveLength(8);
  expect(await rows(id)).toEqual(expect.arrayContaining(protectedRows));
  expect(await rows(id)).toHaveLength(12);
  expect(await visible(id)).toEqual(live.filter((row) => !claimed.includes(row)));
  expect(await balance(accountId)).toBe(original + 2000);
  const marked =
    await query`select id, status, removed_at=${mark} as exact from transactions where id in (${plain},${blank})`;
  expect([...marked]).toEqual(
    expect.arrayContaining(claimed.map((id) => ({ id, status: "posted", exact: true }))),
  );
  const [event] = await audit(id);
  if (!event) throw new Error("Missing undo Activity");
  expect(event).toMatchObject({
    type: "import_undone",
    band: "audit",
    priority: 4,
    actorKind: "agent",
    actorId: owner.user.id,
    door: "rest",
    payload: {
      importBatchId: id,
      softDeletedIds: claimed,
      keptForReviewIds: applied.keptForReview.map((row) => row.id),
    },
    undo: { op: "import.restore", importBatchId: id, undoneAt: mark, transactionIds: claimed },
  });
  const change = IMPORT_UNDO.parse(event);
  await emit(
    db,
    {
      actorKind: "agent",
      actorId: owner.user.id,
      spaceId,
      door: "rest",
      correlationId: event.correlationId,
    },
    [{ event: "import.undone", keyParts: [id], ...change }],
  );
  expect(await audit(id)).toHaveLength(1);
  const pending = await batch("pending");
  await fourDoorRead(id, accountId, pending.id);
  const unchanged = await rows(id);
  expect(await doors.call("rest", undo(id))).toMatchObject(conflict("already_undone"));
  const stale = await restoreImport(
    db,
    spaceId,
    { ...change, undo: { ...change.undo, undoneAt: created } },
    {
      requestId: crypto.randomUUID(),
      triggerAfterCommit: () => {
        throw new Error("Stale restore dispatched");
      },
    },
  );
  expect(stale).toEqual({ ok: false, refusal: conflict("undo_stale").refusal });
  expect(await rows(id)).toEqual(unchanged);
  expect(await audit(id)).toHaveLength(1);
  dataOf(await doors.confirmed("rest", restore(event.id)));
  expect(await rows(id)).toEqual(before);
  expect(await balance(accountId)).toBe(original);
  expect(await visible(id)).toEqual(live);
  const restored = (await audit(id)).filter((row) => row.type === "import_restored");
  expect(restored).toHaveLength(1);
  expect(restored[0]).toMatchObject({
    band: "audit",
    priority: 4,
    undo: null,
    payload: { importBatchId: id, restoredIds: claimed },
  });
  expect(await doors.call("rest", restore(event.id))).toMatchObject(conflict("already_undone"));
  const next = undo(id);
  dataOf(await doors.confirmed("mcp", next));
  const repeated = (await audit(id)).filter((row) => row.type === "import_undone");
  expect(repeated).toHaveLength(2);
  expect(repeated.find((row) => row.correlationId === next.requestId)).toMatchObject({
    door: "mcp",
  });
  expect(new Set(repeated.map((row) => row.dedupKey)).size).toBe(2);
});

async function fourDoorRead(id: string, accountId: string, pending: string) {
  const result = IMPORTS_READ.parse(dataOf(await doors.call("trpc", history())));
  if (result.state !== "ready") throw new Error("Expected history");
  expect(result.data).toContainEqual({
    id,
    account: { id: accountId, name: "Rail fares", currency: "EUR" },
    status: "completed",
    row_count: 12,
    invalid_row_count: 1,
    undone_at: mark,
    created_at: created,
  });
  expect(result.data.find((row) => row.id === pending)?.status).toBe("pending");
  const ids = result.data.map((row) => row.id);
  expect(ids).toEqual([...ids].sort().reverse());
  for (const door of DOORS) expect(dataOf(await doors.call(door, history()))).toEqual(result);
  const cli = await doors.cli(bearer, ["import", "list", "--json"]);
  expect(cli.exitCode).toBe(0);
  expect(JSON.parse(cli.stdout)).toEqual(result);
}

test("I19_import_undo_scope [control:B11-ACCESS] only the caller's Space lists its imports and permits undo", async () => {
  const key = await doors.mintKey(other, ["transactions.read", "transactions.write"]);
  const { id } = await batch("completed");
  for (const door of DOORS)
    expect(dataOf(await doors.call(door, history(key)))).toEqual({ state: "empty" });
  const own = await batch("pending", other);
  for (const door of DOORS) {
    const answer = IMPORTS_READ.parse(dataOf(await doors.call(door, history(key))));
    if (answer.state !== "ready") throw new Error("Missing positive control");
    expect(answer.data.map((row) => row.id)).toEqual([own.id]);
  }
  expect(IMPORTS_READ.parse(dataOf(await doors.call("rest", history(SEED_PAT_READ)))).state).toBe(
    "ready",
  );
  const foreign = { ...undo(id), bearer: key };
  const response = await doors.call("rest", foreign);
  expect(response).toMatchObject({ status: 403, refusal: { code: "FORBIDDEN" } });
  expect(await doors.call("rest", { ...foreign, input: { id: crypto.randomUUID() } })).toEqual(
    response,
  );
  expect(await doors.call("rest", { ...undo(id), bearer: SEED_PAT_READ })).toMatchObject({
    status: 403,
    refusal: { code: "SCOPE_REQUIRED", requiredScope: "transactions.write" },
  });
  const fresh = await doors.mintPerson("import-new", null);
  try {
    const waiting = await batch("completed", fresh);
    expect(await doors.call("rest", { ...undo(waiting.id), bearer: fresh.jwt })).toMatchObject(
      conflict("onboarding_incomplete"),
    );
  } finally {
    await fresh.user.drop();
  }
  expect(await audit(id)).toHaveLength(0);
});

test("I19_import_undo_scope [control:B11-STATE] state conflicts precede confirmation and stale production reads write nothing", async () => {
  const { id, insert } = await batch("completed");
  await insert();
  const valid = await ask(id);
  const before = await rows(id);
  for (const status of ["pending", "failed", "running"]) {
    await query`update import_batches set status=${status}, started_at=${created} where id=${id}`;
    const original = await stored(id);
    for (const attempt of [undo(id), valid]) {
      expect(await doors.call("rest", attempt)).toMatchObject(conflict("import_not_completed"));
    }
    if (status === "running") {
      const mode = process.env.NODE_ENV;
      const clock = spyOn(Date, "now").mockReturnValue(Date.parse(created) + 331000);
      try {
        process.env.NODE_ENV = "production";
        const result = IMPORTS_READ.parse(dataOf(await doors.call("rest", history())));
        if (result.state !== "ready") throw new Error("No imports");
        expect(result.data.find((row) => row.id === id)?.status).toBe("failed");
      } finally {
        if (mode === undefined) delete process.env.NODE_ENV;
        else process.env.NODE_ENV = mode;
        clock.mockRestore();
      }
    }
    expect(await stored(id)).toEqual(original);
    expect(await rows(id)).toEqual(before);
    expect(await audit(id)).toHaveLength(0);
  }
});

test("I19_import_undo_scope [control:B11-RESTORE] stale restores refuse and a later removal survives a valid restore", async () => {
  const { id, insert } = await batch("completed");
  const changed = await insert();
  const unchanged = await insert();
  const valid = await ask(id);
  const result = IMPORT_UNDONE.parse(dataOf(await doors.call("rest", valid)));
  const [event] = await audit(id);
  if (!event) throw new Error("Missing undo Activity");
  expect(await doors.call("rest", valid)).toMatchObject(conflict("already_undone"));
  await query`update transactions set removed_at=${created} where id=${changed}`;
  await query`update import_batches set undone_at=undone_at + interval '1 microsecond' where id=${id}`;
  const previous = await rows(id);
  const stale = await stored(id);
  expect(await doors.call("rest", restore(event.id))).toMatchObject(conflict("undo_stale"));
  expect(await rows(id)).toEqual(previous);
  expect(await stored(id)).toEqual(stale);
  expect(await audit(id)).toHaveLength(1);
  await query`update import_batches set undone_at=${result.undone_at} where id=${id}`;
  dataOf(await doors.confirmed("trpc", restore(event.id)));
  const [saved] =
    await query`select removed_at=${created} as retained from transactions where id=${changed}`;
  expect(saved?.retained).toBe(true);
  expect(await visible(id)).toEqual([unchanged]);
  const [restored] = await query`select status, undone_at from import_batches where id=${id}`;
  expect(restored).toEqual({ status: "completed", undone_at: null });
  expect((await audit(id)).find((row) => row.type === "import_restored")?.payload).toMatchObject({
    importBatchId: id,
    restoredIds: [unchanged],
  });
});

test("I19_import_undo_scope [control:B11-PARTITION] reviewImportRows preserves order and rejects an unknown reason", () => {
  const first = crypto.randomUUID();
  const kept = crypto.randomUUID();
  const last = crypto.randomUUID();
  const rows = [
    { id: first, reason: null },
    { id: kept, reason: "notes" },
    { id: last, reason: null },
  ];
  expect(reviewImportRows(rows)).toEqual({
    softDeletedIds: [first, last],
    keptForReview: [{ id: kept, reason: "notes" }],
  });
  expect(() => reviewImportRows([{ id: kept, reason: "unknown" }])).toThrow();
});

test("import undo --dry-run shows the effect without removing rows", async () => {
  const { id, insert } = await batch("completed");
  const row = await insert();
  const result = await doors.cli(bearer, ["import", "undo", "--id", id, "--dry-run"]);
  expect(result.exitCode).toBe(0);
  expect(result.stdout).toContain("untouched transactions");
  expect(await visible(id)).toEqual([row]);
  expect(await audit(id)).toHaveLength(0);
});

test("import undo --yes --json confirms and returns the removed rows", async () => {
  const { id, insert } = await batch("completed");
  const row = await insert();
  const result = await doors.cli(bearer, ["import", "undo", "--id", id, "--yes", "--json"]);
  expect(result.exitCode).toBe(0);
  expect(IMPORT_UNDONE.parse(JSON.parse(result.stdout))).toMatchObject({
    id,
    softDeletedIds: [row],
  });
  expect(await visible(id)).toEqual([]);
});

test("import undo --stdin confirms and returns the rows kept for review", async () => {
  const { id, insert } = await batch("completed");
  const row = await insert({ notes: "Keep this" });
  const result = dataOf(await doors.confirmed("cli", undo(id)));
  expect(IMPORT_UNDONE.parse(result)).toMatchObject({
    id,
    keptForReview: [{ id: row, reason: "notes" }],
  });
  expect(await visible(id)).toEqual([row]);
  expect(await audit(id)).toHaveLength(1);
});

async function waitForBlockedUndo(holder: number) {
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline) {
    const [waiter] = await query`select pid from pg_stat_activity
      where ${holder}::int = any(pg_blocking_pids(pid))`;
    if (waiter) return;
    await Bun.sleep(5);
  }
  throw new Error("Undo did not wait for the row lock");
}

test("I19_import_undo_scope keeps a row restored and edited during the batch lock", async () => {
  const { id, insert } = await batch("completed");
  const [first, restored] = [await insert(), await insert()].sort();
  if (!first || !restored) throw new Error("Missing import rows");
  await query`update transactions set removed_at=${created} where id=${restored}`;
  const confirmed = await ask(id);
  const { pending } = await query.begin(async (edit) => {
    const result = await query.begin(async (block) => {
      const [holder] = await block`select pg_backend_pid() as pid from transactions
        where id=${first} for update`;
      const pending = doors.call("rest", confirmed);
      await waitForBlockedUndo(Number(holder?.pid));
      await query`update transactions set removed_at=null where id=${restored}`;
      await edit`update transactions set notes='Edited', locked_fields='{notes}' where id=${restored}`;
      return { pending };
    });
    const [editor] = await edit`select pg_backend_pid() as pid`;
    await waitForBlockedUndo(Number(editor?.pid));
    return result;
  });
  const result = IMPORT_UNDONE.parse(dataOf(await pending));
  expect(await visible(id)).toEqual([restored]);
  expect(result.softDeletedIds).toEqual([first]);
  expect(result.keptForReview).toEqual([{ id: restored, reason: "locked_fields" }]);
});

test("I19_import_undo_scope [control:B14-UNDO] all four Doors retain linked legs, prefer Splits and restore only the untouched row", async () => {
  const { id, insert } = await batch("completed");
  const otherAccount = await batch("completed");
  const kept = await insert(),
    split = await insert(),
    untouched = await insert();
  const { spaceId } = owner;
  for (const outflowId of [kept, split]) {
    const inflowId = await otherAccount.insert({ amountMinor: 1000 });
    await db.transaction((tx) => linkPair(tx, spaceId, { outflowId, inflowId }));
  }
  await db.insert(transactionSplits).values(
    [-700, -300].map((amountMinor) => ({
      spaceId,
      transactionId: split,
      currency: "EUR",
      amountMinor,
    })),
  );
  await db.transaction(async (tx) => {
    await tx.update(transactions).set({ mergedIntoId: untouched }).where(eq(transactions.id, kept));
    expect(await markImportRows(tx, spaceId, id, mark)).toContainEqual({
      id: kept,
      reason: "transfer_id",
    });
    await tx.update(transactions).set({ mergedIntoId: null }).where(eq(transactions.id, kept));
  });
  const expected = [
    { id: kept, reason: "transfer_id" as const },
    { id: split, reason: "splits" as const },
  ].sort((a, b) => a.id.localeCompare(b.id));
  for (const door of DOORS) {
    const call = undo(id);
    const result = IMPORT_UNDONE.parse(dataOf(await doors.confirmed(door, call)));
    expect(result.keptForReview).toEqual(expected);
    expect(result.softDeletedIds).toEqual([untouched]);
    const read = TRANSACTIONS_READ.parse(
      dataOf(
        await doors.call(door, {
          procedure: "transactions.list",
          input: { importBatchId: id },
          bearer,
        }),
      ),
    );
    if (read.state === "empty") throw new Error("Lost Transfer legs");
    expect(read.data.items.map((item) => item.id).sort()).toEqual([kept, split].sort());
    const event = (await audit(id)).find(
      (row) => row.type === "import_undone" && row.correlationId === call.requestId,
    );
    if (!event) throw new Error("Missing Import audit");
    dataOf(await doors.confirmed("rest", restore(event.id)));
    expect(await visible(id)).toEqual([kept, split, untouched].sort());
  }
}, 30000);

test("I19_import_undo_scope [control:B21-IMPORT] protects Transfer fees and canonical targets across batches", async () => {
  const { spaceId } = owner;
  const { id, insert } = await batch("completed");
  const other = await batch("completed");
  const canonical = await insert();
  await other.insert({ supersededById: canonical });
  const fee = await insert({
    providerTxnId: crypto.randomUUID(),
    method: "fee",
    flowType: "fees_interest",
    amountMinor: -30,
  });
  const outflowId = await insert();
  const inflowId = await other.insert({ amountMinor: 1000 });
  await db.transaction((tx) => linkPair(tx, spaceId, { outflowId, inflowId, feeTxnIds: [fee] }));
  const result = IMPORT_UNDONE.parse(dataOf(await doors.confirmed("rest", undo(id))));
  expect(result.softDeletedIds).toEqual([]);
  expect(Object.fromEntries(result.keptForReview.map((row) => [row.id, row.reason]))).toEqual({
    [canonical]: "canonical",
    [fee]: "transfer_id",
    [outflowId]: "transfer_id",
  });
});

test("I19_import_undo_scope [control:S10-KEEP] reports linked rows and restores only the untouched payment", async () => {
  const { spaceId } = owner;
  const { id, accountId, insert } = await batch("completed");
  const survivor = await insert();
  const otherBatch = await batch("completed");
  const predecessor = await otherBatch.insert({ accountId, mergedIntoId: survivor });
  const pending = await insert({ status: "pending", supersededById: survivor });
  const agreed = await insert({ reconciledAt: created });
  const member = await insert();
  const recurringSeriesId = await confirmedSeries(db, spaceId, accountId, member);
  const linked = await insert({ recurringSeriesId });
  const receipt = await insert();
  const document = crypto.randomUUID();
  const path = spaceId + "/inbox/" + document + ".pdf";
  await query`insert into inbox_items(id,space_id,file_paths,source,type,status)
    values (${document},${spaceId},array[${path}],'upload','receipt','matched')`;
  await db
    .insert(attachments)
    .values({ spaceId, transactionId: receipt, inboxItemId: document, path, kind: "receipt" });
  const original = await rows(id);
  const untouched = await insert();
  const result = IMPORT_UNDONE.parse(dataOf(await doors.confirmed("rest", undo(id))));
  expect(result.softDeletedIds).toEqual([untouched]);
  const kept: typeof result.keptForReview = [
    { id: survivor, reason: "canonical" },
    { id: pending, reason: "merged_into_id", protectedBy: "superseded_by_id" },
    { id: agreed, reason: "locked_fields", protectedBy: "reconciled_at" },
    { id: member, reason: "locked_fields", protectedBy: "recurring_membership" },
    { id: linked, reason: "locked_fields", protectedBy: "recurring_series_id" },
    { id: receipt, reason: "attachments" },
  ];
  expect(result.keptForReview).toEqual(kept.sort((a, b) => a.id.localeCompare(b.id)));
  expect(await rows(id)).toEqual(expect.arrayContaining(original));
  const [event] = await audit(id);
  if (!event) throw new Error("Missing undo Activity");
  dataOf(await doors.confirmed("trpc", restore(event.id)));
  expect(await rows(id)).toEqual(expect.arrayContaining(original));
  expect(await visible(id)).toEqual([survivor, agreed, member, linked, receipt, untouched].sort());
  expect(
    await query`select merged_into_id from transactions where id=${predecessor}`,
  ).toMatchObject([{ merged_into_id: survivor }]);
});

test("I19_import_undo_scope [control:S10-RESTORE] a later canonical move retires the import mark", async () => {
  const { id, insert } = await batch("completed");
  const loser = await insert();
  const winner = await insert({ notes: "Keep" });
  const result = IMPORT_UNDONE.parse(dataOf(await doors.confirmed("rest", undo(id))));
  expect(result.softDeletedIds).toEqual([loser]);
  await query`update transactions set merged_into_id=${winner} where id=${loser}`;
  const [event] = await audit(id);
  if (!event) throw new Error("Missing undo Activity");
  dataOf(await doors.confirmed("rest", restore(event.id)));
  expect((await audit(id)).find((row) => row.type === "import_restored")?.payload).toMatchObject({
    restoredIds: [],
  });
  expect(await visible(id)).toEqual([winner]);
  expect(
    await query`select merged_into_id, removed_at=${result.undone_at} as kept from transactions where id=${loser}`,
  ).toMatchObject([{ merged_into_id: winner, kept: true }]);
});
