import { LANE_B_ACTIVITY_TYPES, type LaneBActivityType } from "@sumdoor/db/vocabularies";

import { type EventRegistration, registerActivityEvents } from "../notifications/events";

export const ENRICHMENT_LANE_B_EVENT_REGISTRATIONS = [
  {
    event: "category.created",
    includeCorrelationIdInKey: true,
    activities: [{ type: "category_created", band: "audit", priority: 4 }],
  },
  {
    event: "category.updated",
    includeCorrelationIdInKey: true,
    activities: [{ type: "category_updated", band: "audit", priority: 4 }],
  },
  {
    event: "category.deleted",
    includeCorrelationIdInKey: true,
    activities: [{ type: "category_deleted", band: "audit", priority: 4 }],
  },
] as const satisfies readonly EventRegistration<LaneBActivityType>[];

registerActivityEvents(LANE_B_ACTIVITY_TYPES, ENRICHMENT_LANE_B_EVENT_REGISTRATIONS);
