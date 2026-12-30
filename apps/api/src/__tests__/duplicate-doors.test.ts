import { afterAll, beforeAll, expect, test } from "bun:test";

import { z } from "zod";

import { openRecomputeStores } from "../services/ledger/__tests__/recompute-commits";
import { mintAccount } from "../services/ledger/__tests__/snapshot-fixture";
import { importPath, removeImports } from "../services/ledger/import-storage";
import { dataOf, DOORS, type FourDoors, openFourDoors, type Person, refusalOf } from "./four-doors";
import { openDatabase } from "./harness";

const api = openDatabase();
const stores = openRecomputeStores(4);
const db = stores.owner.$client;
const home = { homeCountry: "DE", baseCurrency: "EUR" };
let doors: FourDoors;
let owner: Person;
let other: Person;
let accountId: string;
let readOnly: string;
let foreign: string;
const paths: string[] = [];

beforeAll(async () => {
  doors = await openFourDoors(api);
  owner = await doors.mintPerson("statement", home);
  other = await doors.mintPerson("foreign-statement", home);
  readOnly = await doors.mintKey(owner, ["transactions.read"]);
  foreign = await doors.mintKey(other, ["transactions.read", "transactions.write"]);
  accountId = await mintAccount(stores.owner, owner.spaceId, "EUR");
});
afterAll(async () => {
  try {
    await removeImports(paths);
    await owner?.user.drop();
    await other?.user.drop();
  } finally {
    await doors?.close();
    await stores.close();
    await api.$client.end();
  }
});

async function create(rows: string[]) {
  const reply = await doors.call("rest", {
    procedure: "imports.create",
    bearer: owner.jwt,
    input: {
      mapping: { date: "Day", description: "Memo", amount: "Amount", currency: "Unit" },
      targets: [{ accountId, currency: "EUR" }],
      signage: "outflow_negative",
      file: Buffer.from(["Day,Memo,Amount,Unit", ...rows].join("\n")).toString("base64"),
    },
  });
  const [batch] = z
    .object({ batches: z.array(z.object({ id: z.guid(), preview: z.unknown() })) })
    .parse(dataOf(reply)).batches;
  if (!batch) throw new Error("Missing batch");
  paths.push(importPath(owner.spaceId, batch.id));
  return batch;
}

const counts = () => db`select
  (select count(*)::int from transactions where space_id=${owner.spaceId}) as rows,
  (select count(*)::int from activities where space_id=${owner.spaceId}) as activities,
  (select count(*)::int from duplicate_candidates where space_id=${owner.spaceId}) as candidates`;

test("[control:B21-PREVIEW] four Doors return the same statement evidence without writes", async () => {
  const exact = crypto.randomUUID();
  const fuzzy = crypto.randomUUID();
  await db`insert into transactions (id,space_id,account_id,currency,amount_minor,status,booked_date,authorized_date,raw_description)
    values (${exact},${owner.spaceId},${accountId},'EUR',-100,'posted','2026-10-23','2026-10-12','AB'),
           (${fuzzy},${owner.spaceId},${accountId},'EUR',-200,'posted','2026-10-29','2026-10-25','AB X')`;
  const otherAccount = await mintAccount(stores.owner, owner.spaceId, "EUR");
  await db`insert into transactions (space_id,account_id,currency,amount_minor,status,booked_date,raw_description)
    values (${owner.spaceId},${otherAccount},'EUR',-100,'posted','2026-10-26','AB')`;
  const { id, preview } = await create([
    "2026-10-26,AB,-1.00,EUR",
    "2026-10-26,AB,-2.00,EUR",
    "2026-10-27,AB,-1.00,EUR",
    "2026-10-25,AB,-2.00,EUR",
    "2026-10-26,AB,1.00,EUR",
  ]);
  const before = await counts();
  expect(before[0]).toMatchObject({ rows: 3, candidates: 0 });
  expect(preview).toMatchObject({
    data: {
      duplicateCount: 0,
      overlaps: [
        {
          line: 2,
          accountId,
          transactionId: exact,
          tier: 4,
          score: 1,
          evidence: { sameAmount: true, daysApart: 3, descriptorSimilarity: 1 },
        },
        {
          line: 3,
          accountId,
          transactionId: fuzzy,
          tier: 5,
          score: 0.6,
          evidence: { sameAmount: true, daysApart: 3, descriptorSimilarity: 0.6 },
        },
      ],
    },
  });
  for (const door of DOORS) {
    const call = (bearer: string, procedure = "imports.preview", batchId = id) =>
      doors.call(door, { procedure, bearer, input: { id: batchId } });
    expect(dataOf(await call(readOnly))).toEqual(preview);
    expect(refusalOf(await call(readOnly, "imports.confirm"))).toEqual({
      code: "SCOPE_REQUIRED",
      requiredScope: "transactions.write",
    });
    for (const batchId of [id, crypto.randomUUID()])
      expect(refusalOf(await call(foreign, "imports.preview", batchId))).toEqual({
        code: "FORBIDDEN",
      });
  }
  expect(await counts()).toEqual(before);
});

