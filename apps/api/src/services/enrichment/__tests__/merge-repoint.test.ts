import { afterAll, expect, test } from "bun:test";

import { createAccount } from "@sumdoor/db/queries/accounts";
import type { Db } from "@sumdoor/db/queries/db";
import { listRollups } from "@sumdoor/db/queries/rollups";
import {
  activities,
  duplicateCandidates,
  inboxItems,
  matchSuggestions,
  merchantAliases,
  merchants,
  merchantSubmissions,
  rules,
  spaceMerchantOverrides,
  transactions,
} from "@sumdoor/db/schema";
import { type ChildSpec, TASK_PAYLOADS } from "@sumdoor/jobs";
import { and, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";

import { type Answer, dataOf, openFourDoors } from "../../../__tests__/four-doors";
import {
  contextFor,
  loginAs,
  openDatabase,
  spaceIdOf,
  userPrincipal,
} from "../../../__tests__/harness";
import { withLocalTotpUser } from "../../../__tests__/local-totp";
import { rlsContextStatement } from "../../../api/roles";
import { router, superAdminProcedure } from "../../../trpc/init";
import { rulesRouter } from "../../../trpc/routers/rules";
import { ActivityConsumerFailureError, emit } from "../../emission";
import { createInlineExplicitContext } from "../../jobs/context";
import { callInline, jobDispatcherOf } from "../../jobs/dispatcher-of";
import { runMerge } from "../../jobs/enrichment";
import { insertInBase } from "../../ledger/__tests__/recompute-fixture";
import {
  insertRow,
  mintAccount,
  type MintedSpace,
  mintSpace,
} from "../../ledger/__tests__/snapshot-fixture";
import { confirmMerge, previewMerge } from "../../ledger/duplicates";
import { CREATED } from "../../ledger/import-contract";
import { importPath, removeImports } from "../../ledger/import-storage";
import { budgetRows, mergeTransactions } from "../../ledger/read-contracts";
import { merge } from "../../platform/merchants";
import { governance } from "../merchant-governance";
import { mergePreferenceSpaces, preferenceSpaces } from "../read-contracts";
import { RULE, RULE_PREVIEW_RESULT } from "../rule-contract";
import { createRule } from "../rules";

const api = openDatabase();
const admin = openDatabase(loginAs("postgres", "postgres"));
const jobs = jobDispatcherOf(api);
afterAll(async () => {
  await api.$client.end();
  await admin.$client.end();
});

const pair = () => ({ loserId: crypto.randomUUID(), winnerId: crypto.randomUUID() });

test("the merge task takes exactly two scalar IDs", () => {
  const payload = pair();
  const schema = TASK_PAYLOADS["merchants.apply_merge"];
  expect(schema.parse(payload)).toEqual(payload);
  for (const invalid of [
    { ...payload, spaceId: crypto.randomUUID() },
    { ...payload, locked: [] },
    { ...payload, winnerId: [payload.winnerId] },
    { loserId: payload.loserId },
    { ...payload, loserId: "private" },
  ])
    expect(schema.safeParse(invalid).success).toBe(false);
});

async function retireAndQueue(
  input: ReturnType<typeof pair>,
  beforeCommit?: (db: Db) => Promise<void>,
) {
  let spaceCount: number | string | undefined;
  await withLocalTotpUser("governance", async ({ id }) => {
    const spaceId = await spaceIdOf(api, id);
    const tasks: unknown[] = [];
    const caller = router({
      queue: superAdminProcedure("governance").mutation(async ({ ctx }) => {
        const result = await merge(
          {
            ...ctx,
            confirmation: { ...ctx.confirmation, confirm: () => {} },
            triggerAfterCommit: (task, payload) =>
              ctx.onAfterCommit(() => {
                tasks.push({ task, payload });
              }),
          },
          input,
          governance,
        );
        await beforeCommit?.(ctx.db);
        return result;
      }),
    }).createCaller(contextFor(api, { kind: "user", userId: id, spaceId, aal: "aal2" }));
    const counts = await caller.queue();
    spaceCount = counts.spaceCount;
    expect(tasks).toEqual([{ task: "merchants.apply_merge", payload: input }]);
  });
  return spaceCount;
}

async function payments(spaceId: string, merchantId: string, count: number) {
  const accountId = await mintAccount(admin, spaceId, "EUR");
  const ids = Array.from({ length: count }, () => crypto.randomUUID()).sort();
  const locked = ids.at(-1);
  if (!locked) throw new Error("Empty fixture");
  await admin.insert(transactions).values(
    ids.map((id) => ({
      id,
      spaceId,
      accountId,
      merchantId,
      merchantSource: "normalized" as const,
      merchantConfidence: 90,
      rawDescription: "Synthetic Orchard",
      lockedFields: id === locked ? ["merchant_id"] : [],
      bookedDate: "2026-10-30",
      amountMinor: -1000,
      currency: "EUR",
      status: "posted" as const,
    })),
  );
  return { locked, movable: ids.slice(0, -1) };
}

function approvedMerchant(id: string) {
  return { id, slug: id, canonicalName: "Synthetic Orchard", status: "approved" as const };
}

async function fixture(
  run: (
    input: ReturnType<typeof pair>,
    first: MintedSpace,
    second: MintedSpace,
    third: MintedSpace,
  ) => Promise<void>,
) {
  const input = pair();
  const first = await mintSpace(admin, "EUR");
  const second = await mintSpace(admin, "EUR");
  const third = await mintSpace(admin, "EUR");
  try {
    await admin.insert(merchants).values(Object.values(input).map(approvedMerchant));
    await run(input, first, second, third);
  } finally {
    await admin.execute(
      sql`delete from auth.users where id in (${first.userId},${second.userId},${third.userId})`,
    );
    await admin.delete(merchants).where(inArray(merchants.id, Object.values(input)));
  }
}

test("[control:B18-REPOINT] resume after 500 changes, isolate locks and replay without writes or events", async () => {
  await fixture(async (input, { spaceId }, { spaceId: other }) => {
    const { loserId, winnerId } = input;
    const { locked, movable } = await payments(spaceId, loserId, 502);
    const foreign = await payments(other, loserId, 1);
    const state = async () =>
      admin
        .select({
          id: transactions.id,
          merchantId: transactions.merchantId,
          version: sql<string>`xmin::text`,
        })
        .from(transactions)
        .where(inArray(transactions.spaceId, [spaceId, other]))
        .orderBy(transactions.id);
    const history = async () =>
      admin
        .select()
        .from(activities)
        .where(
          and(
            inArray(activities.spaceId, [spaceId, other]),
            inArray(activities.type, ["merchant_merged", "transactions_enriched"]),
          ),
        )
        .orderBy(activities.id);
    const initial = await state();
    await jobs.dispatchNow("merchants.apply_merge", input);
    expect(await state()).toEqual(initial);
    expect(await retireAndQueue(input)).toBe("fewer than 3");
    const reports = await history();
    expect(reports.map((r) => r.spaceId).sort()).toEqual([spaceId, other].sort());
    for (const report of reports) {
      expect(report).toMatchObject({
        type: "merchant_merged",
        actorKind: "platform",
        actorId: null,
        undo: null,
        dedupKey: loserId,
        payload: {
          ...input,
          skippedTransactionIds: [report.spaceId === spaceId ? locked : foreign.locked],
        },
      });
    }
    await jobs.dispatchNow("merchants.apply_merge", { loserId, winnerId: crypto.randomUUID() });
    expect(await state()).toEqual(initial);
    const stop = new AbortController();
    const ctx = createInlineExplicitContext({
      database: api,
      correlationId: crypto.randomUUID(),
      signal: stop.signal,
      log: { info: () => {}, error: () => {} },
      callApi: (procedure, payload) => callInline(api, procedure, payload),
      triggerTask: async () => {
        throw new Error("Unexpected task");
      },
      triggerChildrenAndWait: jobs.triggerChildrenAndWait,
    });
    await expect(
      runMerge(input, {
        ...ctx,
        withTransaction: async (work) => {
          const result = await ctx.withTransaction(work);
          if ((await history()).length > 2) stop.abort(new Error("Interrupted"));
          return result;
        },
      }),
    ).rejects.toThrow("Interrupted");
    const first = (await state()).filter((r) => r.merchantId === winnerId);
    expect(first.map((r) => r.id)).toEqual(movable.slice(0, 500));
    await jobs.dispatchNow("merchants.apply_merge", input);
    const final = await state();
    expect(final.filter((r) => r.merchantId === winnerId).slice(0, 500)).toEqual(first);
    expect(final.filter((r) => r.merchantId === loserId)).toEqual(
      initial.filter((r) => r.id === locked || r.id === foreign.locked),
    );
    const log = await history();
    expect(log.filter((a) => a.type === "merchant_merged")).toEqual(reports);
    const pages = log
      .filter((a) => a.type === "transactions_enriched")
      .map((a) => {
        expect(a.spaceId).toBe(spaceId);
        return z.object({ transactionIds: z.array(z.guid()) }).parse(a.payload).transactionIds;
      });
    expect(pages.map((ids) => ids.length).sort()).toEqual([1, 500]);
    expect(pages.flat().sort()).toEqual(movable);
    await jobs.dispatchNow("merchants.apply_merge", input);
    expect(await state()).toEqual(final);
    expect(await history()).toEqual(log);
  });
}, 60000);

test.each(["purchase", "refund"] as const)(
  "a Merchant merge preserves a refund when the %s has a locked Merchant",
  async (locked) => {
    await doorFixture(async (input, spaceId, call) => {
      const { loserId, winnerId } = input;
      const accountId = await mintAccount(admin, spaceId, "EUR");
      const account = { accountId, spaceId, currency: "EUR" };
      const merchant = {
        merchantId: loserId,
        merchantSource: "exact" as const,
        merchantConfidence: 100,
      };
      const purchaseDate = "2026-10-29";
      const purchase = await insertInBase(admin, account, {
        ...merchant,
        bookedDate: purchaseDate,
        amountMinor: -1000,
        lockedFields: locked === "purchase" ? ["merchant_id"] : [],
      });
      const refund = await insertInBase(admin, account, {
        ...merchant,
        bookedDate: "2026-10-30",
        amountMinor: 500,
        kind: "refund",
        flowType: "refund",
        fxRateDate: purchaseDate,
        lockedFields: locked === "refund" ? ["merchant_id"] : [],
      });
      const credit = () => budgetRows(admin, spaceId, { transactionIds: [refund] });
      const expected = [{ id: refund, kind: "refund", flowType: "refund", refundOfId: purchase }];
      expect(await credit()).toMatchObject(expected);
      await retireAndQueue(input);
      await jobs.dispatchNow("merchants.apply_merge", input);
      const rows = await merchantRows(spaceId);
      expect(rows.find((row) => row.id === purchase)).toMatchObject({
        merchantId: locked === "purchase" ? loserId : winnerId,
        lockedFields: locked === "purchase" ? ["merchant_id"] : [],
      });
      expect(rows.find((row) => row.id === refund)).toMatchObject({
        merchantId: locked === "refund" ? loserId : winnerId,
        lockedFields: locked === "refund" ? ["merchant_id"] : [],
      });
      expect(await credit()).toMatchObject(expected);
      const [snapshot] = await admin
        .select({ date: transactions.fxRateDate })
        .from(transactions)
        .where(eq(transactions.id, refund));
      expect(snapshot?.date).toBe(purchaseDate);
      dataOf(await call("transactions.exclude", { ids: [purchase], excluded: true }));
      expect(await credit()).toMatchObject([{ id: refund, kind: "standard", flowType: "income" }]);
    });
  },
  15000,
);

test("a refund can match a purchase locked to another loser of the same winner", async () => {
  await doorFixture(async (input, spaceId, call, otherId) => {
    const accountId = await mintAccount(admin, spaceId, "EUR");
    const account = { accountId, spaceId, currency: "EUR" };
    const locked = {
      merchantSource: "exact" as const,
      merchantConfidence: 100,
      lockedFields: ["merchant_id"],
    };
    const purchase = await insertInBase(admin, account, {
      ...locked,
      merchantId: otherId,
      bookedDate: "2026-10-29",
    });
    const refund = await insertInBase(admin, account, {
      ...locked,
      merchantId: input.loserId,
      amountMinor: 500,
      kind: "refund",
      flowType: "refund",
    });
    const credit = () => budgetRows(admin, spaceId, { transactionIds: [refund] });
    await retireAndQueue(input);
    expect((await credit())[0]?.refundOfId).toBeUndefined();
    await retireAndQueue({ loserId: otherId, winnerId: input.winnerId });
    expect(await credit()).toMatchObject([{ refundOfId: purchase }]);
    dataOf(await call("transactions.exclude", { ids: [purchase], excluded: true }));
    expect(await credit()).toMatchObject([{ kind: "standard", flowType: "income" }]);
  });
}, 15000);

test.each(["before paging", "during the first page", "during the last page"] as const)(
  "merge keeps the current winner name after a rename %s",
  async (timing) => {
    await fixture(async (input, first, second) => {
      const { loserId, winnerId } = input;
      const spaces = [first.spaceId, second.spaceId];
      for (const spaceId of spaces) await payments(spaceId, loserId, 2);
      if (timing === "during the last page")
        await admin.insert(spaceMerchantOverrides).values(
          spaces.map((spaceId) => ({
            spaceId,
            merchantId: winnerId,
            logoPath: spaceId + "/merchant-logos/" + winnerId + ".webp",
          })),
        );
      await retireAndQueue(input);
      const canonicalName = "Renamed Orchard";
      const rename = Promise.withResolvers<void>();
      const renamed = rename.promise.then(async () => {
        await admin.update(merchants).set({ canonicalName }).where(eq(merchants.id, winnerId));
        await jobs.dispatchNow("merchants.re_resolve", { merchantId: winnerId });
      });
      const repairs: unknown[] = [];
      const ctx = createInlineExplicitContext({
        database: api,
        correlationId: crypto.randomUUID(),
        signal: new AbortController().signal,
        log: { info: () => {}, error: () => {} },
        callApi: async (procedure, payload) => {
          const result = await callInline(api, procedure, payload);
          if (timing === "before paging") {
            rename.resolve();
            await renamed;
          }
          return result;
        },
        triggerTask: async (task, payload) => {
          repairs.push({ task, payload });
          return jobs.dispatchNow(task, payload);
        },
        triggerChildrenAndWait: jobs.triggerChildrenAndWait,
      });
      let pages = 0;
      await runMerge(input, {
        ...ctx,
        withTransaction: (work) =>
          ctx.withTransaction(async (db, record) => {
            let wrote = false;
            const result = await work(db, (spaceId, events) => {
              wrote = true;
              record(spaceId, events);
            });
            if (wrote && ++pages === (timing === "during the first page" ? 1 : 2)) {
              rename.resolve();
              await renamed;
            }
            return result;
          }),
      });
      expect(pages).toBe(2);
      for (const spaceId of spaces) {
        expect(await merchantRows(spaceId)).toMatchObject([
          { merchantId: winnerId, displayName: canonicalName },
          { merchantId: loserId, lockedFields: ["merchant_id"] },
        ]);
      }
      expect(repairs).toEqual(
        timing === "before paging"
          ? []
          : [{ task: "merchants.re_resolve", payload: { merchantId: winnerId } }],
      );
    });
  },
  15000,
);

async function receiptFor(
  spaceId: string,
  merchantId: string,
  status: "pending" | "suggested" | "no_match" | "archived" = "pending",
) {
  const inboxItemId = crypto.randomUUID();
  const extracted = { merchantEvidence: { merchantId, source: "normalized" } };
  await admin.insert(inboxItems).values({
    id: inboxItemId,
    spaceId,
    source: "upload",
    type: "receipt",
    filePaths: [spaceId + "/inbox/" + crypto.randomUUID() + ".pdf"],
    date: "2026-10-30",
    currency: "EUR",
    amountMinor: 1000,
    merchantGuess: "Synthetic Orchard",
    status,
    extracted,
  });
  return { inboxItemId, extracted };
}

test("[control:B18-EVIDENCE] Inbox keeps the original receipt evidence and recognises the winner", async () => {
  await fixture(async (input, { spaceId }) => {
    const { movable } = await payments(spaceId, input.loserId, 2);
    const { inboxItemId, extracted } = await receiptFor(spaceId, input.loserId);
    expect(await retireAndQueue(input)).toBe("fewer than 3");
    await jobs.dispatchNow("merchants.apply_merge", input);
    await jobs.dispatchNow("inbox.match", { spaceId, inboxItemId });
    const matches = await admin
      .select()
      .from(matchSuggestions)
      .where(eq(matchSuggestions.inboxItemId, inboxItemId));
    expect(matches.find((row) => row.transactionId === movable[0])?.evidence).toMatchObject({
      knownMerchant: true,
      activeAlias: true,
    });
    const [receipt] = await admin.select().from(inboxItems).where(eq(inboxItems.id, inboxItemId));
    expect(receipt?.extracted).toEqual(extracted);
  });
}, 15000);

test("a new receipt scores a locked loser like the winner after merge", async () => {
  await fixture(async (input, { spaceId }) => {
    const { locked, movable } = await payments(spaceId, input.loserId, 2);
    await retireAndQueue(input);
    await jobs.dispatchNow("merchants.apply_merge", input);
    const { inboxItemId } = await receiptFor(spaceId, input.winnerId);
    await admin
      .update(inboxItems)
      .set({ merchantGuess: "Synthetic Grove" })
      .where(eq(inboxItems.id, inboxItemId));
    await jobs.dispatchNow("inbox.match", { spaceId, inboxItemId });
    const matches = await admin
      .select()
      .from(matchSuggestions)
      .where(eq(matchSuggestions.inboxItemId, inboxItemId));
    const winner = matches.find((row) => row.transactionId === movable[0]);
    const original = matches.find((row) => row.transactionId === locked);
    if (!winner) throw new Error("Missing winner match");
    expect(original).toMatchObject({
      evidence: { knownMerchant: true, activeAlias: true },
      confidence: winner.confidence,
      nameScore: winner.nameScore,
    });
    expect((await merchantRows(spaceId)).find((row) => row.id === locked)).toMatchObject({
      merchantId: input.loserId,
      lockedFields: ["merchant_id"],
    });
  });
}, 15000);

async function mergedSpaces(loserId: string) {
  const rows = await admin
    .select({ spaceId: activities.spaceId, band: activities.band })
    .from(activities)
    .where(and(eq(activities.type, "merchant_merged"), eq(activities.dedupKey, loserId)));
  for (const row of rows) expect(row.band).toBe("audit");
  return rows.map(({ spaceId }) => spaceId).sort();
}

const merchant = (...values: string[]) => ({ all: [{ field: "merchantId" as const, values }] });
const currency = { all: [{ field: "currency" as const, values: ["EUR"] }] };
const display = { displayName: "Orchard" };

type RuleCall = (procedure: string, input: Record<string, unknown>) => Promise<Answer>;

async function doorFixture(
  run: (
    input: ReturnType<typeof pair>,
    spaceId: string,
    call: RuleCall,
    otherId: ReturnType<typeof crypto.randomUUID>,
    userId: string,
  ) => Promise<void>,
) {
  const input = pair();
  const otherId = crypto.randomUUID();
  const ids = [...Object.values(input), otherId];
  const doors = await openFourDoors(api);
  const owner = await doors.mintPerson("merge-rule", { homeCountry: "DE", baseCurrency: "EUR" });
  try {
    await admin.insert(merchants).values(ids.map(approvedMerchant));
    await run(
      input,
      owner.spaceId,
      (procedure, input) =>
        doors.confirmed("rest", {
          bearer: owner.jwt,
          procedure,
          input,
          requestId: crypto.randomUUID(),
        }),
      otherId,
      owner.user.id,
    );
  } finally {
    await owner.user.drop();
    await admin.delete(merchants).where(inArray(merchants.id, ids));
    await doors.close();
  }
}

const fruit = { name: "Fruit", effectiveFrom: "2026-01-01", priority: 0 };

async function waitsOn(holder: Db, request: Promise<unknown>) {
  const deadline = Date.now() + 5000;
  const completed = request.then(() => false);
  while (Date.now() < deadline) {
    const [blocked] = await holder.execute(sql`select from pg_locks
      where not granted and pg_backend_pid() = any(pg_blocking_pids(pid))`);
    if (blocked) return true;
    if (!(await Promise.race([completed, Bun.sleep(10).then(() => true)]))) return false;
  }
  throw new Error("No lock wait or completion");
}

test.each(["assign", "override", "submit"] as const)(
  "concurrent merchants.%s waits for a merge and refuses the retired Merchant",
  async (operation) => {
    await doorFixture(async (input, spaceId, call) => {
      const accountId = await mintAccount(admin, spaceId, "EUR");
      const transactionId = await insertInBase(
        admin,
        { spaceId, accountId, currency: "EUR" },
        { rawDescription: "Synthetic Orchard" },
      );
      const before = await merchantRows(spaceId);
      const merchantId = input.loserId;
      const requests = {
        assign: { transactionId, merchantId },
        override: { merchantId, displayName: "Orchard" },
        submit: { transactionId, merchantId, consent: true, proposedName: "Orchard" },
      };
      let pending: Promise<Answer> | undefined;
      let blocked = false;
      let writing = false;
      await retireAndQueue(input, async (db) => {
        pending = call(`merchants.${operation}`, requests[operation]);
        blocked = await waitsOn(db, pending);
        const [writer] = await db.execute(sql`select from pg_locks
          where pg_backend_pid() = any(pg_blocking_pids(pid))
          and granted and mode = 'RowExclusiveLock' and relation in (
            'public.merchant_aliases'::regclass, 'public.space_merchant_overrides'::regclass,
            'public.merchant_submissions'::regclass)`);
        writing = Boolean(writer);
      });
      const response = await pending;
      expect({
        blocked,
        writing,
        response,
        rows: await merchantRows(spaceId),
        aliases: await admin
          .select({ merchantId: merchantAliases.merchantId })
          .from(merchantAliases)
          .where(eq(merchantAliases.spaceId, spaceId)),
        overrides: await admin
          .select({ merchantId: spaceMerchantOverrides.merchantId })
          .from(spaceMerchantOverrides)
          .where(eq(spaceMerchantOverrides.spaceId, spaceId)),
        submissions: await admin
          .select({ merchantId: merchantSubmissions.merchantId })
          .from(merchantSubmissions)
          .where(eq(merchantSubmissions.spaceId, spaceId)),
        audit: await mergedSpaces(merchantId),
      }).toMatchObject({
        blocked: true,
        writing: false,
        response: { status: 404, refusal: { code: "NOT_FOUND" } },
        rows: before,
        aliases: [],
        overrides: [],
        submissions: [],
        audit: [],
      });
    });
  },
  15000,
);

test("concurrent Rule creation waits for a merge and refuses the retired Merchant", async () => {
  await doorFixture(async (input, spaceId, call) => {
    let pending: Promise<Answer> | undefined;
    let blocked = false;
    await retireAndQueue(input, async (db) => {
      pending = call("rules.create", {
        ...fruit,
        conditions: merchant(input.loserId),
        actions: display,
      });
      blocked = await waitsOn(db, pending);
    });
    const created = await pending;
    const preview = created?.ok
      ? await call("rules.preview", { ruleId: RULE.parse(created.data).id })
      : null;
    expect({ blocked, created, preview, audit: await mergedSpaces(input.loserId) }).toMatchObject({
      blocked: true,
      created: { status: 403, refusal: { code: "FORBIDDEN" } },
      preview: null,
      audit: [],
    });
    expect(await admin.select().from(rules).where(eq(rules.spaceId, spaceId))).toEqual([]);
  });
}, 15000);

test("a concurrent Rule write that locks first brings its Space into the merge", async () => {
  await fixture(async (input, { userId, spaceId }) => {
    const principal = userPrincipal(userId, spaceId);
    await admin.execute(sql`update public.users set onboarded_at = now() where id = ${userId}`);
    const result = await api.transaction(async (db) => {
      await db.execute(rlsContextStatement(principal));
      const { rule } = await createRule(db, spaceId, {
        ...fruit,
        conditions: currency,
        actions: { merchantId: input.loserId },
      });
      const merging = retireAndQueue(input);
      return { ruleId: rule.id, blocked: await waitsOn(db, merging), merging };
    });
    await result.merging;
    const caller = rulesRouter.createCaller(contextFor(api, principal));
    const { rules: saved } = await caller.list({});
    expect({
      blocked: result.blocked,
      audit: await mergedSpaces(input.loserId),
      saved,
    }).toMatchObject({
      blocked: true,
      audit: [spaceId],
      saved: [{ actions: { merchantId: input.winnerId } }],
    });
    expect(await caller.preview({ ruleId: result.ruleId })).toMatchObject({
      ruleId: result.ruleId,
    });
  });
}, 15000);

async function deleteRule(call: RuleCall, spaceId: string, id: string) {
  expect(dataOf(await call("rules.delete", { id }))).toEqual({ id });
  const [deletion] = await admin
    .select({ id: activities.id })
    .from(activities)
    .where(and(eq(activities.spaceId, spaceId), eq(activities.type, "rule_deleted")));
  if (!deletion) throw new Error("Missing Rule deletion");
  return deletion;
}

test("Undo restores an active Rule deleted before the Merchant merge", async () => {
  await doorFixture(async (input, spaceId, call) => {
    const { loserId, winnerId } = input;
    const { id, active } = RULE.parse(
      dataOf(
        await call("rules.create", { ...fruit, conditions: merchant(loserId), actions: display }),
      ),
    );
    expect(active).toBe(true);
    const deletion = await deleteRule(call, spaceId, id);
    expect(dataOf(await call("rules.list", {}))).toMatchObject({ rules: [] });

    await retireAndQueue(input);
    await jobs.dispatchNow("merchants.apply_merge", input);
    const spaces = await mergePreferenceSpaces(admin, loserId);
    const audit = await mergedSpaces(loserId);
    const undo = await call("activities.undo", deletion);
    expect({ spaces, audit, undo }).toMatchObject({
      spaces: [spaceId],
      audit: [spaceId],
      undo: { ok: true, data: { ...deletion, type: "rule_deleted" } },
    });
    expect(dataOf(await call("rules.list", {}))).toMatchObject({
      rules: [{ id, active: true, conditions: merchant(winnerId), actions: display }],
    });
  });
}, 15000);

for (const mode of ["condition", "action", "retired"] as const)
  test(
    mode === "retired"
      ? "Undo Rule deletion rejects a retired Merchant without a winner"
      : "Undo Rule deletion resolves a merged Merchant in the " + mode + " before any edit",
    async () => {
      await doorFixture(async (input, spaceId, call) => {
        const definition = (id: string) =>
          mode === "action"
            ? { conditions: currency, actions: { merchantId: id } }
            : { conditions: merchant(id), actions: display };
        const { id } = RULE.parse(
          dataOf(await call("rules.create", { ...fruit, ...definition(input.loserId) })),
        );
        if (mode === "retired")
          await admin
            .update(merchants)
            .set({ status: "retired" })
            .where(eq(merchants.id, input.loserId));
        else await retireAndQueue(input);
        const deletion = await deleteRule(call, spaceId, id);
        const undo = await call("activities.undo", deletion);
        if (mode === "retired") {
          expect(undo).toMatchObject({
            status: 409,
            refusal: { code: "CONFLICT", reason: "undo_stale" },
          });
          expect(dataOf(await call("rules.list", {}))).toMatchObject({ rules: [] });
          return;
        }
        expect(undo).toMatchObject({ ok: true, data: { ...deletion, type: "rule_deleted" } });
        expect(dataOf(await call("rules.list", {}))).toMatchObject({
          rules: [{ id, active: true, ...definition(input.winnerId) }],
        });
        expect(dataOf(await call("rules.preview", { ruleId: id }))).toMatchObject({ ruleId: id });
      });
    },
    15000,
  );

for (const mode of ["condition and action", "one condition with two IDs"] as const)
  test(
    "Deactivate a Rule with mixed Merchant references in " + mode,
    async () => {
      await doorFixture(async (input, spaceId, call, retiredId) => {
        const mixed = (id: string) =>
          mode === "condition and action"
            ? { conditions: merchant(id), actions: { merchantId: retiredId } }
            : { conditions: merchant(id, retiredId), actions: display };
        const create = async (fields: Record<string, unknown>) =>
          RULE.parse(dataOf(await call("rules.create", { ...fruit, ...fields }))).id;
        const id = await create(mixed(input.loserId));
        const inactive = await create({ ...mixed(input.loserId), active: false });
        const clean = await create({ conditions: merchant(input.loserId), actions: display });
        await retireAndQueue(input);
        await admin.update(merchants).set({ status: "retired" }).where(eq(merchants.id, retiredId));

        const refused = { status: 403, refusal: { code: "FORBIDDEN" } };
        expect(
          await call("rules.update", { id: clean, active: false, ...mixed(input.loserId) }),
        ).toMatchObject(refused);
        const expected = { active: false, ...mixed(input.winnerId) };
        expect(await call("rules.update", { id, active: false })).toMatchObject({
          ok: true,
          data: { id, ...expected },
        });
        const [stored] = await admin
          .select()
          .from(rules)
          .where(and(eq(rules.spaceId, spaceId), eq(rules.id, id)));
        expect(stored).toMatchObject(expected);
        expect(await call("rules.update", { id, active: true })).toMatchObject(refused);
        const rename = { id: inactive, name: "Retired fruit" };
        expect(dataOf(await call("rules.update", rename))).toMatchObject({
          ...rename,
          ...expected,
        });
      });
    },
    15000,
  );

test("Rule-only Spaces can preview, update and apply Merchant conditions and actions after merge", async () => {
  await fixture(async (input, first, second, third) => {
    const { loserId, winnerId } = input;
    const cases = [
      { owner: first, conditions: merchant(loserId), actions: display },
      { owner: second, conditions: merchant(loserId, winnerId), actions: display },
      { owner: third, conditions: currency, actions: { merchantId: loserId } },
    ];
    const saved = [];
    for (const { owner, conditions, actions } of cases) {
      await admin.execute(
        sql`update public.users set onboarded_at = now() where id = ${owner.userId}`,
      );
      const caller = rulesRouter.createCaller(
        contextFor(api, userPrincipal(owner.userId, owner.spaceId)),
      );
      const rule = await caller.create({ ...fruit, conditions, actions });
      saved.push({
        caller,
        ruleId: rule.id,
        spaceId: owner.spaceId,
        assignsMerchant: "merchantId" in actions,
      });
    }
    const count = await retireAndQueue(input);
    for (const { caller, ruleId, spaceId, assignsMerchant } of saved) {
      const accountId = await mintAccount(admin, spaceId, "EUR");
      const transactionId = await insertRow(admin, {
        spaceId,
        accountId,
        currency: "EUR",
        ...(assignsMerchant
          ? {}
          : {
              merchantId: winnerId,
              merchantSource: "normalized" as const,
              merchantConfidence: 90,
            }),
      });
      const { previewRevision, affectedCount } = await caller.preview({ ruleId });
      expect(affectedCount).toBe(1);
      const { runId } = await caller.applyRule({
        ruleId,
        previewRevision,
        mutationId: crypto.randomUUID(),
      });
      expect((await caller.list({ runId })).run).toMatchObject({
        status: "completed",
        appliedIds: [transactionId],
      });
      const expected = assignsMerchant
        ? { conditions: currency, actions: { merchantId: winnerId } }
        : { conditions: merchant(winnerId), actions: display };
      expect((await caller.list({})).rules).toMatchObject([expected]);
      expect(await caller.update({ id: ruleId, name: "Orchard fruit" })).toMatchObject(expected);
      const [stored] = await admin
        .select()
        .from(rules)
        .where(and(eq(rules.spaceId, spaceId), eq(rules.id, ruleId)));
      expect(stored).toMatchObject(expected);
    }
    expect(count).toBe(3);
    expect(await mergedSpaces(loserId)).toEqual(cases.map(({ owner }) => owner.spaceId).sort());
  });
}, 30000);

test("receipt-first Spaces match a later winner Transaction and archived receipts stay quiet", async () => {
  await fixture(async (input, { spaceId }, suggested, archived) => {
    const { loserId, winnerId } = input;
    const { inboxItemId, extracted } = await receiptFor(spaceId, loserId);
    await receiptFor(suggested.spaceId, loserId, "suggested");
    await receiptFor(archived.spaceId, loserId, "archived");
    await receiptFor(archived.spaceId, winnerId);
    expect(await retireAndQueue(input)).toBe("fewer than 3");
    const accountId = await mintAccount(admin, spaceId, "EUR");
    const transactionId = await insertRow(admin, {
      spaceId,
      accountId,
      currency: "EUR",
      rawDescription: "POS 417",
      merchantId: winnerId,
      merchantSource: "normalized",
      merchantConfidence: 90,
    });
    await jobs.dispatchNow("inbox.match", { spaceId, inboxItemId });
    const [suggestion] = await admin
      .select()
      .from(matchSuggestions)
      .where(eq(matchSuggestions.inboxItemId, inboxItemId));
    expect(suggestion).toMatchObject({
      transactionId,
      evidence: { knownMerchant: true, activeAlias: true },
    });
    expect(await mergedSpaces(loserId)).toEqual([spaceId, suggested.spaceId].sort());
    const [receipt] = await admin.select().from(inboxItems).where(eq(inboxItems.id, inboxItemId));
    expect(receipt?.extracted).toEqual(extracted);
  });
}, 15000);

test("only merge counts open correction submissions and reports each Space once", async () => {
  await fixture(async (input, first, second, third) => {
    const { loserId, winnerId } = input;
    const spaces = [first.spaceId, second.spaceId, third.spaceId].sort();
    const correction = {
      kind: "correction" as const,
      merchantId: loserId,
      proposedName: "Orchard",
    };
    await admin.insert(merchantSubmissions).values({
      ...correction,
      spaceId: first.spaceId,
      status: "rejected",
      decidedAt: new Date().toISOString(),
    });
    expect(await mergePreferenceSpaces(admin, loserId)).toEqual([]);
    await admin.insert(merchantSubmissions).values(
      [...spaces, first.spaceId].map((spaceId) => ({
        ...correction,
        spaceId,
        descriptor: "orchard",
      })),
    );
    expect(await preferenceSpaces(admin, loserId)).toEqual([]);
    const count = await retireAndQueue(input);
    const moved = await admin
      .select()
      .from(merchantSubmissions)
      .where(eq(merchantSubmissions.merchantId, winnerId));
    expect(moved).toHaveLength(4);
    expect(count).toBe(3);
    expect(await mergedSpaces(loserId)).toEqual(spaces);
  });
}, 15000);

test("a locked Merchant still matches the first Rule after merge", async () => {
  await fixture(async (input, { userId, spaceId }) => {
    const { locked } = await payments(spaceId, input.loserId, 1);
    await admin.execute(sql`update public.users set onboarded_at = now() where id = ${userId}`);
    const caller = rulesRouter.createCaller(contextFor(api, userPrincipal(userId, spaceId)));
    const { id: ruleId } = await caller.create({
      ...fruit,
      conditions: merchant(input.loserId),
      actions: { ...display, merchantId: input.loserId },
    });
    const later = await caller.create({
      ...fruit,
      priority: 1,
      conditions: currency,
      actions: { displayName: "Fallback" },
    });
    expect((await caller.preview({ ruleId })).affectedCount).toBe(1);
    await retireAndQueue(input);
    await jobs.dispatchNow("merchants.apply_merge", input);
    const preview = await caller.preview({ ruleId });
    expect(preview.changes).toEqual([{ id: locked, actions: display }]);
    expect(await caller.preview({ ruleId, transactionIds: [locked] })).toEqual(preview);
    expect((await caller.preview({ ruleId: later.id })).skipped).toEqual([
      { id: locked, reason: "earlier_rule" },
    ]);
    const { runId } = await caller.applyRule({
      ruleId,
      previewRevision: preview.previewRevision,
      mutationId: crypto.randomUUID(),
    });
    expect((await caller.list({ runId })).run).toMatchObject({
      status: "completed",
      appliedIds: [locked],
      actionCodes: ["displayName"],
    });
    const [row] = await admin.select().from(transactions).where(eq(transactions.id, locked));
    expect(row).toMatchObject({
      ...display,
      merchantId: input.loserId,
      lockedFields: ["merchant_id"],
    });
    expect((await caller.preview({ ruleId })).skipped).toEqual([{ id: locked, reason: "locked" }]);
  });
}, 15000);

test.each(["matched", "no_match"] as const)(
  "a %s receipt recognises the winner after unmatch",
  async (status) => {
    await doorFixture(async (input, spaceId, call) => {
      const { inboxItemId: id, extracted } = await receiptFor(
        spaceId,
        input.loserId,
        status === "matched" ? "pending" : status,
      );
      const { account } = await createAccount(admin, spaceId, {
        name: "Cash",
        kind: "cash",
        classification: "asset",
        currency: "EUR",
        manual: true,
      });
      if (status === "no_match") await retireAndQueue(input);
      const created = dataOf(
        await call("inbox.createTransaction", {
          id,
          accountId: account.id,
          amountMinor: -125,
          currency: "EUR",
          bookedDate: "2026-10-31",
          description: "Pencil",
        }),
      );
      const { id: transactionId } = z.object({ id: z.guid() }).parse(created);
      const [linked] = await admin
        .select()
        .from(transactions)
        .where(eq(transactions.id, transactionId));
      expect(linked?.merchantId).toBeNull();
      if (status === "matched") await retireAndQueue(input);
      await jobs.dispatchNow("merchants.apply_merge", input);
      expect(dataOf(await call("inbox.unmatch", { id }))).toMatchObject({
        inboxItemId: id,
        transactionId,
      });
      const winnerPayment = await insertRow(admin, {
        spaceId,
        accountId: account.id,
        currency: "EUR",
        rawDescription: "Synthetic Orchard",
        merchantId: input.winnerId,
        merchantSource: "normalized",
        merchantConfidence: 90,
      });
      await jobs.dispatchNow("inbox.match", { spaceId, inboxItemId: id });
      const [proposal] = await admin
        .select()
        .from(matchSuggestions)
        .where(
          and(
            eq(matchSuggestions.inboxItemId, id),
            eq(matchSuggestions.transactionId, winnerPayment),
          ),
        );
      expect({
        spaces: await mergedSpaces(input.loserId),
        evidence: proposal?.evidence,
      }).toMatchObject({
        spaces: [spaceId],
        evidence: { knownMerchant: true, activeAlias: true },
      });
      const [receipt] = await admin.select().from(inboxItems).where(eq(inboxItems.id, id));
      expect(receipt?.extracted).toEqual(extracted);
    });
  },
  15000,
);

function merchantRows(spaceId: string) {
  return admin
    .select({
      id: transactions.id,
      merchantId: transactions.merchantId,
      displayName: transactions.displayName,
      removedAt: transactions.removedAt,
      lockedFields: transactions.lockedFields,
    })
    .from(transactions)
    .where(eq(transactions.spaceId, spaceId))
    .orderBy(transactions.id);
}

test("a note edit and its Undo leave Merchant resolution to the merge job", async () => {
  await doorFixture(async (input, spaceId, call) => {
    const accountId = await mintAccount(admin, spaceId, "EUR");
    const id = await insertInBase(
      admin,
      { accountId, spaceId, currency: "EUR" },
      {
        manual: true,
        merchantId: input.loserId,
        merchantSource: "exact",
        merchantConfidence: 100,
      },
    );
    const before = await merchantRows(spaceId);
    await retireAndQueue(input);
    dataOf(await call("transactions.update", { id, notes: "Orchard" }));
    const [edit] = await transactionEdits(spaceId);
    if (!edit) throw new Error("Missing Transaction edit");
    dataOf(await call("activities.undo", edit));
    expect(await merchantRows(spaceId)).toEqual(before);
    await jobs.dispatchNow("merchants.apply_merge", input);
    expect(await merchantRows(spaceId)).toMatchObject([{ id, merchantId: input.winnerId }]);
  });
}, 15000);

test.each(["unlocked", "merchant_id", "display_name", "winner alias", "retirement"] as const)(
  "assignment Undo restores the Transaction and alias without a Space merge Activity (%s)",
  async (mode) => {
    await doorFixture(async (input, spaceId, call, otherId) => {
      const { loserId, winnerId } = input;
      const accountId = await mintAccount(admin, spaceId, "EUR");
      const pattern = "orchard lane";
      const lockedFields = mode === "merchant_id" || mode === "display_name" ? [mode] : [];
      const id = await insertInBase(
        admin,
        { accountId, spaceId, currency: "EUR" },
        {
          manual: true,
          rawDescription: pattern,
          merchantId: loserId,
          merchantSource: "normalized",
          merchantConfidence: 90,
          displayName: "Old Orchard",
          lockedFields,
        },
      );
      const alias = {
        id: crypto.randomUUID(),
        merchantId: loserId,
        spaceId,
        kind: "normalized" as const,
        pattern,
        weight: 100,
        provider: "manual" as const,
        country: "DE",
        scope: "space" as const,
      };
      const aliases = () =>
        admin
          .select({ id: merchantAliases.id, merchantId: merchantAliases.merchantId })
          .from(merchantAliases)
          .where(eq(merchantAliases.spaceId, spaceId));
      await admin.insert(merchantAliases).values(alias);
      dataOf(await call("merchants.assign", { transactionId: id, merchantId: otherId }));
      expect(await merchantRows(spaceId)).toMatchObject([{ id, merchantId: otherId }]);
      expect(await aliases()).toEqual([{ id: alias.id, merchantId: otherId }]);
      const groups = async () => (await listRollups(admin, spaceId)).map((row) => row.merchantId);
      if (mode === "unlocked") {
        await admin.execute(
          sql`update public.accounts set history_complete_from = '2026-01-01' where id = ${accountId}`,
        );
        await jobs.dispatchNow("analytics.rollup", { spaceId });
        expect(await groups()).toEqual([otherId, otherId]);
      }
      const [assignment] = await admin
        .select({ id: activities.id })
        .from(activities)
        .where(and(eq(activities.spaceId, spaceId), eq(activities.type, "merchant_assigned")));
      if (!assignment) throw new Error("Missing Merchant assignment");

      if (mode === "retirement") {
        await admin.update(merchants).set({ status: "retired" }).where(eq(merchants.id, loserId));
      } else {
        await retireAndQueue(input);
        await jobs.dispatchNow("merchants.apply_merge", input);
      }
      expect(await mergedSpaces(loserId)).toEqual([]);
      const aliasId = mode === "winner alias" ? crypto.randomUUID() : alias.id;
      if (mode === "winner alias") {
        await admin.insert(merchantAliases).values({ ...alias, id: aliasId, merchantId: winnerId });
        await admin
          .insert(spaceMerchantOverrides)
          .values({ spaceId, merchantId: winnerId, displayName: "Local Orchard" });
      }
      expect(dataOf(await call("activities.undo", assignment))).toEqual({
        ...assignment,
        type: "merchant_assigned",
      });
      const target = mode === "retirement" ? loserId : winnerId;
      const winnerName = mode === "winner alias" ? "Local Orchard" : "Synthetic Orchard";
      const restored = await merchantRows(spaceId);
      expect({ restored, aliases: await aliases() }).toEqual({
        restored: [
          {
            id,
            merchantId: mode === "merchant_id" ? loserId : target,
            displayName: lockedFields.length || mode === "retirement" ? "Old Orchard" : winnerName,
            lockedFields,
            removedAt: null,
          },
        ],
        aliases: [{ id: aliasId, merchantId: target }],
      });
      if (mode === "unlocked") expect(await groups()).toEqual([winnerId, winnerId]);
    });
  },
  15000,
);

test.each(["unlocked", "merchant_id", "display_name", "retirement"] as const)(
  "Rule application Undo restores the original Merchant through a merge (%s)",
  async (mode) => {
    await doorFixture(async (input, spaceId, call, otherId) => {
      const { loserId, winnerId } = input;
      const accountId = await mintAccount(admin, spaceId, "EUR");
      await admin.execute(
        sql`update public.accounts set history_complete_from = '2026-01-01' where id = ${accountId}`,
      );
      const lockedFields = mode === "merchant_id" || mode === "display_name" ? [mode] : [];
      const id = await insertInBase(
        admin,
        { accountId, spaceId, currency: "EUR" },
        {
          merchantId: loserId,
          merchantSource: "normalized",
          merchantConfidence: 90,
          displayName: "Old Orchard",
          lockedFields,
        },
      );
      const actions =
        mode === "merchant_id" ? { ...display, merchantId: otherId } : { merchantId: otherId };
      const { id: ruleId } = RULE.parse(
        dataOf(await call("rules.create", { ...fruit, conditions: currency, actions })),
      );
      const { previewRevision } = RULE_PREVIEW_RESULT.parse(
        dataOf(await call("rules.preview", { ruleId })),
      );
      dataOf(
        await call("rules.applyRule", { ruleId, previewRevision, mutationId: crypto.randomUUID() }),
      );
      const temporary = mode === "merchant_id" ? loserId : otherId;
      expect(await merchantRows(spaceId)).toMatchObject([{ id, merchantId: temporary }]);
      const [application] = await admin
        .select({ id: activities.id })
        .from(activities)
        .where(and(eq(activities.spaceId, spaceId), eq(activities.type, "rule_applied")));
      if (!application) throw new Error("Missing Rule application");
      if (mode === "retirement") {
        await admin.update(merchants).set({ status: "retired" }).where(eq(merchants.id, loserId));
      } else {
        await retireAndQueue(input);
        await jobs.dispatchNow("merchants.apply_merge", input);
      }
      if (mode !== "merchant_id") expect(await mergedSpaces(loserId)).toEqual([]);
      const groups = async () => (await listRollups(admin, spaceId)).map((row) => row.merchantId);
      expect(await groups()).toEqual([temporary, temporary]);
      expect(dataOf(await call("activities.undo", application))).toEqual({
        ...application,
        type: "rule_applied",
      });
      const merchantId = mode === "merchant_id" || mode === "retirement" ? loserId : winnerId;
      const displayName = mode === "unlocked" ? "Synthetic Orchard" : "Old Orchard";
      expect({
        stored: await merchantRows(spaceId),
        read: dataOf(await call("transactions.get", { id })),
        groups: await groups(),
      }).toMatchObject({
        stored: [{ id, merchantId, displayName, lockedFields }],
        read: { merchantId: merchantId === loserId ? null : winnerId },
        groups: [merchantId, merchantId],
      });
      const events = await admin
        .select({ payload: activities.payload })
        .from(activities)
        .where(and(eq(activities.spaceId, spaceId), eq(activities.type, "transactions_enriched")));
      expect(events).toMatchObject(
        mode === "merchant_id"
          ? []
          : [{ payload: { transactionIds: [id], resolved: [{ merchantId }] } }],
      );
    });
  },
  15000,
);

function transactionEdits(spaceId: string) {
  return admin
    .select({ id: activities.id })
    .from(activities)
    .where(and(eq(activities.spaceId, spaceId), eq(activities.type, "transaction_updated")));
}

test.each(["single", "bulk"] as const)(
  "Undo after a %s Transaction deletion applies a Merchant merge only to unlocked rows",
  async (mode) => {
    await doorFixture(async (input, spaceId, call) => {
      const { loserId, winnerId } = input;
      const accountId = await mintAccount(admin, spaceId, "EUR");
      await admin.execute(
        sql`update public.accounts set history_complete_from = '2026-01-01' where id = ${accountId}`,
      );
      const payment = (lockedFields: string[]) =>
        insertInBase(
          admin,
          { accountId, spaceId, currency: "EUR" },
          {
            manual: true,
            merchantId: loserId,
            merchantSource: "exact",
            merchantConfidence: 100,
            displayName: "Old Orchard",
            lockedFields,
          },
        );
      const id = await payment([]);
      const locked = mode === "bulk" ? await payment(["merchant_id"]) : undefined;
      const ids = locked ? [id, locked] : [id];
      const before = await merchantRows(spaceId);
      expect(dataOf(await call("transactions.delete", { ids }))).toEqual({
        removedIds: ids,
        count: ids.length,
      });
      const deletions = await transactionEdits(spaceId);
      expect(deletions).toHaveLength(ids.length);
      const removed = await merchantRows(spaceId);
      const affected = await mergeTransactions(admin, loserId);
      await retireAndQueue(input);
      await jobs.dispatchNow("merchants.apply_merge", input);
      expect(await merchantRows(spaceId)).toEqual(removed);
      const audit = await mergedSpaces(loserId);
      for (const deletion of deletions) {
        expect(dataOf(await call("activities.undo", deletion))).toEqual({
          ...deletion,
          type: "transaction_updated",
        });
      }
      const winner = { merchantId: winnerId, displayName: "Synthetic Orchard" };
      const restored = await merchantRows(spaceId);
      expect({ affected, audit, restored }).toEqual({
        affected: [{ spaceId, count: 0, lockedIds: [] }],
        audit: [spaceId],
        restored: before.map((row) => (row.id === id ? { ...row, ...winner } : row)),
      });
      expect(dataOf(await call("transactions.get", { id }))).toMatchObject(winner);
      const enriched = await admin
        .select({ payload: activities.payload })
        .from(activities)
        .where(and(eq(activities.spaceId, spaceId), eq(activities.type, "transactions_enriched")));
      expect(enriched).toMatchObject([{ payload: { transactionIds: [id] } }]);
      const groups = (await listRollups(admin, spaceId)).map((row) => row.merchantId).sort();
      expect(groups).toEqual(
        locked ? [winnerId, winnerId, loserId, loserId].sort() : [winnerId, winnerId],
      );
    });
  },
  15000,
);

test.each(["with", "without"] as const)(
  "restoring an Import resolves merged Merchants %s a retained lock",
  async (mode) => {
    const keepLock = mode === "with";
    await doorFixture(async (input, spaceId, call) => {
      const accountId = await mintAccount(admin, spaceId, "EUR");
      const csv = "Day,Memo,Amount,Unit\n2026-10-30,Apples,-1,EUR\n2026-10-31,Pears,-2,EUR";
      const [batch] = CREATED.parse(
        dataOf(
          await call("imports.create", {
            file: Buffer.from(csv).toString("base64"),
            mapping: { date: "Day", description: "Memo", amount: "Amount", currency: "Unit" },
            targets: [{ accountId, currency: "EUR" }],
          }),
        ),
      ).batches;
      if (!batch) throw new Error("Missing Import batch");
      const { id } = batch;
      try {
        dataOf(await call("imports.confirm", { id, signage: "outflow_negative" }));
        const rows = () => merchantRows(spaceId);
        await admin
          .update(transactions)
          .set({
            merchantId: input.loserId,
            merchantSource: "normalized",
            merchantConfidence: 90,
            displayName: "Old Orchard",
          })
          .where(eq(transactions.importBatchId, id));
        const [first, second] = await rows();
        if (!first || !second) throw new Error("Missing imported Transactions");
        if (keepLock)
          await admin
            .update(transactions)
            .set({ lockedFields: ["merchant_id"] })
            .where(eq(transactions.id, second.id));
        const restoredIds = keepLock ? [first.id] : [first.id, second.id];
        expect(dataOf(await call("imports.undo", { id }))).toMatchObject({
          softDeletedIds: restoredIds,
          keptForReview: keepLock ? [{ id: second.id, reason: "locked_fields" }] : [],
        });
        const [undo] = await admin
          .select({ id: activities.id })
          .from(activities)
          .where(and(eq(activities.spaceId, spaceId), eq(activities.type, "import_undone")));
        if (!undo) throw new Error("Missing Import Undo");
        const before = await rows();
        await retireAndQueue(input);
        await jobs.dispatchNow("merchants.apply_merge", input);
        expect(await rows()).toEqual(before);
        expect(dataOf(await call("activities.undo", undo))).toEqual({
          ...undo,
          type: "import_undone",
        });
        const winner = { merchantId: input.winnerId, displayName: "Synthetic Orchard" };
        expect(await rows()).toEqual([
          { ...first, ...winner },
          keepLock ? { ...second, lockedFields: ["merchant_id"] } : { ...second, ...winner },
        ]);
        const updated = await admin
          .select({ payload: activities.payload })
          .from(activities)
          .where(
            and(eq(activities.spaceId, spaceId), eq(activities.type, "transactions_enriched")),
          );
        expect(updated).toContainEqual({
          payload: expect.objectContaining({ transactionIds: restoredIds }),
        });
      } finally {
        await removeImports([importPath(spaceId, id)]);
      }
    });
  },
  30000,
);

test("[control:B18-ROLLUP] retry repairs a failed rollup after the last merge page commits", async () => {
  await fixture(async (input, { spaceId }) => {
    const accountId = await mintAccount(admin, spaceId, "EUR");
    await admin.execute(
      sql`update public.accounts set history_complete_from = '2026-01-01' where id = ${accountId}`,
    );
    const id = await insertInBase(
      admin,
      { accountId, spaceId, currency: "EUR" },
      {
        merchantId: input.loserId,
        merchantSource: "exact",
        merchantConfidence: 100,
      },
    );
    const groups = async () => (await listRollups(admin, spaceId)).map((row) => row.merchantId);
    const audits = () =>
      admin
        .select({ type: activities.type, id: activities.id })
        .from(activities)
        .where(eq(activities.spaceId, spaceId))
        .orderBy(activities.id);
    await jobs.dispatchNow("analytics.rollup", { spaceId });
    expect(await groups()).toEqual([input.loserId, input.loserId]);
    await retireAndQueue(input);
    const deliveries: ChildSpec[] = [];
    const run = () =>
      runMerge(
        input,
        createInlineExplicitContext({
          database: api,
          correlationId: crypto.randomUUID(),
          signal: new AbortController().signal,
          log: { info: () => {}, error: () => {} },
          callApi: (procedure, payload) => callInline(api, procedure, payload),
          triggerTask: async () => {
            throw new Error("Unexpected task");
          },
          triggerChildrenAndWait: async (children) => {
            deliveries.push(...children);
            if (deliveries.length === 1) throw new Error("Rollup unavailable");
            return jobs.triggerChildrenAndWait(children);
          },
        }),
      );
    await expect(run()).rejects.toBeInstanceOf(ActivityConsumerFailureError);
    expect(deliveries).toMatchObject([
      {
        id: "analytics.rollup",
        payload: { spaceId },
        idempotencyKey: expect.stringMatching(/^analytics\.rollup:/),
      },
    ]);
    const [row] = await admin.select().from(transactions).where(eq(transactions.id, id));
    expect(row?.merchantId).toBe(input.winnerId);
    expect(await groups()).toEqual([input.loserId, input.loserId]);
    const committed = await audits();
    expect(committed.map((a) => a.type).sort()).toEqual([
      "merchant_merged",
      "rollup_rebuilt",
      "space_created",
      "transactions_enriched",
    ]);
    await run();
    expect(await groups()).toEqual([input.winnerId, input.winnerId]);
    const repaired = await audits();
    expect(repaired).toHaveLength(committed.length + 1);
    expect(repaired).toEqual(expect.arrayContaining(committed));
    expect(repaired.filter((a) => a.type === "rollup_rebuilt")).toHaveLength(2);
    await run();
    expect(await audits()).toEqual(repaired);
    expect(deliveries).toHaveLength(2);
    expect(deliveries[1]).toEqual(deliveries[0]);
  });
}, 15000);

async function mergeDuplicate(userId: string, spaceId: string, choice: string, id: string) {
  const [aId, bId] = choice < id ? [choice, id] : [id, choice];
  const candidateId = crypto.randomUUID();
  await admin.insert(duplicateCandidates).values({
    id: candidateId,
    spaceId,
    aId,
    bId,
    status: "open",
    tier: 4,
    score: 1,
    evidence: {},
  });
  return api.transaction(async (write) => {
    await write.execute(rlsContextStatement(userPrincipal(userId, spaceId)));
    const seen = await previewMerge(write, spaceId, { candidateId, choice });
    if (!seen.ok) throw new Error("Missing duplicate preview");
    const requestId = crypto.randomUUID();
    const result = await confirmMerge(
      write,
      spaceId,
      { candidateId, choice, effect: seen.result.effect },
      { requestId, triggerAfterCommit: () => {} },
    );
    if (!result.ok) throw new Error("Merge refused");
    const [audit] = await emit(
      write,
      { spaceId, actorKind: "user", actorId: userId, door: "trpc", correlationId: requestId },
      result.events,
    );
    if (!audit?.activityId) throw new Error("Missing duplicate audit");
    return audit.activityId;
  });
}

test.each(["a locked peer", "only the saved rows"])(
  "duplicate Undo resolves the canonical Merchant when %s retained the retired ID",
  async (source) => {
    await doorFixture(async (input, spaceId, call, otherId, userId) => {
      const { loserId, winnerId } = input;
      await admin
        .update(merchants)
        .set({ canonicalName: "Winning Bakery" })
        .where(eq(merchants.id, winnerId));
      const accountId = await mintAccount(admin, spaceId, "EUR");
      await admin.execute(
        sql`update public.accounts set history_complete_from = '2026-01-01' where id = ${accountId}`,
      );
      const account = { accountId, spaceId, currency: "EUR" };
      const payment = (merchantId: string, lockedFields: string[]) =>
        insertInBase(admin, account, {
          merchantId,
          merchantSource: "exact",
          merchantConfidence: 100,
          displayName: merchantId === loserId ? "Old Bakery" : "Other Bakery",
          lockedFields,
        });
      const canonicalId = await payment(loserId, []);
      const duplicateId = await payment(otherId, ["merchant_id"]);
      const peerId = source === "a locked peer" ? await payment(loserId, ["merchant_id"]) : null;
      const activityId = await mergeDuplicate(userId, spaceId, canonicalId, duplicateId);
      const rows = await merchantRows(spaceId);
      expect(rows.find((row) => row.id === canonicalId)).toMatchObject({ merchantId: otherId });
      expect(rows.filter((row) => row.merchantId === loserId).map((row) => row.id)).toEqual(
        peerId ? [peerId] : [],
      );
      expect(await mergeTransactions(admin, loserId)).toEqual([
        { spaceId, count: peerId ? 1 : 0, lockedIds: peerId ? [peerId] : [] },
      ]);
      await retireAndQueue(input);
      await jobs.dispatchNow("merchants.apply_merge", input);
      expect(dataOf(await call("activities.undo", { id: activityId }))).toMatchObject({
        type: "duplicate_merged",
      });
      const winner = { merchantId: winnerId, displayName: "Winning Bakery" };
      const restored = await merchantRows(spaceId);
      expect(restored.find((row) => row.id === canonicalId)).toMatchObject(winner);
      expect(dataOf(await call("transactions.get", { id: canonicalId }))).toMatchObject(winner);
      expect(restored.find((row) => row.id === duplicateId)).toMatchObject({
        merchantId: otherId,
        lockedFields: ["merchant_id"],
      });
      if (peerId)
        expect(restored.find((row) => row.id === peerId)).toMatchObject({
          merchantId: loserId,
          displayName: "Old Bakery",
          lockedFields: ["merchant_id"],
        });
      expect(await mergedSpaces(loserId)).toEqual([spaceId]);
      const groups = (await listRollups(admin, spaceId)).map((row) => row.merchantId).sort();
      const expected = peerId ? [winnerId, otherId, loserId] : [winnerId, otherId];
      expect(groups).toEqual([...expected, ...expected].sort());
    });
  },
  15000,
);

test.each(["unlocked", "merchant_id", "display_name"])(
  "duplicate Undo respects the restored Merchant lock (%s)",
  async (mode) => {
    await doorFixture(async (input, spaceId, call, otherId, userId) => {
      const accountId = await mintAccount(admin, spaceId, "EUR");
      await admin.execute(
        sql`update public.accounts set history_complete_from = '2026-01-01' where id = ${accountId}`,
      );
      const account = { accountId, spaceId, currency: "EUR" };
      const assignment = { merchantSource: "exact" as const, merchantConfidence: 100 };
      const choice = await insertInBase(admin, account, {
        ...assignment,
        merchantId: otherId,
        lockedFields: ["merchant_id", "display_name"],
      });
      const id = await insertInBase(admin, account, {
        ...assignment,
        merchantId: input.loserId,
        displayName: "Old Orchard",
        lockedFields: mode === "unlocked" ? [] : [mode],
      });
      const activityId = await mergeDuplicate(userId, spaceId, choice, id);
      await retireAndQueue(input);
      await jobs.dispatchNow("merchants.apply_merge", input);
      const restored = async () => (await merchantRows(spaceId)).find((row) => row.id === id);
      expect(await restored()).toMatchObject({ merchantId: input.loserId });
      expect(dataOf(await call("activities.undo", { id: activityId }))).toMatchObject({
        type: "duplicate_merged",
      });
      const locked = mode === "merchant_id";
      const expected = {
        merchantId: locked ? input.loserId : input.winnerId,
        displayName: mode === "unlocked" ? "Synthetic Orchard" : "Old Orchard",
      };
      expect(await restored()).toMatchObject(expected);
      if (!locked) expect(dataOf(await call("transactions.get", { id }))).toMatchObject(expected);
      const enriched = await admin
        .select({ payload: activities.payload })
        .from(activities)
        .where(and(eq(activities.spaceId, spaceId), eq(activities.type, "transactions_enriched")));
      expect(enriched).toMatchObject(locked ? [] : [{ payload: { transactionIds: [id] } }]);
      const groups = (await listRollups(admin, spaceId)).map((row) => row.merchantId);
      expect(groups).toContain(expected.merchantId);
    });
  },
  15000,
);
