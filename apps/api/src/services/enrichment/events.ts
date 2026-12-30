import type { Db } from "@sumdoor/db/queries/db";
import { LANE_B_ACTIVITY_TYPES, type LaneBActivityType } from "@sumdoor/db/vocabularies";
import { createServerTranslator, SOURCE_LOCALE } from "@sumdoor/i18n";

import {
  defineUndo,
  type EventRegistration,
  registerActivityEvents,
} from "../notifications/events";
import {
  CATEGORY_CREATED_UNDO,
  CATEGORY_DELETED_UNDO,
  CATEGORY_UPDATED_UNDO,
  categoryInverse,
  checkCategoryCreated,
  checkCategoryDeleted,
  checkCategoryUpdated,
  undoCategoryCreated,
  undoCategoryDeleted,
  undoCategoryUpdated,
} from "./categories";

const t = createServerTranslator({ locale: SOURCE_LOCALE, namespace: "categories" });

export const ENRICHMENT_LANE_B_EVENT_REGISTRATIONS = [
  {
    event: "category.created",
    handler: defineUndo({
      requiredScope: "categories.write",
      schema: CATEGORY_CREATED_UNDO,
      effect: ({ payload }) => t("undoCreatedEffect", { id: payload.categoryId }),
      check: checkCategoryCreated,
      inverse: async (db, spaceId, { undo }) =>
        categoryInverse(await undoCategoryCreated(db, spaceId, undo)),
    }),
    includeCorrelationIdInKey: true,
    activities: [{ type: "category_created", band: "audit", priority: 4 }],
  },
  {
    event: "category.updated",
    handler: defineUndo({
      requiredScope: "categories.write",
      schema: CATEGORY_UPDATED_UNDO,
      effect: ({ payload }) => t("undoUpdatedEffect", { id: payload.categoryId }),
      check: checkCategoryUpdated,
      inverse: async (db, spaceId, { undo }) =>
        categoryInverse(await undoCategoryUpdated(db, spaceId, undo)),
    }),
    includeCorrelationIdInKey: true,
    activities: [{ type: "category_updated", band: "audit", priority: 4 }],
  },
  {
    event: "category.deleted",
    handler: defineUndo({
      requiredScope: "categories.write",
      schema: CATEGORY_DELETED_UNDO,
      effect: ({ payload }) => t("undoDeletedEffect", { id: payload.categoryId }),
      check: checkCategoryDeleted,
      inverse: async (db, spaceId, { undo }) =>
        categoryInverse(await undoCategoryDeleted(db, spaceId, undo)),
    }),
    includeCorrelationIdInKey: true,
    activities: [{ type: "category_deleted", band: "audit", priority: 4 }],
  },
] as const satisfies readonly EventRegistration<LaneBActivityType>[];

registerActivityEvents(LANE_B_ACTIVITY_TYPES, ENRICHMENT_LANE_B_EVENT_REGISTRATIONS);

import { LANE_C_ACTIVITY_TYPES } from "@sumdoor/db/vocabularies";
import { z } from "zod";

import { categoryChanged, transactionsRestored } from "../jobs/enrichment";
import {
  ASSIGNMENT_ROWS,
  checkAssignmentRows,
  restoreAssignmentRows,
  restoredTransaction,
} from "../ledger/events";
import {
  IMPORT_RESTORED,
  MERCHANT_COLUMNS,
  RESOLUTION_BATCH_SIZE,
  resolutionRows,
} from "../ledger/read-contracts";
import { registerActivityConsumer } from "../notifications/events";
import { assignmentMergeWinners } from "../platform/read-contracts";
import { ALIAS_CHANGE, checkAlias, restoreAlias } from "./aliases";
import { enrichedEvent } from "./enrich";
import { merchantDisplayNames } from "./read-contracts";

async function restoredMerchantEvents(
  db: Db,
  spaceId: string,
  activityId: string,
  requestId: string,
  changed: string[],
) {
  const events = [];
  for (let i = 0; i < changed.length; i += RESOLUTION_BATCH_SIZE) {
    const transactionIds = changed.slice(i, i + RESOLUTION_BATCH_SIZE);
    const page = await resolutionRows(db, spaceId, { transactionIds });
    events.push(enrichedEvent([activityId, requestId], page));
  }
  return events;
}

