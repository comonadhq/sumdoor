import { afterAll, beforeAll, expect, test } from "bun:test";

import { type Db } from "@sumdoor/db/queries/db";
import { findRun } from "@sumdoor/db/queries/rules";
import { listSplitsByTransaction, replaceTransactionSplits } from "@sumdoor/db/queries/splits";
import {
  getTransactionById,
  TRANSACTION_FX_SNAPSHOT_COLUMNS,
} from "@sumdoor/db/queries/transactions";
import {
  accounts,
  activities,
  categories,
  merchants,
  recurringSeries,
  ruleRuns,
  rules,
  tags,
  transactions,
} from "@sumdoor/db/schema";
import {
  inRole,
  openRoleTestDb,
  type RoleTestDb,
  type SeededPersonas,
} from "@sumdoor/db/test/roles";
import { and, eq } from "drizzle-orm";
import superjson from "superjson";

import { dispatchConsumers } from "../../emission";
import { createGuardedExplicitContext, defaultConsoleJobLogger } from "../../jobs/context";
import { insertRow, mintAccount, storedSnapshot } from "../../ledger/__tests__/snapshot-fixture";
import { applyRuleChanges, checkRuleChanges, restoreRuleChanges } from "../../ledger/events";
import { budgetRows } from "../../ledger/read-contracts";
import { defaultActivityRegistry } from "../../notifications/registry";
import { undoActivity } from "../../notifications/undo";
import { endUnfinishedRun, run as worker } from "../jobs/apply";
import { RULE_APPLY, RULE_PREVIEW, RULE_PREVIEW_RESULT, RULE_UPDATE } from "../rule-contract";
import {
  applyRule,
  createRule,
  deleteRule,
  listRules,
  previewRule,
  run,
  updateRule,
} from "../rules";

let store: RoleTestDb;
let personas: SeededPersonas;
beforeAll(async () => {
  store = await openRoleTestDb();
  personas = await store.seededPersonas();
});
afterAll(() => store.close());
const ruleId = "00000000-0000-4000-8147-000000000001";
const id = "00000000-0000-4000-8146-000000000001";
const draft = {
  draftId: crypto.randomUUID(),
  name: "Tube",
  priority: 0,
  effectiveFrom: "2025-11-01",
  conditions: { all: [{ field: "description" as const, op: "contains" as const, value: "TFL" }] },
  actions: { displayName: "Public transport" },
};
const selected = { draft, transactionIds: [id] };
const noChildren = async () => {
  throw new Error("Unexpected child task");
};
const log = defaultConsoleJobLogger();

test("strict modes, predicates and actions reject ambiguous input", () => {
  for (const input of [
    {},
    { ruleId, draft },
    { ruleId, similarToTransactionId: id },
    { draft, transactionIds: [] },
    { draft, transactionIds: [id, id] },
  ])
    expect(RULE_PREVIEW.safeParse(input).success).toBe(false);
  for (const actions of [
    {},
    { displayName: " " },
    { kind: "transfer" },
    { flowType: "transfer" },
    { addTagIds: [id, id] },
    { addTagIds: [id], removeTagIds: [id] },
  ])
    expect(RULE_PREVIEW.safeParse({ draft: { ...draft, actions } }).success).toBe(false);
  for (const all of [
    [],
    [{ field: "description", op: "regex", value: "." }],
    [{ expression: "run()" }],
    [{ field: "amountMinor", min: 1 }],
    [{ field: "amountMinor", currency: "GBP", min: 1, max: -1 }],
  ]) {
    expect(RULE_PREVIEW.safeParse({ draft: { ...draft, conditions: { all } } }).success).toBe(
      false,
    );
  }
  expect(
    RULE_APPLY.safeParse({
      draft,
      mutationId: crypto.randomUUID(),
      previewRevision: "0".repeat(64),
    }).success,
  ).toBe(false);
});

function withOwner(work: (db: Db, spaceId: string) => Promise<void>) {
  return store.withRolledBackRole({ role: "authenticated", userId: personas.owner.userId }, (db) =>
    work(db, personas.owner.spaceId),
  );
}
test("[control:B14-REVISION] a stale draft, inaccessible ID or failed run insert leaves no draft", () =>
  withOwner(async (db, spaceId) => {
    const { previewRevision } = await previewRule(db, spaceId, selected);
    const request = { ...selected, previewRevision, mutationId: crypto.randomUUID() };
    expect(
      await previewRule(db, spaceId, { ...selected, similarToTransactionId: id }),
    ).toMatchObject({
      previewRevision,
      similarTransactions: expect.arrayContaining([
        expect.objectContaining({ id: expect.any(String) }),
      ]),
    });
    await expect(
      previewRule(db, spaceId, { ...selected, similarToTransactionId: crypto.randomUUID() }),
    ).rejects.toThrow();
    await expect(
      previewRule(db, spaceId, { ...selected, transactionIds: [crypto.randomUUID()] }),
    ).rejects.toThrow();
    await expect(
      applyRule(db, spaceId, { ...request, draft: { ...draft, name: "Different" } }),
    ).rejects.toThrow();
    await expect(
      db.transaction((tx) => applyRule(tx, spaceId, { ...request, mutationId: "bad" })),
    ).rejects.toThrow();
    await db
      .update(transactions)
      .set({ lockedFields: ["display_name"] })
      .where(eq(transactions.id, id));
    await expect(applyRule(db, spaceId, request)).rejects.toThrow();
    expect(await db.select().from(rules).where(eq(rules.id, draft.draftId))).toEqual([]);
    expect(
      await db.select().from(ruleRuns).where(eq(ruleRuns.mutationId, request.mutationId)),
    ).toEqual([]);
  }));

