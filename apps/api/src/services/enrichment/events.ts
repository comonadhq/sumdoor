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