const tMerchants = createServerTranslator({ locale: SOURCE_LOCALE, namespace: "ui" });
const staleAlias = { ok: false, refusal: { code: "CONFLICT", reason: "undo_stale" } } as const;
export const ENRICHMENT_LANE_C_EVENT_REGISTRATIONS = [
  {
    event: "merchant.submitted",
    activities: [{ type: "merchant_submitted", band: "audit", priority: 4 }],
  },
  {
    event: "merchant.assigned",
    includeCorrelationIdInKey: true,
    handler: defineUndo({
      requiredScope: "merchants.write",
      schema: z.object({
        id: z.guid(),
        payload: z.object({
          alias: z
            .object({
              revision: z
                .string()
                .regex(/^[0-9]+$/)
                .optional(),
            })
            .nullish(),
        }),
        undo: z.strictObject({ rows: ASSIGNMENT_ROWS, alias: ALIAS_CHANGE.nullable() }),
      }),
      effect: ({ undo }) => tMerchants("merchants.undo", { count: undo.rows.length }),
      check: async (db, spaceId, { id, payload, undo }) => {
        const winners = await assignmentMergeWinners(db, id);
        if (!(await checkAlias(db, spaceId, undo.alias, id, payload.alias?.revision)))
          return staleAlias;
        const names = await merchantDisplayNames(db, spaceId, [...winners.values()]);
        const rows = undo.rows.map((row) => {
          const { before } = row;
          const merchantId = before.merchantId && winners.get(before.merchantId);
          if (!merchantId || MERCHANT_COLUMNS.some((key) => before.lockedFields.includes(key)))
            return row;
          const displayName = before.lockedFields.includes("display_name")
            ? before.displayName
            : names.get(merchantId);
          if (displayName === undefined) throw new Error("Missing merge winner");
          return { ...row, before: { ...before, merchantId, displayName } };
        });
        const checked = await checkAssignmentRows(db, spaceId, rows);
        if (!checked.ok) return checked;
        return { ok: true, prepared: { rows, winners, locked: checked.prepared } };
      },
      inverse: async (db, spaceId, { id, undo }, { requestId }, { rows, winners, locked }) => {
        if (undo.alias) await restoreAlias(db, spaceId, undo.alias, winners);
        const restored = await restoreAssignmentRows(db, spaceId, rows, locked);
        if (!restored.ok || !winners.size) return restored;
        const changed = rows
          .filter(
            ({ before, after }) =>
              before.merchantId !== after.merchantId || before.displayName !== after.displayName,
          )
          .map((row) => row.id);
        const events = await restoredMerchantEvents(db, spaceId, id, requestId, changed);
        return { ok: true, events };
      },
    }),
    activities: [{ type: "merchant_assigned", band: "audit", priority: 4 }],
  },
  {
    event: "transaction.enriched",
    activities: [{ type: "transactions_enriched", band: "audit", priority: 4 }],
  },
] as const;
registerActivityEvents(LANE_C_ACTIVITY_TYPES, ENRICHMENT_LANE_C_EVENT_REGISTRATIONS);

const categoryEdit = z.object({ categoryId: z.guid(), fields: z.array(z.string()) });

registerActivityConsumer({
  event: "transaction.canonical_moved",
  id: "merchants.apply_merge",
  kind: "inline",
  async run({ envelope, event }, runtime) {
    if (event.payload.direction !== "undo") return;
    const { canonicalId, loserId } = z
      .object({ canonicalId: z.guid(), loserId: z.guid() })
      .parse(event.payload);
    for (const transactionId of new Set([canonicalId, loserId]))
      await transactionsRestored(envelope, { transactionId }, runtime);
  },
});

registerActivityConsumer({
  event: "import.restored",
  id: "merchants.apply_merge",
  kind: "inline",
  async run({ envelope, event }, runtime) {
    const source = IMPORT_RESTORED.parse(event.payload);
    await transactionsRestored(envelope, source, runtime);
  },
});

registerActivityConsumer({
  event: "transaction.updated",
  id: "merchants.apply_merge",
  kind: "inline",
  async run({ envelope, event }, runtime) {
    if (event.undo !== null) return;
    const source = restoredTransaction(event.payload);
    if (source) await transactionsRestored(envelope, source, runtime);
  },
});

registerActivityConsumer({
  event: "transaction.posted",
  id: "ledger.enrich",
  kind: "task",
  payload({ envelope: { spaceId }, event: { payload } }) {
    const { importBatchId, syncRunId } = payload;
    if (
      [importBatchId, syncRunId, payload.transactionId].filter((id) => id !== undefined).length > 1
    )
      throw new Error("ambiguous posted Transaction source");
    if (importBatchId !== undefined)
      return { spaceId, importBatchId: z.string().parse(importBatchId) };
    if (syncRunId !== undefined) return { spaceId, syncRunId: z.string().parse(syncRunId) };
    const posted = payload.postedIds;
    const transactionId =
      payload.transactionId ??
      (Array.isArray(posted) && posted.length === 1 ? posted[0] : undefined);
    if (typeof transactionId !== "string") throw new Error("missing posted Transaction ID");
    return { spaceId, transactionId };
  },
});
registerActivityConsumer({
  event: "category.updated",
  id: "ledger.enrich",
  kind: "inline",
  async run({ envelope, event }, runtime) {
    const { categoryId, fields } = categoryEdit.parse(event.payload);
    if (fields.includes("flowTypeDefault")) await categoryChanged(envelope, categoryId, runtime);
  },
});