test(
  "I5_locked_fields_survive [control:B14-RUN] exact IDs and one audit survive a failed consumer and a retry",
  () =>
    withOwner(async (db, spaceId) => {
      const preview = await previewRule(db, spaceId, { ruleId });
      expect(preview.affectedCount).toBe(212);
      expect(preview.skipped.map((s) => s.reason)).toEqual(["locked", "held"]);
      const skippedRows = async () =>
        Promise.all(preview.skipped.map((row) => getTransactionById(db, spaceId, row.id)));
      const before = await skippedRows();
      expect(before).toMatchObject([{ lockedFields: ["category_id"] }, { status: "needs_review" }]);
      const request = {
        ruleId,
        previewRevision: preview.previewRevision,
        mutationId: crypto.randomUUID(),
      };
      const { runId } = await applyRule(db, spaceId, request);
      expect((await applyRule(db, spaceId, request)).events).toEqual([]);
      await expect(applyRule(db, spaceId, { ...request, transactionIds: [id] })).rejects.toThrow();
      const payload = { spaceId, ruleRunId: runId };
      const keys: string[] = [];
      const unregister = defaultActivityRegistry.registerConsumer({
        kind: "inline",
        event: "rule.applied",
        id: "test.delivery",
        async run({ idempotencyKey }) {
          keys.push(idempotencyKey);
          if (keys.length === 1) throw new Error("Retry");
        },
      });
      try {
        let writes = 0;
        const ctx = createGuardedExplicitContext<Db>({
          correlationId: runId,
          signal: new AbortController().signal,
          log,
          triggerTask: noChildren,
          triggerChildrenAndWait: async (children) => {
            expect(children).toMatchObject([{ id: "analytics.rollup", payload: { spaceId } }]);
            return {
              outcomes: [{ entityId: spaceId, ok: true, runId: "child", output: { spaceId } }],
              failedEntityIds: [],
            };
          },
          runTransaction: (work) =>
            inRole(db, { role: "sumdoor_service" }, (tx) => work(tx, noChildren)),
          async callApi(procedure, input) {
            expect(procedure).toBe("rules.run");
            expect(input).toEqual(payload);
            expect((await findRun(db, spaceId, runId))?.status).toBe("running");
            writes++;
            return inRole(db, { role: "sumdoor_service" }, (tx) =>
              run(tx, payload, applyRuleChanges),
            );
          },
        });
        await expect(worker(payload, ctx)).rejects.toThrow();
        await worker(payload, ctx);
        expect(writes).toBe(1);
        expect(keys).toHaveLength(2);
        expect(keys[0]).toBe(keys[1]);
        await endUnfinishedRun(payload, ctx, "cancelled");
        const completed = (await listRules(db, spaceId, runId)).run;
        expect(completed?.status).toBe("completed");
        expect(completed?.appliedIds).toEqual(preview.changes.map((c) => c.id));
        expect(completed?.skipped).toEqual(preview.skipped);
        expect(await skippedRows()).toEqual(before);
        expect(
          await db
            .select()
            .from(activities)
            .where(and(eq(activities.type, "rule_applied"), eq(activities.correlationId, runId))),
        ).toHaveLength(1);
        for (const persona of [personas.other, personas.admin]) {
          await inRole(
            db,
            { role: "authenticated", userId: persona.userId, aal: "aal2" },
            async (tx) => {
              await expect(listRules(tx, persona.spaceId, runId)).rejects.toThrow();
            },
          );
        }
      } finally {
        unregister();
      }
    }),
  30000,
);

for (const mode of ["timeout", "aborted", "cancelled", "stale"] as const)
  test("unfinished run guard for " + mode, () =>
    withOwner(async (db, spaceId) => {
      const { previewRevision } = await previewRule(db, spaceId, selected);
      const { runId } = await applyRule(db, spaceId, {
        ...selected,
        previewRevision,
        mutationId: crypto.randomUUID(),
      });
      const payload = { spaceId, ruleRunId: runId };
      const abort = new AbortController();
      const ctx = createGuardedExplicitContext<Db>({
        correlationId: runId,
        signal: abort.signal,
        log,
        triggerTask: noChildren,
        triggerChildrenAndWait: noChildren,
        runTransaction: (work) =>
          inRole(db, { role: "sumdoor_service" }, (tx) => work(tx, noChildren)),
        async callApi() {
          if (mode === "stale") {
            await db
              .update(transactions)
              .set({ displayName: "Edited" })
              .where(eq(transactions.id, id));
            return inRole(db, { role: "sumdoor_service" }, (tx) =>
              run(tx, payload, applyRuleChanges),
            );
          }
          throw new Error("timeout");
        },
      });
      if (mode === "aborted") abort.abort();
      if (mode === "cancelled") await endUnfinishedRun(payload, ctx, "cancelled");
      if (mode === "cancelled" || mode === "stale") await worker(payload, ctx);
      else await expect(worker(payload, ctx)).rejects.toThrow();
      const row = await findRun(db, spaceId, runId);
      expect(row).toMatchObject({
        status: "failed",
        ruleId: draft.draftId,
        affectedCount: 0,
        failureCode:
          mode === "timeout" ? "execution_failed" : mode === "stale" ? "stale_preview" : mode,
      });
      expect(
        (await db.select().from(transactions).where(eq(transactions.id, id)))[0]?.displayName,
      ).toBe(mode === "stale" ? "Edited" : null);
    }),
  );

