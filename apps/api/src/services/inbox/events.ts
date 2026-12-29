import { LANE_C_ACTIVITY_TYPES } from "@sumdoor/db/vocabularies";

import { registerActivityEvents } from "../notifications/events";

registerActivityEvents(LANE_C_ACTIVITY_TYPES, [
  {
    event: "inbox.received",
    includeCorrelationIdInKey: true,
    activities: [{ type: "inbox_received", band: "audit", priority: 4 }],
  },
  {
    event: "receipt.extracted",
    activities: [{ type: "receipt_extracted", band: "audit", priority: 4 }],
  },
]);
