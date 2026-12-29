import { afterAll, beforeAll, expect, test } from "bun:test";

import { type Db } from "@sumdoor/db/queries/db";
import { findRun } from "@sumdoor/db/queries/rules";
import {
  accounts,
  activities,
  categories,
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

import { dispatchConsumers } from "../../emission";
import { createGuardedExplicitContext, defaultConsoleJobLogger } from "../../jobs/context";
import { applyRuleChanges, checkRuleChanges, restoreRuleChanges } from "../../ledger/events";
import { defaultActivityRegistry } from "../../notifications/registry";
import { endUnfinishedRun, run as worker } from "../jobs/apply";
import { RULE_APPLY, RULE_PREVIEW } from "../rule-contract";
import { applyRule, createRule, listRules, previewRule, run } from "../rules";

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
    await expect(
      previewRule(db, spaceId, { ...selected, similarToTransactionId: id }),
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
  "[control:B14-RUN] exact IDs and one audit survive a failed consumer and a retry",
  () =>
    withOwner(async (db, spaceId) => {
      const preview = await previewRule(db, spaceId, { ruleId });
      expect(preview.affectedCount).toBe(212);
      expect(preview.skipped.map((s) => s.reason)).toEqual(["locked", "held"]);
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
          triggerChildrenAndWait: noChildren,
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

test("category.deleted deactivates only matching definitions, replay and restore leave them inactive", () =>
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
          [{ event, payload: { categoryId }, keyParts: [categoryId] }],
          { transact: (work) => work(db), triggerChildrenAndWait: noChildren, log },
        ),
      ).toEqual([]);
    }
    const saved = (await listRules(db, spaceId)).rules;
    expect(saved.find((r) => r.id === rule.id)).toEqual({ ...rule, active: false });
    expect(saved.find((r) => r.id === ruleId)?.active).toBe(false);
    expect(saved.find((r) => r.priority === 2)?.active).toBe(true);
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
        await db
          .insert(accounts)
          .values({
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