test("uppercase category.deleted deactivates only matching definitions, replay and restore leave them inactive", () =>
  withOwner(async (db, spaceId) => {
    const categoryId = (await listRules(db, spaceId)).rules.find((r) => r.id === ruleId)?.actions
      .categoryId;
    if (!categoryId) throw new Error("Missing Category");
    const { draftId, ...details } = draft;
    expect(draftId).toBeTruthy();
    const { rule } = await createRule(db, spaceId, {
      ...details,
      conditions: { all: [{ field: "categoryId", values: [categoryId] }] },
    });
    const envelope = {
      spaceId,
      door: "trpc" as const,
      actorKind: "user" as const,
      actorId: personas.owner.userId,
      correlationId: crypto.randomUUID(),
    };
    for (const event of ["category.deleted", "category.deleted", "category.created"]) {
      expect(
        await dispatchConsumers(
          envelope,
          [{ event, payload: { categoryId: categoryId.toUpperCase() }, keyParts: [categoryId] }],
          { transact: (work) => work(db), triggerChildrenAndWait: noChildren, log },
        ),
      ).toEqual([]);
    }
    const saved = (await listRules(db, spaceId)).rules;
    expect(saved.find((r) => r.id === rule.id)).toEqual({ ...rule, active: false });
    expect(saved.find((r) => r.id === ruleId)?.active).toBe(false);
    expect(saved.find((r) => r.priority === 2)?.active).toBe(true);
  }));

async function approvedMerchant(db: Db) {
  const id = crypto.randomUUID();
  await inRole(db, { role: "sumdoor_service" }, async (tx) => {
    await tx.insert(merchants).values({ id, slug: id, canonicalName: id, status: "approved" });
  });
  return id;
}

for (const retired of [true, false])
  test(
    "Rule update ignores undefined superjson fields on " + (retired ? "deactivation" : "rename"),
    () =>
      withOwner(async (db, spaceId) => {
        const merchantId = await approvedMerchant(db);
        const { name, priority, effectiveFrom } = draft;
        const condition = { field: "amountMinor", currency: "EUR", max: 100 } as const;
        const { rule } = await createRule(db, spaceId, {
          name,
          priority,
          effectiveFrom,
          conditions: { all: [condition] },
          actions: { merchantId },
        });
        if (retired)
          await inRole(db, { role: "sumdoor_service" }, async (tx) => {
            await tx
              .update(merchants)
              .set({ status: "retired" })
              .where(eq(merchants.id, merchantId));
          });
        const patch = retired ? { active: false } : { name: "Renamed" };
        const input = superjson.serialize({
          id: rule.id,
          ...patch,
          actions: { ...rule.actions, displayName: undefined },
          conditions: { all: [{ ...condition, min: undefined }] },
        });
        const result = await updateRule(
          db,
          spaceId,
          RULE_UPDATE.parse(superjson.deserialize(input)),
        );
        expect(result.events[0]?.payload).toEqual({ ruleId: rule.id, fields: Object.keys(patch) });
        expect(result.rule).toStrictEqual({ ...rule, ...patch });
        expect((await listRules(db, spaceId)).rules.find((r) => r.id === rule.id)).toStrictEqual(
          result.rule,
        );
      }),
  );

for (const mode of ["active flag", "rename", "full definition"] as const)
  test("Rule deactivation with a retired Merchant using the " + mode, () =>
    withOwner(async (db, spaceId) => {
      const merchantId = await approvedMerchant(db);
      const { name, priority, effectiveFrom, conditions } = draft;
      const { rule } = await createRule(db, spaceId, {
        name,
        priority,
        effectiveFrom,
        conditions,
        actions: { merchantId },
      });
      expect(rule.active).toBe(true);
      await inRole(db, { role: "sumdoor_service" }, async (tx) => {
        await tx.update(merchants).set({ status: "retired" }).where(eq(merchants.id, merchantId));
      });
      const id = rule.id;
      const patch =
        mode === "full definition" ? rule : mode === "rename" ? { name: "Retired rule" } : {};
      const result = await updateRule(db, spaceId, { ...patch, id, active: false });
      const expected = { ...rule, ...patch, active: false };
      expect(result.rule).toEqual(expected);
      expect(result.events).toMatchObject([{ event: "rule.updated", payload: { ruleId: id } }]);
      await expect(updateRule(db, spaceId, { id, active: true })).rejects.toMatchObject({
        code: "FORBIDDEN",
      });
      expect((await listRules(db, spaceId)).rules.find((r) => r.id === id)).toEqual(expected);
    }),
  );

test("Rule deactivation cannot introduce a retired Merchant in a condition or action", () =>
  withOwner(async (db, spaceId) => {
    const merchantId = crypto.randomUUID();
    await inRole(db, { role: "sumdoor_service" }, async (tx) => {
      await tx.insert(merchants).values({
        id: merchantId,
        slug: merchantId,
        canonicalName: merchantId,
        status: "retired",
      });
    });
    for (const patch of [
      { actions: { merchantId } },
      { conditions: { all: [{ field: "merchantId" as const, values: [merchantId] }] } },
    ])
      await expect(
        updateRule(db, spaceId, { id: ruleId, active: false, ...patch }),
      ).rejects.toMatchObject({ code: "FORBIDDEN" });
    expect((await listRules(db, spaceId)).rules.find((r) => r.id === ruleId)?.active).toBe(true);
  }));