test("[control:B21-CONFIRM] a committed load uses the current evidence and sends no history notice", async () => {
  const oldId = crypto.randomUUID();
  const changedId = crypto.randomUUID();
  const amountId = crypto.randomUUID();
  await db`insert into transactions (id,space_id,account_id,currency,amount_minor,status,booked_date,raw_description)
  values (${oldId},${owner.spaceId},${accountId},'EUR',-300,'posted','2026-10-21','AB'),
         (${changedId},${owner.spaceId},${accountId},'EUR',-400,'posted','2026-10-20','AB'),
         (${amountId},${owner.spaceId},${accountId},'EUR',-500,'posted','2026-10-17','CD')`;
  const { id, preview } = await create([
    "2026-10-21,AB,-3.00,EUR",
    "2026-10-22,AB,-4.00,EUR",
    "2026-10-18,CD,-5.00,EUR",
  ]);
  expect(preview).toMatchObject({
    data: {
      overlaps: [
        { line: 2, transactionId: oldId, tier: 4, score: 1 },
        { line: 3, transactionId: changedId, tier: 4, score: 1 },
        { line: 4, transactionId: amountId, tier: 4, score: 1 },
      ],
    },
  });
  await db`update transactions set raw_description='AB X' where id=${changedId}`;
  await db`update transactions set amount_minor=-501 where id=${amountId}`;
  const reply = await doors.call("cli", {
    procedure: "imports.confirm",
    bearer: owner.jwt,
    input: { id },
  });
  expect(dataOf(reply)).toEqual({ id });
  for (const door of DOORS) {
    const page = dataOf(
      await doors.call(door, { procedure: "duplicates.find", bearer: readOnly, input: {} }),
    );
    expect(page).toMatchObject({
      summary: { total: 2 },
      items: expect.arrayContaining([
        expect.objectContaining({
          tier: 4,
          evidence: { sameAmount: true, daysApart: 0, descriptorSimilarity: 1 },
        }),
        expect.objectContaining({
          tier: 5,
          evidence: { sameAmount: true, daysApart: 2, descriptorSimilarity: 0.6 },
        }),
      ]),
    });
  }
  const pairs =
    await db`select c.tier,c.score,c.evidence,c.status, t.import_batch_id from duplicate_candidates c
    join transactions t on t.space_id=c.space_id and t.id in (c.a_id,c.b_id)
    where c.space_id=${owner.spaceId} and t.import_batch_id=${id} order by tier`;
  expect([...pairs]).toEqual([
    {
      tier: 4,
      score: 1,
      status: "open",
      import_batch_id: id,
      evidence: { sameAmount: true, daysApart: 0, descriptorSimilarity: 1 },
    },
    {
      tier: 5,
      score: 0.6,
      status: "open",
      import_batch_id: id,
      evidence: { sameAmount: true, daysApart: 2, descriptorSimilarity: 0.6 },
    },
  ]);
  expect(
    await db`select type from activities where space_id=${owner.spaceId} and type in ('duplicate_found','transaction_needs_review')`,
  ).toHaveLength(0);
  expect(
    await db`select id from activities where space_id=${owner.spaceId} and type='import_completed' and payload->>'importBatchId'=${id}`,
  ).toHaveLength(1);
}, 15000);