import {
  findRun,
  lockRule,
  lockRuleOrder,
  orderedRules,
  restoreRule,
  runWhere,
} from "@sumdoor/db/queries/rules";
import { ruleRuns, rules } from "@sumdoor/db/schema";
import { LANE_A_ACTIVITY_TYPES, type LaneAActivityType } from "@sumdoor/db/vocabularies";
import { and, eq, inArray } from "drizzle-orm";

import { checkRuleChanges, restoreRuleChanges } from "../ledger/events";
import { RULE } from "./rule-contract";
import { resolveRuleMerchants, ruleDefinition, ruleReferences } from "./rule-references";

const tRules = createServerTranslator({ locale: SOURCE_LOCALE, namespace: "rules" });
const staleRule = { ok: false, refusal: { code: "CONFLICT", reason: "undo_stale" } } as const;
export const ENRICHMENT_LANE_A_EVENT_REGISTRATIONS = [
  { event: "rule.created", activities: [{ type: "rule_created", band: "audit", priority: 4 }] },
  {
    event: "rule.updated",
    includeCorrelationIdInKey: true,
    activities: [{ type: "rule_updated", band: "audit", priority: 4 }],
  },
  {
    event: "rule.apply_requested",
    activities: [{ type: "rule_apply_requested", band: "audit", priority: 4 }],
  },
  {
    event: "rule.applied",
    activities: [{ type: "rule_applied", band: "audit", priority: 4 }],
    handler: defineUndo({
      requiredScope: "rules.write",
      schema: z.object({ id: z.guid(), undo: z.object({ ruleRunId: z.guid() }) }),
      effect: () => tRules("undoEffect"),
      async check(db, spaceId, { id, undo }) {
        const row = await findRun(db, spaceId, undo.ruleRunId, true);
        const winners = await assignmentMergeWinners(db, id);
        return checkRuleChanges(db, spaceId, row?.undo, winners);
      },
      async inverse(db, spaceId, { id, undo }, { requestId }, prepared) {
        const changed = await restoreRuleChanges(db, spaceId, prepared);
        await db.update(ruleRuns).set({ undo: null }).where(runWhere(spaceId, undo.ruleRunId));
        const events = await restoredMerchantEvents(db, spaceId, id, requestId, changed);
        return { ok: true, events };
      },
    }),
  },
  {
    event: "rule.deleted",
    includeCorrelationIdInKey: true,
    activities: [{ type: "rule_deleted", band: "audit", priority: 4 }],
    handler: defineUndo({
      requiredScope: "rules.write",
      schema: z.object({
        payload: z.object({ ruleId: z.guid() }),
        undo: z.strictObject({ deletedAt: z.string(), updatedAt: z.string() }),
      }),
      effect: ({ payload }) => tRules("undoDeletedEffect", { id: payload.ruleId }),
      async check(db, spaceId, { payload, undo }) {
        const row = await lockRule(db, spaceId, payload.ruleId);
        if (!row || row.deletedAt !== undo.deletedAt || row.updatedAt !== undo.updatedAt)
          return staleRule;
        if (row.active) {
          const [rule] = await resolveRuleMerchants(db, spaceId, [ruleDefinition(row)]);
          if (!rule || !(await ruleReferences(db, spaceId, rule, "write"))) return staleRule;
        }
        return { ok: true, prepared: row.id };
      },
      async inverse(db, spaceId, { undo }, _hooks, ruleId) {
        if (!(await restoreRule(db, spaceId, ruleId, undo.deletedAt, undo.updatedAt)))
          return staleRule;
        return {
          ok: true,
          events: [{ event: "rule.restored", keyParts: [ruleId], payload: { ruleId }, undo: null }],
        };
      },
    }),
  },
  {
    event: "rule.restored",
    includeCorrelationIdInKey: true,
    activities: [{ type: "rule_restored", band: "audit", priority: 4 }],
  },
] as const satisfies readonly EventRegistration<LaneAActivityType>[];
registerActivityEvents(LANE_A_ACTIVITY_TYPES, ENRICHMENT_LANE_A_EVENT_REGISTRATIONS);

registerActivityConsumer({
  event: "category.deleted",
  id: "rules.deactivate",
  kind: "inline",
  async run({ envelope: { spaceId }, event }, runtime) {
    const categoryId = z.guid().toLowerCase().parse(event.payload.categoryId);
    await runtime.transact(async (db) => {
      await lockRuleOrder(db, spaceId);
      const matches = (await orderedRules(db, spaceId)).filter((row) => {
        if (!row.active) return false;
        const { actions, conditions } = RULE.pick({ actions: true, conditions: true }).parse({
          actions: row.actions,
          conditions: row.conditions,
        });
        return (
          actions.categoryId === categoryId ||
          conditions.all.some((c) => c.field === "categoryId" && c.values.includes(categoryId))
        );
      });
      if (matches.length)
        await db
          .update(rules)
          .set({ active: false })
          .where(
            and(
              eq(rules.spaceId, spaceId),
              inArray(
                rules.id,
                matches.map((row) => row.id),
              ),
            ),
          );
    });
  },
});