test("Merchant predicates and actions require approval and Undo restores all three evidence fields", () =>
  withOwner(async (db, spaceId) => {
    const merchantId = "b1800000-0000-4000-8000-000000000001";
    const unknown = crypto.randomUUID();
    for (const bad of [
      { ...draft, actions: { merchantId: unknown } },
      { ...draft, conditions: { all: [{ field: "merchantId" as const, values: [unknown] }] } },
    ])
      await expect(previewRule(db, spaceId, { draft: bad })).rejects.toThrow();
    const accepted = { ...selected, draft: { ...draft, actions: { merchantId } } };
    const result = await previewRule(db, spaceId, accepted);
    expect(result.changes).toEqual([{ id, actions: { merchantId } }]);
    const saved = await applyRuleChanges(db, spaceId, {
      runId: crypto.randomUUID(),
      changes: result.changes,
    });
    expect(saved.undo?.rows[0]?.before).toEqual({
      merchantId: null,
      merchantSource: null,
      merchantConfidence: null,
    });
    expect(saved.undo?.rows[0]?.after).toMatchObject({ merchantId, merchantSource: "user" });
    const byMerchant = await previewRule(db, spaceId, {
      ...selected,
      draft: { ...draft, conditions: { all: [{ field: "merchantId", values: [merchantId] }] } },
    });
    expect(byMerchant.affectedCount).toBe(1);
    const check = await checkRuleChanges(db, spaceId, saved.undo);
    if (!check.ok) throw new Error("Undo refused");
    await restoreRuleChanges(db, spaceId, check.prepared);
    expect((await previewRule(db, spaceId, accepted)).changes).toEqual(result.changes);
  }));

test("a removed Rule still reserves its ID for drafts in the same Space", () =>
  withOwner(async (db, spaceId) => {
    await db
      .update(rules)
      .set({ deletedAt: new Date().toISOString() })
      .where(and(eq(rules.spaceId, spaceId), eq(rules.id, ruleId)));
    await expect(
      previewRule(db, spaceId, { draft: { ...draft, draftId: ruleId } }),
    ).rejects.toMatchObject({ code: "CONFLICT", cause: { doorError: { reason: "draft_exists" } } });
  }));

test("an explicit visible Transaction before the start date is not a match", () =>
  withOwner(async (db, spaceId) => {
    const preview = await previewRule(db, spaceId, {
      ...selected,
      draft: { ...draft, effectiveFrom: "2027-01-01" },
    });
    expect(preview).toMatchObject({ affectedCount: 0, skipped: [{ id, reason: "no_match" }] });
  }));

for (const mode of [
  "inactive",
  "deleted",
  "category",
  "account",
  "tag",
  "date",
  "hidden",
  "writer",
] as const)
  test("rules.run records stale_preview after drift: " + mode, () =>
    withOwner(async (db, spaceId) => {
      const ref = crypto.randomUUID();
      if (mode === "category")
        await db.insert(categories).values({ id: ref, spaceId, name: "Fare", slug: ref });
      if (mode === "account")
        await db.insert(accounts).values({
          id: ref,
          spaceId,
          name: "Fare",
          currency: "GBP",
          kind: "checking",
          classification: "asset",
          manual: true,
        });
      if (mode === "tag") await db.insert(tags).values({ id: ref, spaceId, name: "Test fare" });
      const request = {
        ...selected,
        draft: {
          ...draft,
          conditions:
            mode === "account"
              ? { all: [{ field: "accountId" as const, values: [ref] }] }
              : draft.conditions,
          actions: {
            ...draft.actions,
            ...(mode === "tag"
              ? { addTagIds: [ref] }
              : mode === "category"
                ? { categoryId: ref }
                : {}),
          },
        },
      };
      const { previewRevision } = await previewRule(db, spaceId, request);
      const { runId, ruleId } = await applyRule(db, spaceId, {
        ...request,
        previewRevision,
        mutationId: crypto.randomUUID(),
      });
      if (mode === "inactive" || mode === "deleted")
        await db
          .update(rules)
          .set(mode === "inactive" ? { active: false } : { deletedAt: new Date().toISOString() })
          .where(and(eq(rules.spaceId, spaceId), eq(rules.id, ruleId)));
      if (mode === "category") await db.delete(categories).where(eq(categories.id, ref));
      if (mode === "account") await db.delete(accounts).where(eq(accounts.id, ref));
      if (mode === "tag") await db.delete(tags).where(eq(tags.id, ref));
      if (mode === "date" || mode === "hidden")
        await db
          .update(transactions)
          .set(
            mode === "date"
              ? { authorizedDate: "2025-10-31" }
              : { removedAt: new Date().toISOString() },
          )
          .where(eq(transactions.id, id));
      const reply = await inRole(db, { role: "sumdoor_service" }, async (tx) => {
        await tx.update(ruleRuns).set({ status: "running" }).where(eq(ruleRuns.id, runId));
        return run(tx, { spaceId, ruleRunId: runId }, async (writerDb, space, input) => {
          const result = await applyRuleChanges(writerDb, space, input);
          return mode === "writer" ? { ...result, appliedIds: [] } : result;
        });
      });
      expect(reply).toEqual({ ruleRunId: runId, affectedCount: 0 });
      expect(await findRun(db, spaceId, runId)).toMatchObject({
        status: "failed",
        failureCode: "stale_preview",
      });
      expect(
        (await db.select().from(transactions).where(eq(transactions.id, id)))[0]?.displayName,
      ).toBeNull();
    }),
  );

async function requestRule(db: Db, spaceId: string, input: Parameters<typeof previewRule>[2]) {
  const preview = RULE_PREVIEW_RESULT.parse(await previewRule(db, spaceId, input));
  const { runId } = await applyRule(db, spaceId, {
    ...input,
    previewRevision: preview.previewRevision,
    mutationId: crypto.randomUUID(),
  });
  const execute = (writer = applyRuleChanges) =>
    inRole(db, { role: "sumdoor_service" }, async (tx) => {
      await tx.update(ruleRuns).set({ status: "running" }).where(eq(ruleRuns.id, runId));
      return run(tx, { spaceId, ruleRunId: runId }, writer);
    });
  const undo = async () => {
    const [audit] = await db.select().from(activities).where(eq(activities.correlationId, runId));
    if (!audit) throw new Error("Missing Rule audit");
    await db.transaction((tx) =>
      undoActivity(
        tx,
        { kind: "user", userId: personas.owner.userId, spaceId, aal: "aal1" },
        audit.id,
        () => {},
        { requestId: crypto.randomUUID(), triggerAfterCommit: () => {} },
      ),
    );
    expect((await findRun(db, spaceId, runId))?.undo).toBeNull();
  };
  return { preview, execute, undo, runId };
}

