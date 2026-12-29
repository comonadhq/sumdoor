import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";

import { createLruCache } from "@sumdoor/cache";
import type { Database } from "@sumdoor/db";
import {
  accounts,
  activities,
  categories,
  importBatches,
  merchantAliases,
  merchants,
  spaceMerchantOverrides,
  spaces,
  transactions,
} from "@sumdoor/db/schema";
import type { FlowType } from "@sumdoor/db/vocabularies";
import { enrichmentScope } from "@sumdoor/jobs";
import { type ExtractionProvider, fakeProvider, goldenSchema } from "@sumdoor/llm";
import { and, asc, eq, inArray, isNull } from "drizzle-orm";

import golden from "../../../../../../packages/merchants/goldens/model.json";
import {
  dataOf,
  DOORS,
  type FourDoors,
  openFourDoors,
  type Person,
} from "../../../__tests__/four-doors";
import {
  contextFor,
  loginAs,
  type MintedUser,
  mintUser,
  openDatabase,
  spaceIdOf,
  userPrincipal,
} from "../../../__tests__/harness";
import { asService } from "../../../api/roles";
import type { Transaction } from "../../../trpc/context";
import { merchantsRouter } from "../../../trpc/routers/merchants";
import { dispatchConsumers, type DomainEvent } from "../../emission";
import {
  createGuardedExplicitContext,
  createRecordedTransaction,
  type JobLogEntry,
} from "../../jobs/context";
import { callInline, jobDispatcherOf } from "../../jobs/dispatcher-of";
import { runInline, runTrigger } from "../../jobs/enrichment";
import { writeMerchantPatches } from "../../ledger/merchant-patches";
import { enrich } from "../enrich";
import { enrichmentProvider } from "../env";
import { type ModelCache, modelNames } from "../model";
import { candidateResult } from "../read-contracts";

let api: Database, admin: Database, jobs: Database, user: MintedUser, spaceId: string;
let doors: FourDoors, owner: Person;
const accountId = crypto.randomUUID();

