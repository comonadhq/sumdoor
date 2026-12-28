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
  await admin.insert(accounts).values({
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
  await admin.insert(importBatches).values({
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

import { categories, merchantAliases, merchants, spaces } from "@sumdoor/db/schema";
import { enrichmentScope } from "@sumdoor/jobs";

import { dispatchConsumers, type DomainEvent } from "../../emission";
import { jobDispatcherOf } from "../../jobs/dispatcher-of";
import { runInline, runTrigger } from "../../jobs/enrichment";

async function dispatch(event: DomainEvent) {
  const result = await dispatchConsumers(
    { door: "job", actorKind: "system", spaceId, correlationId: crypto.randomUUID() },
    [event],
    {
      transact: (work) => asService(api, "read write", work),
      log: context().ctx.log,
      triggerChildrenAndWait: jobDispatcherOf(api).triggerChildrenAndWait,
    },
  );
  expect(result).toEqual([]);
}

test("[control:B18-SOURCES] both manual forms and a one-row Import use their own scalar source", async () => {
  const { ids, importBatchId } = await batch(["Briar Press"]);
  const transactionId = crypto.randomUUID(),
    single = crypto.randomUUID();
  await admin
    .insert(transactions)
    .values([transactionId, single].map((id) => ({ ...fixture("Meadow"), manual: true, id })));
  const eventsToPost: { key: string; payload: DomainEvent["payload"] }[] = [
    { key: transactionId, payload: { transactionId } },
    { key: single, payload: { postedIds: [single] } },
    { key: importBatchId, payload: { postedIds: ids, importBatchId } },
  ];
  for (const event of eventsToPost) {
    await dispatch({ event: "transaction.posted", keyParts: [event.key], payload: event.payload });
    await dispatch({ event: "transaction.posted", keyParts: [event.key], payload: event.payload });
    const events = await audits([event.key]);
    expect(events).toHaveLength(1);
    expect(events[0]?.dedupKey.split(":")[0]).toBe(event.key);
  }
});

test("[control:B18-PAGES] 51 Import rows use two requests and one Activity per changed page", async () => {
  const { importBatchId, ids } = await batch(Array.from({ length: 51 }, () => "Brook Cafe"));
  const pages: number[] = [];
  const provider: ExtractionProvider = {
    extract: async ({ request }) => {
      const part = request.parts[0];
      if (part?.type !== "text") throw new Error("missing rows");
      pages.push(part.text.match(/"fragment"/g)?.length ?? 0);
      return { ok: false, refusal: "unavailable" };
    },
  };
  const { ctx } = context();
  await enrich(spaceId, { importBatchId }, ctx, {
    write: writeMerchantPatches,
    provider,
    cache: freshCache(),
  });
  expect(pages).toEqual([50, 1]);
  const events = await audits(ids);
  expect(events).toHaveLength(2);
  expect(new Set(events.map((e) => e.dedupKey)).size).toBe(2);
  expect(
    await admin
      .selectDistinct({ source: transactions.merchantSource })
      .from(transactions)
      .where(inArray(transactions.id, ids)),
  ).toEqual([{ source: "descriptor" }]);
});

test("[control:B18-SWITCH] the off switch stops both runtimes before any read", async () => {
  const previous = process.env.SUMDOOR_ENRICHMENT_ENABLED;
  const transactionId = crypto.randomUUID();
  const { ctx } = context();
  let reads = 0;
  const fail = async () => {
    reads++;
    throw new Error("read");
  };
  const stopped = { ...ctx, withTransaction: fail, callApi: fail };
  try {
    process.env.SUMDOOR_ENRICHMENT_ENABLED = "false";
    await expect(runInline({ spaceId, transactionId }, stopped)).rejects.toThrow("not_enabled");
    await runTrigger(
      { transactionId, scope: enrichmentScope(spaceId, { transactionId }) },
      stopped,
    );
    expect(reads).toBe(0);
  } finally {
    if (previous === undefined) delete process.env.SUMDOOR_ENRICHMENT_ENABLED;
    else process.env.SUMDOOR_ENRICHMENT_ENABLED = previous;
  }
});

test("[control:B18-FLOW] I5_locked_fields_survive a Category default change on processed rows", async () => {
  const categoryId = crypto.randomUUID();
  await admin
    .insert(categories)
    .values({
      id: categoryId,
      spaceId,
      name: "Test daily",
      slug: categoryId,
      flowTypeDefault: "discretionary_irregular",
    });
  const ids = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
  await admin
    .insert(transactions)
    .values(
      ids.map((id, index) => ({
        ...fixture("Dunes"),
        id,
        categoryId,
        merchantSource: "descriptor" as const,
        flowType: index === 1 ? ("refund" as const) : ("discretionary_irregular" as const),
        flowTypeOverride: index === 1 ? ("refund" as const) : null,
        lockedFields: index === 2 ? ["flow_type"] : ["category_id"],
      })),
    );
  const change = async (fields: string[]) =>
    dispatch({
      event: "category.updated",
      keyParts: [categoryId],
      payload: { categoryId, fields },
    });
  await admin
    .update(categories)
    .set({ flowTypeDefault: "essential_regular" })
    .where(eq(categories.id, categoryId));
  await change(["name"]);
  expect(await audits(ids)).toEqual([]);
  await change(["flowTypeDefault"]);
  await change(["flowTypeDefault"]);
  const result = await admin.select().from(transactions).where(inArray(transactions.id, ids));
  expect(ids.map((id) => result.find((r) => r.id === id)?.flowType)).toEqual([
    "essential_regular",
    "refund",
    "discretionary_irregular",
  ]);
  expect(result.find((r) => r.id === ids[1])?.flowTypeOverride).toBe("refund");
  expect(await audits(ids)).toMatchObject([{ payload: { transactionIds: [ids[0]], count: 1 } }]);
});

test("[control:B18-COUNTRY] child hints stay under the parent for the home country and cannot replace a User choice", async () => {
  await admin.update(spaces).set({ homeCountry: "IE" }).where(eq(spaces.id, spaceId));
  const parent = crypto.randomUUID(),
    other = crypto.randomUUID(),
    child = crypto.randomUUID(),
    wrongMarket = crypto.randomUUID(),
    wrongParent = crypto.randomUUID();
  const label = { "en-GB": "Example" };
  await admin.insert(categories).values([
    { id: parent, slug: parent, labels: label },
    { id: other, slug: other, labels: label },
  ]);
  const merchantId = crypto.randomUUID();
  const { ids, importBatchId } = await batch([
    "AQ SERVICE",
    "AQ SERVICE",
    "AQ SERVICE",
    "AQ SERVICE",
  ]);
  try {
    await admin.insert(categories).values(
      [child, wrongMarket, wrongParent].map((id) => ({
        id,
        slug: id,
        labels: label,
        parentId: id === wrongParent ? other : parent,
        payeeHints: [id === child ? "CoUnCiL" : "branch"],
        countryCodes: [id === wrongMarket ? "DE" : "IE"],
        flowTypeDefault: "essential_regular" as const,
      })),
    );
    await admin
      .insert(merchants)
      .values({
        id: merchantId,
        slug: merchantId,
        status: "approved",
        countryCodes: ["IE"],
        canonicalName: "Aqua",
        defaultCategoryId: parent,
      });
    await admin
      .insert(merchantAliases)
      .values({ merchantId, pattern: "AQ SERVICE", kind: "exact", weight: 1, scope: "global" });
    const [first, second, third, fourth] = ids;
    if (!first || !second || !third || !fourth) throw new Error("missing rows");
    await admin
      .update(transactions)
      .set({
        counterpartyName: "local COUNCIL",
        countryCode: "GB",
        countrySource: "original_currency",
      })
      .where(eq(transactions.id, first));
    await admin
      .update(transactions)
      .set({
        counterpartyName: "branch",
        countryCode: "IE",
        countrySource: "provider_location",
        countryConfidence: 100,
      })
      .where(eq(transactions.id, second));
    await admin
      .update(transactions)
      .set({
        categoryId: other,
        lockedFields: ["category_id", "display_name", "country_confidence", "flow_type"],
        counterpartyName: "council",
        displayName: "My choice",
        flowType: "refund",
      })
      .where(eq(transactions.id, third));
    await admin
      .update(transactions)
      .set({ lockedFields: ["merchant_confidence"] })
      .where(eq(transactions.id, fourth));
    await runInline({ spaceId, importBatchId }, context().ctx);
    const rows = await admin
      .select()
      .from(transactions)
      .where(inArray(transactions.id, ids))
      .orderBy(asc(transactions.id));
    expect(rows).toMatchObject([
      {
        merchantId,
        merchantSource: "exact",
        merchantConfidence: 95,
        categoryId: child,
        flowType: "essential_regular",
        countryCode: "IE",
        countrySource: "merchant",
      },
      {
        merchantId,
        categoryId: parent,
        countrySource: "provider_location",
        countryConfidence: 100,
      },
      {
        merchantId,
        displayName: "My choice",
        categoryId: other,
        countryCode: null,
        flowType: "refund",
      },
      { merchantId: null, merchantSource: null, merchantConfidence: null },
    ]);
  } finally {
    await admin.delete(transactions).where(inArray(transactions.id, ids));
    await admin.delete(merchantAliases).where(eq(merchantAliases.merchantId, merchantId));
    await admin.delete(merchants).where(eq(merchants.id, merchantId));
    await admin
      .delete(categories)
      .where(inArray(categories.id, [child, wrongMarket, wrongParent, parent, other]));
  }
});