for (const [action, direction, userConfirmed, expected] of [
  ["Category", "outflow", true, "essential_regular"],
  ["Category", "outflow", false, "discretionary_irregular"],
  ["Category", "inflow", true, "essential_regular"],
  ["Category", "inflow", false, "income"],
  ["Merchant", "outflow", true, "essential_regular"],
  ["Merchant", "inflow", true, "essential_regular"],
] as const)
  test(`${action} Rule preview and application classify an ${direction} and Splits with confirmation ${userConfirmed}`, () =>
    withOwner(async (db, spaceId) => {
      const [transport] = await db
        .select()
        .from(categories)
        .where(eq(categories.slug, "transport"));
      if (!transport) throw new Error("Missing Transport");
      const categoryId = transport.id;
      const accountId = await mintAccount(db, spaceId, "EUR");
      const amountMinor = direction === "outflow" ? -500 : 500;
      const row = { spaceId, accountId, amountMinor, currency: "EUR", rawDescription: "TFL pass" };
      const first = await insertRow(db, { ...row, bookedDate: "2026-09-30" });
      const merchantId = crypto.randomUUID();
      const actions = action === "Merchant" ? { merchantId } : { categoryId };
      const current = await insertRow(db, {
        ...row,
        flowType: action === "Merchant" ? "uncategorised" : "essential_regular",
      });
      const parts = [crypto.randomUUID(), crypto.randomUUID()].sort();
      await replaceTransactionSplits(
        db,
        spaceId,
        current,
        parts.map((id) => ({
          id,
          amountMinor: amountMinor / 2,
          categoryId,
          flowType: null,
        })),
      );
      await inRole(db, { role: "sumdoor_service" }, async (tx) => {
        if (action === "Merchant")
          await tx.insert(merchants).values({
            id: merchantId,
            slug: merchantId,
            canonicalName: merchantId,
            status: "approved",
          });
        await tx.insert(recurringSeries).values({
          spaceId,
          direction,
          nameKey: "pass",
          amountClusterId: first,
          matchRule: {
            name_key: "pass",
            amount_min_minor: 500,
            amount_max_minor: 500,
            day_window: 4,
          },
          evidenceIds: [first, current],
          memberTransactionIds: [first, current],
          primaryAccountId: accountId,
          cadence: "monthly",
          dayRule: { day: 30 },
          expectedMinor: 500,
          currency: "EUR",
          expectedTolerancePct: 2,
          lastSeen: "2026-10-30",
          status: "early_detection",
          importance: "subscription",
          userConfirmed,
        });
      });
      const { preview, execute, runId } = await requestRule(db, spaceId, {
        draft: { ...draft, actions },
        transactionIds: [current],
      });
      const result = await execute();
      const saved = await getTransactionById(db, spaceId, current);
      const splits = await listSplitsByTransaction(db, spaceId, current);
      expect({
        preview: preview.changes,
        result,
        flowType: saved?.flowType,
        splits: splits.map((part) => part.flowType),
      }).toEqual({
        preview: [
          {
            id: current,
            actions:
              userConfirmed && action === "Category" ? actions : { ...actions, flowType: expected },
            splitFlows: parts.map((id) => ({ id, flowType: expected })),
          },
        ],
        result: { ruleRunId: runId, affectedCount: 1 },
        flowType: expected,
        splits: [expected, expected],
      });
      expect(saved).toMatchObject(actions);
    }));

for (const mode of ["explicit", "derived", "edited"] as const)
  test("Category Rule revalidates the Flow type when " + mode, () =>
    withOwner(async (db, spaceId) => {
      const [transport] = await db
        .select()
        .from(categories)
        .where(eq(categories.slug, "transport"));
      if (!transport) throw new Error("Missing Transport");
      const categoryId = transport.id;
      const original = { categoryId: crypto.randomUUID(), flowType: "essential_regular" } as const;
      await db
        .insert(categories)
        .values({ id: original.categoryId, spaceId, name: "Fare", slug: original.categoryId });
      await db.update(transactions).set(original).where(eq(transactions.id, id));
      const read = () => getTransactionById(db, spaceId, id);
      const actions =
        mode === "derived" ? { categoryId } : { categoryId, flowType: original.flowType };
      const input = { ...selected, draft: { ...draft, actions } };
      if (mode === "edited") {
        const { previewRevision } = await previewRule(db, spaceId, input);
        await db.update(transactions).set({ displayName: "Edited" }).where(eq(transactions.id, id));
        await expect(
          applyRule(db, spaceId, { ...input, previewRevision, mutationId: crypto.randomUUID() }),
        ).rejects.toMatchObject({ cause: { doorError: { reason: "stale_preview" } } });
        expect(await read()).toMatchObject({ ...original, displayName: "Edited" });
        return;
      }
      const { preview, execute, undo, runId } = await requestRule(db, spaceId, input);
      const flowType = mode === "derived" ? "discretionary_irregular" : original.flowType;
      expect(preview.changes).toEqual([
        { id, actions: mode === "derived" ? { categoryId, flowType } : { categoryId } },
      ]);
      await execute();
      expect(await findRun(db, spaceId, runId)).toMatchObject({
        status: "completed",
        failureCode: null,
        appliedIds: [id],
      });
      expect(await read()).toMatchObject({ categoryId, flowType });
      await undo();
      expect(await read()).toMatchObject(original);
    }),
  );