beforeAll(async () => {
  api = openDatabase();
  admin = openDatabase(loginAs("postgres", "postgres"));
  jobs = openDatabase(loginAs("sumdoor_jobs", "sumdoor_jobs"));
  doors = await openFourDoors(api);
  owner = await doors.mintPerson("enrich", { homeCountry: "IE", baseCurrency: "GBP" });
  ({ user, spaceId } = owner);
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
  await doors?.close();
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
      triggerChildrenAndWait: jobDispatcherOf(api).triggerChildrenAndWait,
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

test.each(DOORS)(
  "Category updates and undo commit the Flow type and actor through %s",
  async (door) => {
    const bearer =
      door === "trpc"
        ? owner.jwt
        : await doors.mintKey(owner, ["categories.write", "notifications.write"]);
    const categoryId = crypto.randomUUID();
    const id = crypto.randomUUID();
    await admin.insert(categories).values({
      id: categoryId,
      spaceId,
      name: `Daily ${door}`,
      slug: categoryId,
      flowTypeDefault: "discretionary_irregular",
    });
    await admin.insert(transactions).values({
      ...fixture("Dunes"),
      id,
      categoryId,
      merchantSource: "descriptor",
      flowType: "discretionary_irregular",
    });
    const checkChange = async (
      procedure: string,
      input: Record<string, string>,
      flowType: FlowType,
    ) => {
      const requestId = crypto.randomUUID();
      dataOf(await doors.confirmed(door, { procedure, bearer, input, requestId }));
      const [row] = await admin
        .select({ flowType: transactions.flowType })
        .from(transactions)
        .where(eq(transactions.id, id));
      const events = await admin
        .select()
        .from(activities)
        .where(and(eq(activities.spaceId, spaceId), eq(activities.correlationId, requestId)));
      expect(row?.flowType).toBe(flowType);
      const enriched = events.filter((e) => e.type === "transactions_enriched");
      expect(enriched[0]?.dedupKey).toContain(`${categoryId}:${requestId}:`);
      expect(enriched[0]?.dedupKey).not.toContain("%3A");
      expect(enriched).toMatchObject([
        {
          actorKind: door === "trpc" ? "user" : "agent",
          actorId: user.id,
          door,
          payload: { transactionIds: [id], resolved: [{ id, flowType }] },
        },
      ]);
      return events.find((e) => e.type === "category_updated");
    };
    const update = await checkChange(
      "categories.update",
      { id: categoryId, flowTypeDefault: "essential_regular" },
      "essential_regular",
    );
    if (!update) throw new Error("missing Category Activity");
    await checkChange("activities.undo", { id: update.id }, "discretionary_irregular");
  },
);

test("[control:B18-FLOW] I5_locked_fields_survive a Category default change on processed rows", async () => {
  const categoryId = crypto.randomUUID();
  await admin.insert(categories).values({
    id: categoryId,
    spaceId,
    name: "Test daily",
    slug: categoryId,
    flowTypeDefault: "discretionary_irregular",
  });
  const ids = [crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
  await admin.insert(transactions).values(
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

test("[control:B18-MAPPING] a late Provider hint selects its Category when the Merchant has no default", async () => {
  const [taxes] = await admin
    .select({ id: categories.id })
    .from(categories)
    .where(and(isNull(categories.spaceId), eq(categories.slug, "taxes")));
  if (!taxes) throw new Error("missing taxes Category");
  const { importBatchId, ids } = await batch(["Cedar"]);
  await admin
    .update(transactions)
    .set({ providerCategory: "GOVERNMENT_AND_NON_PROFIT_TAX_PAYMENT" })
    .where(inArray(transactions.id, ids));
  await enrich(spaceId, { importBatchId }, context(jobs).ctx, {
    write: writeMerchantPatches,
    provider: fakeProvider([]),
    cache: freshCache(),
  });
  expect(await audits(ids)).toMatchObject([
    { payload: { resolved: [{ categoryId: taxes.id, source: "descriptor" }] } },
  ]);
});

test("the seeded 1040-es hint matches a normalised IRS descriptor", async () => {
  const [tax] = await admin
    .select()
    .from(categories)
    .where(and(isNull(categories.spaceId), eq(categories.slug, "estimated-tax")));
  if (!tax?.parentId) throw new Error("missing estimated tax Category");
  expect(tax.payeeHints).toContain("1040-es");
  const transactionId = crypto.randomUUID();
  await admin.insert(transactions).values({
    ...fixture("IRS 1040-ES"),
    id: transactionId,
    manual: true,
    categoryId: tax.parentId,
  });
  await admin.update(spaces).set({ homeCountry: "US" }).where(eq(spaces.id, spaceId));
  try {
    await runInline({ spaceId, transactionId }, context().ctx);
    const [row] = await admin
      .select({ categoryId: transactions.categoryId })
      .from(transactions)
      .where(eq(transactions.id, transactionId));
    expect(row?.categoryId).toBe(tax.id);
  } finally {
    await admin.update(spaces).set({ homeCountry: "IE" }).where(eq(spaces.id, spaceId));
  }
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
        payeeHints: [id === child ? "  CoUnCiL  " : "branch"],
        countryCodes: [id === wrongMarket ? "DE" : "IE"],
        flowTypeDefault: "essential_regular" as const,
      })),
    );
    await admin.insert(merchants).values({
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

test("[control:B18-PRIVATE] a warm cache cannot cross a Space alias, override or rejected match", async () => {
  const second = await mintUser(`other-${crypto.randomUUID()}@sumdoor.localhost`);
  const other = await spaceIdOf(api, second.id);
  const foreign = crypto.randomUUID(),
    foreignAccount = crypto.randomUUID(),
    merchantId = crypto.randomUUID(),
    pending = crypto.randomUUID();
  const warmed = crypto.randomUUID(),
    ownerId = crypto.randomUUID(),
    similar = crypto.randomUUID();
  const pattern = "Faro Club";
  try {
    await admin.insert(accounts).values({
      id: foreignAccount,
      spaceId: other,
      currency: "GBP",
      name: "Synthetic",
      kind: "checking",
      classification: "asset",
      manual: true,
    });
    await admin.insert(merchants).values([
      {
        id: merchantId,
        canonicalName: "Fir Hardware",
        slug: merchantId,
        status: "approved",
        countryCodes: ["IE", "DE"],
      },
      { id: pending, canonicalName: pattern, slug: pending, status: "pending" },
    ]);
    const match = { merchantId, kind: "exact" as const, pattern, weight: 1 };
    await admin.insert(merchantAliases).values([
      { ...match, scope: "space", spaceId, provider: "manual" },
      { ...match, scope: "global", status: "rejected" },
      { ...match, scope: "global", merchantId: pending },
    ]);
    await admin
      .insert(spaceMerchantOverrides)
      .values({ spaceId, merchantId, displayName: "Private choice" });
    await admin.insert(transactions).values([
      { ...fixture(pattern), id: ownerId, manual: true },
      { ...fixture(pattern), id: foreign, manual: true, accountId: foreignAccount, spaceId: other },
      { ...fixture("Fir Hardware"), id: similar, manual: true },
    ]);
    const input = { spaceId, transactionIds: [ownerId] };
    const pool = candidateResult.parse(await callInline(api, "merchants.candidates", input));
    expect(pool.aliases.filter((a) => a.pattern === pattern)).toMatchObject([
      { merchantId, spaceId, scope: "space" },
    ]);
    expect(pool.merchants.map((m) => m.id)).not.toContain(pending);
    expect(await callInline(api, "merchants.candidates", { ...input, spaceId: other })).toEqual({
      merchants: [],
      aliases: [],
      trigrams: [],
    });
    for (const principal of [userPrincipal(user.id, spaceId), userPrincipal(second.id, other)]) {
      await expect(
        merchantsRouter.createCaller(contextFor(api, principal)).candidates(input),
      ).rejects.toMatchObject({ code: "UNAUTHORIZED" });
    }
    await expect(jobs.select({ id: merchants.id }).from(merchants).execute()).rejects.toMatchObject(
      { cause: { code: "42501" } },
    );
    const cache = freshCache();
    const provider: ExtractionProvider = {
      extract: async () => {
        throw new Error("private model miss");
      },
    };
    const { ctx } = context(jobs);
    await enrich(spaceId, { transactionId: ownerId }, ctx, {
      write: writeMerchantPatches,
      provider,
      cache,
    });
    await enrich(other, { transactionId: foreign }, ctx, {
      write: writeMerchantPatches,
      provider: fakeProvider([]),
      cache,
    });
    await admin.insert(transactions).values({ ...fixture(pattern), id: warmed, manual: true });
    const model = fakeProvider([
      goldenSchema.parse({
        request: {
          ...golden.request,
          parts: [{ type: "text", text: '[{"id":"r0","fragment":"faro club"}]' }],
        },
        answer: { rows: [{ id: "r0", name: "Shared candidate", confidence: 88 }] },
      }),
    ]);
    expect(
      (await modelNames(new Map([[foreign, pattern]]), model, cache, ctx.log)).get(foreign),
    ).toEqual({ name: "Shared candidate", confidence: 88 });
    await enrich(spaceId, { transactionId: warmed }, ctx, {
      write: writeMerchantPatches,
      provider,
      cache,
    });
    const [privateMatch] = await admin
      .select()
      .from(transactions)
      .where(eq(transactions.id, warmed));
    expect(privateMatch).toMatchObject({
      merchantId,
      merchantSource: "exact",
      displayName: "Private choice",
    });
    const source = { transactionId: similar };
    await runTrigger({ ...source, scope: enrichmentScope(other, source) }, ctx);
    expect(await audits([similar])).toEqual([]);
    await runTrigger({ ...source, scope: enrichmentScope(spaceId, source) }, ctx);
    const rows = await admin
      .select()
      .from(transactions)
      .where(inArray(transactions.id, [ownerId, foreign, similar]));
    expect(rows.find((r) => r.id === ownerId)).toMatchObject({
      merchantId,
      merchantSource: "exact",
      displayName: "Private choice",
      countryCode: null,
    });
    expect(rows.find((r) => r.id === foreign)).toMatchObject({
      merchantId: null,
      merchantSource: "descriptor",
      displayName: pattern,
    });
    expect(rows.find((r) => r.id === similar)).toMatchObject({
      merchantId,
      merchantSource: "trigram",
      merchantConfidence: 100,
      countryCode: null,
    });
  } finally {
    await second.drop();
    await admin.delete(transactions).where(inArray(transactions.id, [ownerId, similar, warmed]));
    await admin
      .delete(spaceMerchantOverrides)
      .where(eq(spaceMerchantOverrides.merchantId, merchantId));
    await admin
      .delete(merchantAliases)
      .where(inArray(merchantAliases.merchantId, [merchantId, pending]));
    await admin.delete(merchants).where(inArray(merchants.id, [merchantId, pending]));
  }
});

test("[control:B18-GATEWAY] both runtimes use the configured fast model and zero retention", async () => {
  const before = {
    AI_GATEWAY_API_KEY: process.env.AI_GATEWAY_API_KEY,
    SUMDOOR_MODEL_FAST: process.env.SUMDOOR_MODEL_FAST,
  };
  const model = "anthropic/claude-haiku-5.5";
  const first = crypto.randomUUID(),
    second = crypto.randomUUID();
  await admin.insert(transactions).values([
    { ...fixture("SQ *Escher Store #123"), manual: true, id: first },
    { ...fixture("SQ *Cotton Press #342"), manual: true, id: second },
  ]);
  const sent: { headers: Headers; body: string }[] = [];
  const network = spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(
      async (_url: unknown, init?: RequestInit) => {
        sent.push({ headers: new Headers(init?.headers), body: String(init?.body) });
        return Response.json({
          content: [
            { type: "text", text: '{"rows":[{"id":"r0","name":"Test Brand","confidence":70}]}' },
          ],
          finishReason: { unified: "stop", raw: "stop" },
          usage: { inputTokens: { total: 1 }, outputTokens: { total: 1 } },
          warnings: [],
        });
      },
      { preconnect: () => {} },
    ),
  );
  try {
    process.env.AI_GATEWAY_API_KEY = "synthetic";
    process.env.SUMDOOR_MODEL_FAST = model;
    await runInline({ spaceId, transactionId: first }, context().ctx);
    await runTrigger(
      { transactionId: second, scope: enrichmentScope(spaceId, { transactionId: second }) },
      context(jobs).ctx,
    );
    const defaults = [];
    for (const blank of ["", "   "]) {
      process.env.SUMDOOR_MODEL_FAST = blank;
      const found = await modelNames(
        new Map([[first, "Escher Store"]]),
        enrichmentProvider(),
        freshCache(),
        context().ctx.log,
      );
      defaults.push(found.get(first)?.name);
    }
    expect(defaults).toEqual(["Test Brand", "Test Brand"]);
    expect(sent).toHaveLength(4);
    for (const { headers, body } of sent) {
      expect(headers.get("ai-language-model-id")).toBe(model);
      expect(headers.get("authorization")).toBe("Bearer synthetic");
      expect(JSON.parse(body)).toMatchObject({
        providerOptions: { gateway: { zeroDataRetention: true } },
      });
      for (const forbidden of [
        "temperature",
        "SQ *",
        "@",
        "#123",
        "#342",
        user.id,
        spaceId,
        first,
        second,
      ])
        expect(body).not.toContain(forbidden);
    }
    expect(await audits([first, second])).toHaveLength(2);
  } finally {
    network.mockRestore();
    for (const [key, value] of Object.entries(before)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test("locked Merchant evidence keeps an existing Nice name", async () => {
  const transactionId = crypto.randomUUID();
  await admin.insert(transactions).values({
    ...fixture("SQ *UGLY BANK DESC #999"),
    id: transactionId,
    manual: true,
    displayName: "My Existing Nice Name",
    lockedFields: ["merchant_id"],
    merchantSource: null,
  });
  await runInline({ spaceId, transactionId }, context().ctx);
  const [row] = await admin.select().from(transactions).where(eq(transactions.id, transactionId));
  expect(row).toMatchObject({ displayName: "My Existing Nice Name", merchantSource: null });
});

test("modelNames rejects punctuation padding before caching a Nice name", async () => {
  const provider = fakeProvider([
    goldenSchema.parse({
      request: {
        ...golden.request,
        parts: [{ type: "text", text: '[{"id":"r0","fragment":"acme"}]' }],
      },
      answer: { rows: [{ id: "r0", name: "Acme" + "'".repeat(5000), confidence: 80 }] },
    }),
  ]);
  const cache = new Map<string, { name: string; confidence: number | null }>();
  const names = await modelNames(new Map([["row", "Acme"]]), provider, cache, context().ctx.log);
  expect([names.size, cache.size]).toEqual([0, 0]);
});
