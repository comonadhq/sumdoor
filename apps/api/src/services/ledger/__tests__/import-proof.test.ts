import { afterAll, afterEach, beforeAll, beforeEach, expect, test } from "bun:test";

import { csvBatch } from "@sumdoor/db/queries/imports";
import { z } from "zod";

import {
  dataOf,
  type FourDoors,
  openFourDoors,
  type Person,
  refusalOf,
} from "../../../__tests__/four-doors";
import { openDatabase } from "../../../__tests__/harness";
import { CREATED, fileHash, IMPORT_UNDONE } from "../import-contract";
import { removeImports } from "../import-storage";
import { openRecomputeStores } from "./recompute-commits";
import { mintAccount } from "./snapshot-fixture";

const database = openDatabase();
const stores = openRecomputeStores(1);
const db = stores.owner.$client;
const stack = z
  .object({
    SUPABASE_URL: z.url({ protocol: /^http$/, hostname: /^(?:127\.0\.0\.1|localhost)$/ }),
    SUPABASE_SECRET_KEY: z.string().min(1),
  })
  .parse(process.env);
const headers = { apikey: stack.SUPABASE_SECRET_KEY };
let doors: FourDoors;
let owner: Person;

beforeAll(async () => {
  doors = await openFourDoors(database);
});

beforeEach(async () => {
  owner = await doors.mintPerson("import-proof", { homeCountry: "DE", baseCurrency: "EUR" });
});

async function objects() {
  const prefix = owner.spaceId + "/imports/";
  const response = await fetch(new URL("/storage/v1/object/list/vault", stack.SUPABASE_URL), {
    method: "POST",
    headers: { ...headers, "Content-Type": "application/json" },
    body: JSON.stringify({ prefix }),
  });
  expect(response.ok).toBe(true);
  return z
    .array(z.object({ name: z.string() }))
    .parse(await response.json())
    .map(({ name }) => prefix + name);
}

afterEach(async () => {
  try {
    await removeImports(await objects());
  } finally {
    await owner.user.drop();
  }
});

afterAll(async () => {
  await doors.close();
  await stores.close();
  await database.$client.end();
});

const csv = Buffer.from("Day,Memo,Amount,Unit\n2026-10-05,Ferry,-4.20,EUR");
const statement = (accountId: string) => ({
  file: csv.toString("base64"),
  mapping: { date: "Day", description: "Memo", amount: "Amount", currency: "Unit" },
  signage: "outflow_negative",
  targets: [{ accountId, currency: "EUR" }],
});

function call(procedure: string, input: Record<string, unknown>) {
  return doors.call("rest", {
    procedure,
    input,
    bearer: owner.jwt,
    requestId: crypto.randomUUID(),
  });
}

async function createStatement(accountId: string) {
  const answer = await call("imports.create", statement(accountId));
  const [batch] = CREATED.parse(dataOf(answer)).batches;
  if (!batch) throw Error("Missing statement batch");
  return batch.id;
}

test("I12_account_identity_and_currency refuses a EUR file for a USD Account before any write", async () => {
  const accountId = await mintAccount(stores.owner, owner.spaceId, "USD");
  expect(refusalOf(await call("imports.create", statement(accountId)))).toEqual({
    code: "BAD_REQUEST",
    reason: "targets: currency mismatch",
  });
  expect(await objects()).toEqual([]);
  expect(await db`select id from import_batches where space_id=${owner.spaceId}`).toHaveLength(0);
  expect(await db`select id from transactions where space_id=${owner.spaceId}`).toHaveLength(0);
});

test("the same file is refused until imports.undo releases its hash for this Account", async () => {
  const accountId = await mintAccount(stores.owner, owner.spaceId, "EUR");
  const load = async () => {
    const id = await createStatement(accountId);
    expect(dataOf(await call("imports.confirm", { id }))).toEqual({ id });
    expect(await csvBatch(stores.owner, id)).toMatchObject({
      accountId,
      status: "completed",
      rowCount: 1,
      fileSha256: fileHash(csv),
      undoneAt: null,
    });
    return id;
  };
  const rows = async () => [
    ...(await db`
    select id, import_batch_id as batch, removed_at is not null as removed
    from transactions where space_id=${owner.spaceId} order by removed desc`),
  ];
  const first = await load();
  const before = await rows();
  expect(before).toEqual([{ id: expect.any(String), batch: first, removed: false }]);
  expect(refusalOf(await call("imports.create", statement(accountId)))).toEqual({
    code: "CONFLICT",
    reason: "file_already_imported",
  });
  expect(await rows()).toEqual(before);
  expect(await db`select id from import_batches where space_id=${owner.spaceId}`).toHaveLength(1);
  const undone = IMPORT_UNDONE.parse(
    dataOf(
      await doors.confirmed("rest", {
        procedure: "imports.undo",
        input: { id: first },
        bearer: owner.jwt,
        requestId: crypto.randomUUID(),
      }),
    ),
  );
  expect(undone.softDeletedIds).toEqual(before.map(({ id }) => id));
  const second = await load();
  expect(second).not.toBe(first);
  expect(await rows()).toEqual([
    { id: before[0]?.id, batch: first, removed: true },
    { id: expect.any(String), batch: second, removed: false },
  ]);
});