const purchaseRate = {
  baseAmountMinor: 8358,
  baseCurrency: "GBP",
  fxRate: "0.8357800000",
  fxRateDate: "2026-10-29",
};
const creditRate = {
  baseAmountMinor: 8338,
  baseCurrency: "GBP",
  fxRate: "0.8338000000",
  fxRateDate: "2026-10-30",
};

async function purchaseFixture(
  db: Db,
  spaceId: string,
  creditAt: "from" | "to" | "later",
  lockedFields: string[] = [],
) {
  const from = crypto.randomUUID();
  const to = crypto.randomUUID();
  await inRole(db, { role: "sumdoor_service" }, async (tx) => {
    for (const id of [from, to])
      await tx.insert(merchants).values({ id, slug: id, canonicalName: id, status: "approved" });
  });
  const common = {
    spaceId,
    accountId: await mintAccount(db, spaceId, "EUR"),
    currency: "EUR",
    merchantSource: "exact" as const,
    merchantConfidence: 100,
  };
  const purchase = await insertRow(db, {
    ...common,
    merchantId: from,
    rawDescription: "TFL fare",
    bookedDate: purchaseRate.fxRateDate,
    ...purchaseRate,
    amountMinor: -20000,
    baseAmountMinor: -16716,
  });
  const credit = crypto.randomUUID();
  const addCredit = (
    merchantId: string,
    refund: boolean,
    rate = refund ? purchaseRate : creditRate,
  ) =>
    insertRow(db, {
      ...common,
      id: credit,
      merchantId,
      amountMinor: 10000,
      kind: refund ? "refund" : "standard",
      flowType: refund ? "refund" : "income",
      ...rate,
      lockedFields,
    });
  if (creditAt !== "later") await addCredit(creditAt === "from" ? from : to, creditAt === "from");
  const read = async () => {
    const [row] = await budgetRows(db, spaceId, { transactionIds: [credit] });
    const outflow = await getTransactionById(db, spaceId, purchase);
    return {
      merchantId: outflow?.merchantId,
      kind: row?.kind,
      flowType: row?.flowType,
      refundOfId: row?.refundOfId ?? null,
      snapshot: await storedSnapshot(db, credit),
    };
  };
  return { read, from, to, purchase, credit, common, addCredit };
}

async function purchaseRule(...args: Parameters<typeof purchaseFixture>) {
  const fixture = await purchaseFixture(...args);
  const [db, spaceId] = args;
  const request = await requestRule(db, spaceId, {
    draft: { ...draft, actions: { merchantId: fixture.to } },
    transactionIds: [fixture.purchase],
  });
  return { ...request, ...fixture };
}

for (const [moved, flowType, edit] of [
  ["purchase", "discretionary_irregular"],
  ["credit", "discretionary_irregular"],
  ["purchase", "refund"],
  ["credit", "refund"],
  ["purchase", "refund", "transfer"],
  ["credit", "refund", "income"],
] as const) {
  const outcome = edit ? "rejects a later change to " + edit : "restores " + flowType;
  test(`Rule Undo after a prior credit Flow type and a ${moved} move ${outcome}`, () =>
    withOwner(async (db, spaceId) => {
      const { read, purchase, credit, from, to } = await purchaseFixture(db, spaceId, "to");
      const first = await requestRule(db, spaceId, {
        draft: {
          ...draft,
          draftId: crypto.randomUUID(),
          conditions: { all: [{ field: "flowType", values: ["income"] }] },
          actions: { flowType },
        },
        transactionIds: [credit],
      });
      expect(await first.execute()).toMatchObject({ affectedCount: 1 });
      const before = await read();
      expect(before).toEqual({
        merchantId: from,
        kind: "standard",
        flowType,
        refundOfId: null,
        snapshot: creditRate,
      });
      const creditRow = () => getTransactionById(db, spaceId, credit);
      const original = { merchantId: to, lockedFields: [], flowTypeOverride: null };
      expect(await creditRow()).toMatchObject(original);
      const movePurchase = moved === "purchase";
      const merchantId = movePurchase ? to : from;
      const second = await requestRule(db, spaceId, {
        draft: {
          ...draft,
          conditions: { all: [{ field: "merchantId", values: [movePurchase ? from : to] }] },
          actions: { merchantId },
        },
        transactionIds: [movePurchase ? purchase : credit],
      });
      expect(await second.execute()).toMatchObject({ affectedCount: movePurchase ? 2 : 1 });
      expect(await read()).toEqual({
        merchantId,
        kind: "refund",
        flowType: "refund",
        refundOfId: purchase,
        snapshot: purchaseRate,
      });
      expect(await creditRow()).toMatchObject({ merchantId });
      if (edit) {
        await db.update(transactions).set({ flowType: edit }).where(eq(transactions.id, credit));
        const edited = await read();
        await expect(second.undo()).rejects.toMatchObject({
          cause: { doorError: { code: "CONFLICT", reason: "undo_stale" } },
        });
        expect(await read()).toEqual(edited);
        expect(await creditRow()).toMatchObject({ merchantId, flowType: edit });
        return;
      }
      await second.undo();
      expect(await read()).toEqual(before);
      expect(await creditRow()).toMatchObject(original);
    }));
}

