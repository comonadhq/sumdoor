import { afterAll, beforeAll, expect, test } from "bun:test";

import { createLruCache } from "@sumdoor/cache";
import type { Database } from "@sumdoor/db";
import { accounts, activities, importBatches, transactions } from "@sumdoor/db/schema";
import { type ExtractionProvider, fakeProvider, goldenSchema } from "@sumdoor/llm";
import { and, asc, eq, inArray } from "drizzle-orm";

import golden from "../../../../../../packages/merchants/goldens/model.json";
import {
  loginAs,
  type MintedUser,
  mintUser,
  openDatabase,
  spaceIdOf,
} from "../../../__tests__/harness";
import { asService } from "../../../api/roles";
import type { Transaction } from "../../../trpc/context";
import {
  createGuardedExplicitContext,
  createRecordedTransaction,
  type JobLogEntry,
} from "../../jobs/context";
import { callInline } from "../../jobs/dispatcher-of";
import { writeMerchantPatches } from "../../ledger/merchant-patches";
import { enrich } from "../enrich";
import { type ModelCache, modelNames } from "../model";

let api: Database, admin: Database, jobs: Database, user: MintedUser, spaceId: string;
const accountId = crypto.randomUUID();

beforeAll(async () => {
  api = openDatabase();
  admin = openDatabase(loginAs("postgres", "postgres"));
  jobs = openDatabase(loginAs("sumdoor_jobs", "sumdoor_jobs"));
  user = await mintUser(`enrich-${crypto.randomUUID()}@sumdoor.localhost`);
  spaceId = await spaceIdOf(api, user.id);
  await admin
    .insert(accounts)
    .values({
      spaceId,
      id: accountId,
      name: "Synthetic",
      kind: "checking",
      classification: "asset",
      currency: "GBP",
      manual: true,
    });
});

afterAll(async () => {
  await user?.drop();
  await admin?.$client.end();
  await jobs?.$client.end();
  await api?.$client.end();
});

function fixture(rawDescription: string) {
  return {
    accountId,
    spaceId,
    currency: "GBP",
    status: "posted" as const,
    bookedDate: "2026-11-30",
    amountMinor: -100,
    rawDescription,
  };
}

async function batch(descriptions: string[]) {
  const importBatchId = crypto.randomUUID();
  await admin
    .insert(importBatches)
    .values({
      spaceId,
      accountId,
      id: importBatchId,
      source: "csv",
      fileSha256: "1".repeat(64),
      status: "completed",
      signage: "outflow_negative",
    });
  const ids = descriptions.map(() => crypto.randomUUID()).sort();
  await admin
    .insert(transactions)
    .values(descriptions.map((text, i) => ({ ...fixture(text), id: ids[i], importBatchId })));
  return { importBatchId, ids };
}

function freshCache(): ModelCache {
  return createLruCache({ max: 20, ttlMs: 60000 });
}

function context(database = api) {
  const logs: JobLogEntry[] = [];
  const correlationId = crypto.randomUUID();
  let inTransaction = false;
  const unused = async () => {
    throw new Error("unexpected task");
  };
  const ctx = createGuardedExplicitContext({
    correlationId,
    signal: new AbortController().signal,
    triggerTask: unused,
    triggerChildrenAndWait: unused,
    log: { info: (line) => logs.push(line), error: (line) => logs.push(line) },
    callApi: (procedure, input) => callInline(api, procedure, input),
    runTransaction: createRecordedTransaction<Transaction>({
      correlationId,
      transact: async (work) => {
        inTransaction = true;
        try {
          return await (database === api
            ? asService(api, "read write", work)
            : database.transaction(work));
        } finally {
          inTransaction = false;
        }
      },
    }),
  });
  return { ctx, logs, inTransaction: () => inTransaction };
}

async function audits(ids: string[]) {
  const rows = await admin
    .select()
    .from(activities)
    .where(and(eq(activities.spaceId, spaceId), eq(activities.type, "transactions_enriched")));
  return rows.filter((r) => ids.some((id) => r.dedupKey.includes(id)));
}

test("[control:B18-ANSWERS] one fast extraction assigns unique answers by ID and ends every wait", async () => {
  const { importBatchId, ids } = await batch([
    "SQ *Juniper Works #123",
    "Paperwheel",
    "Oat Field",
    "Red Kite",
  ]);
  const { ctx, logs, inTransaction } = context(jobs);
  const fake = fakeProvider([goldenSchema.parse(golden)]);
  let calls = 0;
  const provider: ExtractionProvider = {
    extract: async (call) => {
      expect(inTransaction()).toBe(false);
      expect(call.role).toBe("fast");
      expect(call.request).toEqual(goldenSchema.parse(golden).request);
      calls++;
      return fake.extract(call);
    },
  };
  const cache = freshCache();
  for (const current of [cache, cache, freshCache()]) {
    await enrich(spaceId, { importBatchId }, ctx, {
      write: writeMerchantPatches,
      provider,
      cache: current,
    });
  }
  expect(calls).toBe(1);
  expect(logs).toEqual([{ event: "enrichment.answer_mismatch", ids: { unmatched: ["r1", "r2"] } }]);
  const rows = await admin
    .select()
    .from(transactions)
    .where(inArray(transactions.id, ids))
    .orderBy(asc(transactions.id));
  expect(
    rows.map((r) => [r.displayName, r.merchantId, r.merchantSource, r.merchantConfidence]),
  ).toEqual([
    ["Juniper", null, "model", 92],
    ["Paperwheel", null, "descriptor", null],
    ["Oat Field", null, "descriptor", null],
    ["Kite Books", null, "model", 83],
  ]);
  const events = await audits(ids);
  expect(events).toMatchObject([
    {
      band: "audit",
      door: "job",
      undo: null,
      payload: { transactionIds: ids, count: 4, unresolvedCount: 4 },
    },
  ]);
  const reused = await modelNames(
    new Map([["another", "Juniper Works"]]),
    fakeProvider([]),
    cache,
    ctx.log,
  );
  expect(reused.get("another")).toEqual({ name: "Juniper", confidence: 92 });
});

test("[control:B18-MINIMISE] unsafe fragments never enter a request or the cache", async () => {
  const { ctx } = context();
  const unsafe = new Map([
    ["row", "customer@example.invalid"],
    ["row2", spaceId],
    ["row3", user.id],
    ["row4", "Ref 123457"],
  ]);
  const provider: ExtractionProvider = {
    extract: async () => {
      throw new Error("private fragment");
    },
  };
  expect(await modelNames(unsafe, provider, freshCache(), ctx.log)).toEqual(new Map());
});

test("[control:B18-AUDIT] an audit failure rolls the patch back and retry commits exactly once", async () => {
  const { importBatchId, ids } = await batch(["Birch Mill"]);
  const { ctx } = context();
  const run = () =>
    enrich(spaceId, { importBatchId }, ctx, {
      write: writeMerchantPatches,
      provider: fakeProvider([]),
      cache: freshCache(),
    });
  await expect(
    enrich(
      spaceId,
      { importBatchId },
      {
        ...ctx,
        withTransaction: (work) =>
          ctx.withTransaction((db, record) =>
            work(db, (space, events) => {
              record(space, events);
              throw new Error("audit failure");
            }),
          ),
      },
      { write: writeMerchantPatches, provider: fakeProvider([]) },
    ),
  ).rejects.toThrow("audit failure");
  expect(await audits(ids)).toEqual([]);
  await run();
  await run();
  expect(await audits(ids)).toMatchObject([
    { payload: { count: 1, resolved: [{ source: "descriptor", confidence: null }] } },
  ]);
});
