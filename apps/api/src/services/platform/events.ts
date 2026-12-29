import { LANE_C_ACTIVITY_TYPES } from "@sumdoor/db/vocabularies";

import { registerActivityEvents } from "../notifications/events";

export const PLATFORM_EVENT_REGISTRATIONS = [
  {
    event: "merchant.approved",
    activities: [{ type: "merchant_approved", band: "notify", priority: 3 }],
  },
  {
    event: "merchant.rejected",
    activities: [{ type: "merchant_rejected", band: "notify", priority: 3 }],
  },
  {
    event: "merchant.retired",
    activities: [{ type: "merchant_retired", band: "audit", priority: 4 }],
  },
  {
    event: "merchant.merged",
    activities: [{ type: "merchant_merged", band: "audit", priority: 4 }],
  },
  {
    event: "merchant.updated",
    includeCorrelationIdInKey: true,
    activities: [{ type: "merchant_updated", band: "audit", priority: 4 }],
  },
] as const;

registerActivityEvents(LANE_C_ACTIVITY_TYPES, PLATFORM_EVENT_REGISTRATIONS);