for (const scenario of [
  "unchanged",
  "edited",
  "added",
  "replaced",
  "removed",
  "prior refund",
] as const)
  test("Rule Undo with a nullable credit Split Flow type (" + scenario + ")", () =>
    withOwner(async (db, spaceId) => {
      const priorRefund = scenario === "prior refund";
      const { purchase, credit, to, read } = await purchaseFixture(
        db,
        spaceId,
        priorRefund ? "from" : "to",
      );
      const part = { id: crypto.randomUUID(), amountMinor: 6000 };
      const other = { id: crypto.randomUUID(), amountMinor: 4000 };
      const splits = () => listSplitsByTransaction(db, spaceId, credit);
      await replaceTransactionSplits(db, spaceId, credit, [
        { ...part, flowType: null },
        { ...other, flowType: "discretionary_irregular" },
      ]);
      const original = await splits();
      expect(original.find((split) => split.id === part.id)?.flowType).toBeNull();
      const before = await read();
      const { execute, undo, runId } = await requestRule(db, spaceId, {
        draft: { ...draft, actions: { merchantId: to } },
        transactionIds: [purchase],
      });
      expect(await execute()).toMatchObject({ affectedCount: 2 });
      expect(await read()).toMatchObject({ kind: priorRefund ? "standard" : "refund" });
      const flowType = priorRefund ? "income" : "refund";
      expect(await splits()).toEqual(original.map((split) => ({ ...split, flowType })));
      if (scenario === "unchanged") {
        await undo();
        expect(await splits()).toEqual(original);
        expect(await read()).toEqual(before);
        return;
      }
      if (!priorRefund) {
        const edits = {
          edited: [
            { ...part, flowType: "essential_regular" },
            { ...other, flowType },
          ],
          added: [
            { ...part, amountMinor: 5000, flowType },
            { ...other, flowType },
            { amountMinor: 1000, flowType: "income" },
          ],
          replaced: [
            { amountMinor: part.amountMinor, flowType },
            { ...other, flowType },
          ],
          removed: [{ ...other, amountMinor: 10000, flowType }],
        } as const;
        await replaceTransactionSplits(db, spaceId, credit, edits[scenario]);
      }
      const current = await splits();
      const after = await read();
      const run = await findRun(db, spaceId, runId);
      await expect(undo()).rejects.toMatchObject({
        cause: { doorError: { code: "CONFLICT", reason: "undo_stale" } },
      });
      expect(await splits()).toEqual(current);
      expect(await read()).toEqual(after);
      expect(await findRun(db, spaceId, runId)).toEqual(run);
    }),
  );

for (const direction of ["loses", "gains"] as const) {
  const loses = direction === "loses";
  test("purchase Merchant Rule " + direction + " a refund match in preview, run and Undo", () =>
    withOwner(async (db, spaceId) => {
      const { preview, execute, undo, read, runId, from, to, purchase, credit } =
        await purchaseRule(db, spaceId, loses ? "from" : "to");
      const refund = {
        kind: "refund",
        flowType: "refund",
        refundOfId: purchase,
        snapshot: purchaseRate,
      } as const;
      const income = {
        kind: "standard",
        flowType: "income",
        refundOfId: null,
        snapshot: creditRate,
      } as const;
      const before = { merchantId: from, ...(loses ? refund : income) };
      const { flowType, ...derived } = loses ? income : refund;
      expect(await read()).toEqual(before);
      expect(preview.affectedCount).toBe(2);
      const ids = [credit, purchase].sort();
      expect(preview.changes.map((c) => c.id)).toEqual(ids);
      expect(preview.changes).toContainEqual({ id: purchase, actions: { merchantId: to } });
      expect(preview.changes).toContainEqual({ id: credit, actions: { flowType }, derived });
      expect(await execute()).toEqual({ ruleRunId: runId, affectedCount: 2 });
      const saved = await findRun(db, spaceId, runId);
      expect(saved).toMatchObject({ status: "completed", appliedIds: ids, targetIds: [purchase] });
      expect(await read()).toEqual({ merchantId: to, flowType, ...derived });
      await undo();
      expect(await read()).toEqual(before);
    }),
  );

  test(
    "purchase Merchant Rule rejects a stale dependent credit when it " + direction + " a match",
    () =>
      withOwner(async (db, spaceId) => {
        const { execute, read, runId, credit, purchase, preview } = await purchaseRule(
          db,
          spaceId,
          loses ? "from" : "to",
        );
        const before = await read();
        await db
          .update(transactions)
          .set({ displayName: "Edited" })
          .where(eq(transactions.id, credit));
        await expect(
          applyRule(db, spaceId, {
            ruleId: draft.draftId,
            transactionIds: [purchase],
            previewRevision: preview.previewRevision,
            mutationId: crypto.randomUUID(),
          }),
        ).rejects.toMatchObject({ cause: { doorError: { reason: "stale_preview" } } });
        expect(await execute()).toEqual({ ruleRunId: runId, affectedCount: 0 });
        expect(await findRun(db, spaceId, runId)).toMatchObject({
          status: "failed",
          failureCode: "stale_preview",
          undo: null,
        });
        expect(await read()).toEqual(before);
      }),
  );
}

for (const lock of ["kind", "flow_type", ...TRANSACTION_FX_SNAPSHOT_COLUMNS])
  test("purchase Merchant Rule respects the dependent credit lock on " + lock, () =>
    withOwner(async (db, spaceId) => {
      const { execute, read, undo, to, preview, credit } = await purchaseRule(db, spaceId, "from", [
        lock,
      ]);
      const before = await read();
      const flowType = lock === "kind" || lock === "flow_type" ? "refund" : "income";
      const derived = {
        kind: lock === "kind" ? "refund" : "standard",
        refundOfId: null,
        snapshot: lock === "kind" || lock === "flow_type" ? creditRate : purchaseRate,
      } as const;
      expect(preview.changes).toContainEqual({
        id: credit,
        actions: flowType === "income" ? { flowType } : {},
        derived,
      });
      expect(await execute()).toMatchObject({ affectedCount: 2 });
      expect(await read()).toEqual({ merchantId: to, flowType, ...derived });
      await undo();
      expect(await read()).toEqual(before);
    }),
  );

