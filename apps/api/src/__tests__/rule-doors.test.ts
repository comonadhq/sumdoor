import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";

import {
  accounts,
  activities,
  ruleRuns,
  rules,
  tags,
  transactions,
  transactionTags,
} from "@sumdoor/db/schema";
import { eq } from "drizzle-orm";

import { asService } from "../api/roles";
import { CATEGORY } from "../services/enrichment/categories";
import {
  RULE,
  RULE_PREVIEW_RESULT,
  RULE_REQUEST,
  RULES_RESULT,
} from "../services/enrichment/rule-contract";
import { jobDispatcherOf } from "../services/jobs/dispatcher-of";
import { dataOf, DOORS, type FourDoors, openFourDoors, refusalOf } from "./four-doors";
import { openDatabase } from "./harness";

const database = openDatabase();
let doors: FourDoors;
const home = { homeCountry: "GB", baseCurrency: "GBP" };
beforeAll(async () => {
  doors = await openFourDoors(database);
});
afterAll(async () => {
  await doors.close();
  await database.$client.end();
});

async function createFare(spaceId: string) {
  const accountId = crypto.randomUUID();
  const tagId = crypto.randomUUID();
  const id = crypto.randomUUID();
  await asService(database, "read write", async (db) => {
    await db.insert(accounts).values({
      id: accountId,
      spaceId,
      kind: "checking",
      classification: "asset",
      currency: "GBP",
      name: "Fares",
      manual: true,
    });
    await db.insert(tags).values({ id: tagId, spaceId, name: "Commute" });
    await db.insert(transactions).values({
      id,
      accountId,
      spaceId,
      bookedDate: "2026-10-01",
      currency: "GBP",
      amountMinor: -200,
      manual: true,
      status: "posted",
      rawDescription: "TFL FARE",
      baseAmountMinor: -200,
      baseCurrency: "GBP",
      fxRate: "1.0000000000",
      fxRateDate: "2026-10-01",
    });
  });
  return { id, tagId };
}

