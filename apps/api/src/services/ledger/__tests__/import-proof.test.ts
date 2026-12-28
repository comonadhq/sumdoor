import { afterAll, afterEach, beforeAll, beforeEach, expect, spyOn, test } from "bun:test";
import { join } from "node:path";

import { csvBatch, listTransactionPresets } from "@sumdoor/db/queries/imports";
import { transactions } from "@sumdoor/db/schema";
import { eq } from "drizzle-orm";
import { z } from "zod";

import {
  dataOf,
  type FourDoors,
  openFourDoors,
  type Person,
  refusalOf,
} from "../../../__tests__/four-doors";
import { openDatabase, withPinnedDay } from "../../../__tests__/harness";
import { INLINE_BODIES } from "../../jobs/inline-bodies";
import { CREATED, fileHash, IMPORT_ROW, IMPORT_UNDONE, PROPOSAL } from "../import-contract";
import { downloadImport, removeImports } from "../import-storage";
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

test("imports.create stores the CSV in vault at import_batches.file_path", async () => {
  const accountId = await mintAccount(stores.owner, owner.spaceId, "EUR");
  const batch = await csvBatch(stores.owner, await createStatement(accountId));
  if (!batch?.filePath) throw Error("Missing CSV path");
  expect(await objects()).toEqual([batch.filePath]);
  expect(await downloadImport(batch)).toEqual(csv);
});

const goldens = join(import.meta.dir, "../../../../../../packages/import/goldens");
const skippedByPreset = {
  "amex-uk": 0,
  barclays: 0,
  chase: 0,
  monzo: 0,
  n26: 0,
  revolut: 2,
  starling: 0,
  wise: 0,
};

function checkFixtures(presets: readonly { slug: string }[]) {
  for (const { slug } of presets) {
    if (!Object.hasOwn(skippedByPreset, slug)) throw Error("Missing round-trip fixture: " + slug);
  }
}

test("[control:B11-FIXTURES] a transactions preset without a round-trip fixture fails coverage", async () => {
  const presets = await listTransactionPresets(stores.owner);
  checkFixtures(presets);
  expect(() => checkFixtures([...presets, { slug: "uncovered" }])).toThrow(
    "Missing round-trip fixture: uncovered",
  );
});

async function loadedRows(id: string) {
  return stores.owner
    .select({
      bookedDate: transactions.bookedDate,
      description: transactions.rawDescription,
      counterparty: transactions.counterpartyName,
      amountMinor: transactions.amountMinor,
      currency: transactions.currency,
      originalAmountMinor: transactions.originalAmountMinor,
      originalCurrency: transactions.originalCurrency,
    })
    .from(transactions)
    .where(eq(transactions.importBatchId, id));
}

function ordered(rows: Awaited<ReturnType<typeof loadedRows>>) {
  return [...rows].sort((left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right)));
}

async function roundTrip(slug: string, skipped: number) {
  const file = Buffer.from(await Bun.file(join(goldens, slug + ".csv")).bytes()).toString("base64");
  const golden = IMPORT_ROW.array().parse(
    await Bun.file(join(goldens, slug + ".rows.json")).json(),
  );
  const proposal = PROPOSAL.parse(dataOf(await call("imports.proposeMapping", { file })));
  if (proposal.state !== "ready" || !proposal.data.mapping) throw Error("Missing preset " + slug);
  expect(proposal.data.source).toBe(slug);
  const targets = [];
  for (const currency of new Set(golden.map((row) => row.currency))) {
    targets.push({ currency, accountId: await mintAccount(stores.owner, owner.spaceId, currency) });
  }
  const input = { file, mapping: proposal.data.mapping, targets };
  const { batches } = CREATED.parse(dataOf(await call("imports.create", input)));
  expect(batches.map(({ currency, accountId }) => ({ currency, accountId }))).toEqual(targets);
  for (const { id, currency, accountId } of batches) {
    const expected = golden
      .filter((row) => row.currency === currency)
      .map(({ line: _line, ...row }) => ({
        ...row,
        originalAmountMinor: row.originalAmountMinor ?? null,
        originalCurrency: row.originalCurrency ?? null,
      }));
    const enrich = spyOn(INLINE_BODIES["ledger.enrich"], "run").mockResolvedValue(undefined);
    const job = spyOn(INLINE_BODIES["ledger.import_csv"], "run");
    try {
      expect(dataOf(await call("imports.confirm", { id }))).toEqual({ id });
      expect(job).toHaveBeenCalledTimes(1);
      expect(await job.mock.results[0]?.value).toEqual({
        imported: expected.length,
        skipped: skipped + golden.length - expected.length,
        invalid: 0,
      });
    } finally {
      job.mockRestore();
      enrich.mockRestore();
    }
    expect(await csvBatch(stores.owner, id)).toMatchObject({
      accountId,
      status: "completed",
      rowCount: expected.length,
      invalidRows: [],
      mapping: { preset: slug },
    });
    expect(ordered(await loadedRows(id))).toEqual(ordered(expected));
  }
}

for (const [slug, skipped] of Object.entries(skippedByPreset)) {
  test(`imports.confirm loads the ${slug} CSV into its golden Transactions`, async () => {
    await withPinnedDay("2026-12-28", () => roundTrip(slug, skipped));
  }, 30000);
}