test("a dependent credit in the selection counts once and keeps a distinct revision", () =>
  withOwner(async (db, spaceId) => {
    const { purchase, credit, preview } = await purchaseRule(db, spaceId, "from");
    const both = await previewRule(db, spaceId, {
      ruleId: draft.draftId,
      transactionIds: [credit, purchase],
    });
    expect(both.skipped).toEqual([]);
    expect(both.changes).toEqual(preview.changes);
    expect(both.previewRevision).not.toBe(preview.previewRevision);
  }));

test("a credit edit between the worker preview and the row locks stops the entire Rule", () =>
  withOwner(async (db, spaceId) => {
    const { credit, runId, execute, read } = await purchaseRule(db, spaceId, "to");
    const before = await read();
    await execute(async (tx, space, input) => {
      await tx
        .update(transactions)
        .set({ displayName: "Edited" })
        .where(eq(transactions.id, credit));
      return applyRuleChanges(tx, space, input);
    });
    expect(await findRun(db, spaceId, runId)).toMatchObject({
      status: "failed",
      failureCode: "stale_preview",
      affectedCount: 0,
    });
    expect(await read()).toEqual(before);
  }));

test("a later lock on the credit prevents Undo from changing either Transaction", () =>
  withOwner(async (db, spaceId) => {
    const { credit, execute, undo, read } = await purchaseRule(db, spaceId, "to");
    await execute();
    const after = await read();
    await db
      .update(transactions)
      .set({ lockedFields: ["fx_rate"] })
      .where(eq(transactions.id, credit));
    await expect(undo()).rejects.toMatchObject({ cause: { doorError: { reason: "undo_stale" } } });
    expect(await read()).toEqual(after);
  }));

for (const arrival of ["credit at destination", "credit at source", "earlier purchase"] as const)
  test("Rule Undo rejects a refund change after a new " + arrival, () =>
    withOwner(async (db, spaceId) => {
      const earlier = arrival === "earlier purchase";
      const { execute, read, undo, runId, from, to, purchase, common, addCredit } =
        await purchaseRule(db, spaceId, earlier ? "to" : "later");
      expect(await execute()).toMatchObject({ affectedCount: earlier ? 2 : 1 });
      if (earlier) {
        await insertRow(db, {
          ...common,
          merchantId: to,
          bookedDate: "2026-10-28",
          amountMinor: -20000,
        });
      } else if (arrival === "credit at destination") await addCredit(to, true);
      else await addCredit(from, false);
      const after = await read();
      const refund = arrival !== "credit at source";
      expect(after).toEqual({
        merchantId: to,
        kind: refund ? "refund" : "standard",
        flowType: refund ? "refund" : "income",
        refundOfId: refund ? purchase : null,
        snapshot: refund ? purchaseRate : creditRate,
      });
      const saved = await findRun(db, spaceId, runId);
      await expect(undo()).rejects.toMatchObject({
        cause: { doorError: { reason: "undo_stale" } },
      });
      expect(await read()).toEqual(after);
      expect(await findRun(db, spaceId, runId)).toEqual(saved);
    }),
  );

test("Rule Undo restores a purchase when no credit has arrived", () =>
  withOwner(async (db, spaceId) => {
    const { execute, undo, from, purchase } = await purchaseRule(db, spaceId, "later");
    expect(await execute()).toMatchObject({ affectedCount: 1 });
    await undo();
    expect((await getTransactionById(db, spaceId, purchase))?.merchantId).toBe(from);
  }));

test("Rule Undo leaves a later credit on its own purchase", () =>
  withOwner(async (db, spaceId) => {
    const { execute, undo, read, common, addCredit, from, to } = await purchaseRule(
      db,
      spaceId,
      "later",
    );
    expect(await execute()).toMatchObject({ affectedCount: 1 });
    const other = await insertRow(db, {
      ...common,
      merchantId: to,
      ...creditRate,
      amountMinor: -10000,
      baseAmountMinor: -8338,
    });
    await addCredit(to, true, creditRate);
    const after = await read();
    expect(after.refundOfId).toBe(other);
    await undo();
    expect(await read()).toEqual({ ...after, merchantId: from });
  }));

test("[control:S7-SPACE] a Rule deletion rolls back and AAL2 confers no access to the owner's Rule", () =>
  withOwner(async (db, spaceId) => {
    const before = await listRules(db, spaceId);
    const audit = () =>
      db.select().from(activities).where(eq(activities.spaceId, spaceId)).orderBy(activities.id);
    const original = await audit();
    for (const { userId } of [personas.other, personas.admin]) {
      await inRole(db, { role: "authenticated", userId, aal: "aal2" }, async (tx) => {
        expect(await listRules(tx, spaceId)).toEqual({ rules: [], run: null });
        await expect(
          deleteRule(tx, spaceId, ruleId, () => {
            throw new Error("Unexpected effect");
          }),
        ).rejects.toMatchObject({ code: "FORBIDDEN" });
      });
    }
    await expect(
      db.transaction(async (tx) => {
        const event = await deleteRule(tx, spaceId, ruleId, () => {});
        expect(event).toMatchObject({
          event: "rule.deleted",
          keyParts: [ruleId],
          payload: { ruleId },
        });
        expect((await listRules(tx, spaceId)).rules.some((r) => r.id === ruleId)).toBe(false);
        throw new Error("Rollback deletion");
      }),
    ).rejects.toThrow("Rollback deletion");
    expect(await listRules(db, spaceId)).toEqual(before);
    expect(await audit()).toEqual(original);
  }));