for (const door of DOORS)
  test(`Rules persist, preview, apply, replay and Undo through ${door}`, async () => {
    const owner = await doors.mintPerson("rules-" + door, home);
    const { spaceId } = owner;
    const { id, tagId } = await createFare(spaceId);
    const bearer = await doors.mintKey(owner, [
      "rules.read",
      "rules.write",
      "transactions.read",
      "notifications.write",
    ]);
    const call = async (procedure: string, input: Record<string, unknown>, key = bearer) =>
      dataOf(await doors.call(door, { procedure, input, bearer: key }));
    const definition = {
      name: "Fares",
      priority: 2,
      effectiveFrom: "2026-01-01",
      conditions: { all: [{ field: "description", op: "prefix", value: "TFL" }] },
      actions: { displayName: "Transit", addTagIds: [tagId] },
    };
    const persisted = RULE.parse(await call("rules.create", definition));
    const ruleId = persisted.id;
    const preview = RULE_PREVIEW_RESULT.parse(await call("rules.preview", { ruleId }));
    expect(preview.affectedCount).toBe(1);
    const request = {
      ruleId,
      previewRevision: preview.previewRevision,
      mutationId: crypto.randomUUID(),
    };
    const receipt = RULE_REQUEST.parse(await call("rules.applyRule", request));
    expect(await call("rules.applyRule", request)).toEqual(receipt);
    const { runId } = receipt;
    const read = await doors.mintKey(owner, ["rules.read"]);
    const status = await doors.mintKey(owner, ["transactions.read"]);
    const result = RULES_RESULT.parse(await call("rules.list", { runId }, read));
    expect(result.run).toMatchObject({ status: "completed", appliedIds: [id], affectedCount: 1 });
    expect(await call("job.status", { kind: "rule_run", id: runId }, status)).toEqual({
      kind: "rule_run",
      status: "completed",
    });
    for (const [procedure, input, key] of [
      ["job.status", { kind: "rule_run", id: runId }, read],
      ["rules.list", { runId }, status],
    ] as const) {
      const refused = await doors.call(door, { procedure, input, bearer: key });
      expect(refused.ok).toBe(false);
    }
    const stored = () =>
      asService(database, "read only", async (db) => ({
        name: (await db.select().from(transactions).where(eq(transactions.id, id)))[0]?.displayName,
        linked: await db
          .select()
          .from(transactionTags)
          .where(eq(transactionTags.transactionId, id)),
        audit: await db.select().from(activities).where(eq(activities.spaceId, spaceId)),
      }));
    const saved = await stored();
    expect(saved.name).toBe("Transit");
    expect(saved.linked).toHaveLength(1);
    expect(saved.audit.filter((a) => a.type === "transaction_updated")).toHaveLength(0);
    const applied = saved.audit.filter((a) => a.type === "rule_applied");
    expect(applied).toHaveLength(1);
    const activity = applied[0];
    if (!activity) throw new Error("Missing audit");
    dataOf(
      await doors.confirmed(door, {
        procedure: "activities.undo",
        input: { id: activity.id },
        bearer,
      }),
    );
    expect(await stored()).toMatchObject({ name: null, linked: [] });
    if (door === "trpc") {
      const update = (patch: Record<string, unknown>) =>
        doors.call(door, {
          procedure: "rules.update",
          input: { id: ruleId, name: undefined, ...patch },
          bearer,
        });
      const empty = await update({});
      const changed = await update({ active: false });
      expect([empty, changed]).toMatchObject([
        { ok: false, status: 400, refusal: { code: "BAD_REQUEST" } },
        { ok: true, data: { name: definition.name, active: false } },
      ]);
    } else {
      expect(await call("rules.update", { id: ruleId, active: false })).toMatchObject({
        active: false,
      });
    }
    const draft = { ...definition, draftId: crypto.randomUUID(), priority: 1 };
    const selected = { draft, transactionIds: [id] };
    const draftPreview = RULE_PREVIEW_RESULT.parse(await call("rules.preview", selected));
    expect(draftPreview).toMatchObject({ draftId: draft.draftId, affectedCount: 1 });
    const apply = {
      ...selected,
      previewRevision: draftPreview.previewRevision,
      mutationId: crypto.randomUUID(),
    };
    if (door === "rest") {
      for (const when of ["before", "after"]) {
        const failure = spyOn(jobDispatcherOf(database), "triggerAfterCommit").mockImplementation(
          (enqueue) => {
            if (when === "before") throw new Error("Registration failure");
            enqueue(async () => {
              throw new Error("Dispatch failure");
            });
          },
        );
        try {
          const failed = await doors.call(door, {
            procedure: "rules.applyRule",
            input: apply,
            bearer,
          });
          expect(failed.ok).toBe(false);
        } finally {
          failure.mockRestore();
        }
        const rows = await asService(database, "read only", async (db) => ({
          drafts: await db.select().from(rules).where(eq(rules.id, draft.draftId)),
          runs: await db.select().from(ruleRuns).where(eq(ruleRuns.mutationId, apply.mutationId)),
        }));
        const count = when === "before" ? 0 : 1;
        expect(rows.drafts).toHaveLength(count);
        expect(rows.runs).toHaveLength(count);
        const after = await stored();
        expect(after.audit.filter((a) => a.type === "rule_apply_requested")).toHaveLength(
          1 + count,
        );
        expect(after.audit.filter((a) => a.type === "rule_created")).toHaveLength(1 + count);
        expect(after.name).toBeNull();
        if (when === "after") {
          expect(rows.runs[0]).toMatchObject({ status: "failed", failureCode: "dispatch_failed" });
          expect(await call("rules.applyRule", apply)).toMatchObject({ runId: rows.runs[0]?.id });
        }
      }
      await call("rules.update", { id: draft.draftId, active: false });
      draft.draftId = crypto.randomUUID();
      apply.mutationId = crypto.randomUUID();
      apply.previewRevision = RULE_PREVIEW_RESULT.parse(
        await call("rules.preview", selected),
      ).previewRevision;
    }
    const created = RULE_REQUEST.parse(await call("rules.applyRule", apply));
    expect(created.ruleId).toBe(draft.draftId);
    expect(await call("rules.applyRule", apply)).toEqual(created);
    expect(
      RULES_RESULT.parse(await call("rules.list", { runId: created.runId })).run?.appliedIds,
    ).toEqual([id]);
    if (door === "rest") {
      const foreign = await doors.mintPerson("rules-foreign", home);
      const foreignKey = await doors.mintKey(foreign, ["rules.read", "rules.write"]);
      expect(
        refusalOf(
          await doors.call(door, { procedure: "rules.list", input: { runId }, bearer: foreignKey }),
        ).code,
      ).toBe("FORBIDDEN");
      expect(
        refusalOf(
          await doors.call(door, {
            procedure: "rules.preview",
            input: { ruleId },
            bearer: foreignKey,
          }),
        ).code,
      ).toBe("FORBIDDEN");
      expect(
        (
          await doors.call(door, {
            procedure: "rules.applyRule",
            input: apply,
            bearer: foreignKey,
          })
        ).ok,
      ).toBe(false);
      const fare = await createFare(foreign.spaceId);
      for (const draftId of [crypto.randomUUID(), ruleId]) {
        const otherDraft = { ...definition, draftId, actions: { displayName: "Other fares" } };
        const otherPreview = RULE_PREVIEW_RESULT.parse(
          await call("rules.preview", { draft: otherDraft, transactionIds: [fare.id] }, foreignKey),
        );
        const answer = await doors.call(door, {
          procedure: "rules.applyRule",
          input: {
            draft: otherDraft,
            transactionIds: [fare.id],
            previewRevision: otherPreview.previewRevision,
            mutationId: draftId === ruleId ? apply.mutationId : crypto.randomUUID(),
          },
          bearer: foreignKey,
        });
        expect(answer).toMatchObject({ ok: true, data: { ruleId: draftId } });
        expect(RULE_REQUEST.parse(dataOf(answer)).runId).not.toBe(created.runId);
      }
    }
  });

