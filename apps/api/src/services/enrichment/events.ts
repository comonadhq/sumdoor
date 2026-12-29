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

import { categoryChanged } from "../jobs/enrichment";
import { ASSIGNMENT_ROWS, checkAssignmentRows, restoreAssignmentRows } from "../ledger/events";
import { registerActivityConsumer } from "../notifications/events";
import { ALIAS_CHANGE, checkAlias, restoreAlias } from "./aliases";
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
        if (!(await checkAlias(db, spaceId, undo.alias, id, payload.alias?.revision)))
          return staleAlias;
        return checkAssignmentRows(db, spaceId, undo.rows);
      },
      inverse: async (db, spaceId, { undo }, _hooks, locked) => {
        if (undo.alias) await restoreAlias(db, spaceId, undo.alias);
        return restoreAssignmentRows(db, spaceId, undo.rows, locked);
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