test("deleting a Category deactivates both uses and Undo restores only the Category", async () => {
  const owner = await doors.mintPerson("rule-category", home);
  const bearer = await doors.mintKey(owner, [
    "categories.write",
    "rules.write",
    "rules.read",
    "notifications.write",
  ]);
  const call = async (procedure: string, input: Record<string, unknown>) =>
    dataOf(await doors.call("rest", { procedure, input, bearer }));
  const { id } = CATEGORY.parse(await call("categories.create", { name: "Transport" }));
  const saved: ReturnType<typeof RULE.parse>[] = [];
  for (const byCondition of [true, false]) {
    saved.push(
      RULE.parse(
        await call("rules.create", {
          name: byCondition ? "From" : "To",
          priority: 1,
          effectiveFrom: "2026-01-01",
          conditions: {
            all: [
              byCondition
                ? { field: "categoryId", values: [id] }
                : { field: "currency", values: ["GBP"] },
            ],
          },
          actions: byCondition ? { displayName: "Trip" } : { categoryId: id },
        }),
      ),
    );
  }
  dataOf(await doors.confirmed("rest", { procedure: "categories.delete", input: { id }, bearer }));
  const check = async () => {
    const found = RULES_RESULT.parse(await call("rules.list", {}));
    expect(found.rules).toHaveLength(2);
    for (const rule of saved) expect(found.rules).toContainEqual({ ...rule, active: false });
  };
  await check();
  const audit = await asService(database, "read only", (db) =>
    db.select().from(activities).where(eq(activities.spaceId, owner.spaceId)),
  );
  const removed = audit.find((a) => a.type === "category_deleted");
  if (!removed) throw new Error("Missing Category audit");
  dataOf(
    await doors.confirmed("rest", {
      procedure: "activities.undo",
      input: { id: removed.id },
      bearer,
    }),
  );
  await check();
});
