import { LANE_A_ACTIVITY_TYPES, type LaneAActivityType } from "@sumdoor/db/vocabularies";
import { type EventRegistration, registerActivityEvents } from "../notifications/events";

/* ═══ Lane A — ledger & rhythm ═══════════════════════════════════════════════════════════════ */

/** Lane A Ledger domain events registered in the in-process activity handler registry (ADR 0019 D1). */
export const LEDGER_LANE_A_EVENT_REGISTRATIONS: readonly EventRegistration<LaneAActivityType>[] = [
  {
    event: "account.created",
    activities: [{ type: "account_created", band: "audit", priority: 4 }],
  },
  {
    event: "account.updated",
    includeCorrelationIdInKey: true,
    activities: [{ type: "account_updated", band: "audit", priority: 4 }],
  },
  {
    event: "wallet.created",
    activities: [{ type: "wallet_created", band: "audit", priority: 4 }],
  },
  {
    event: "wallet.updated",
    includeCorrelationIdInKey: true,
    activities: [{ type: "wallet_updated", band: "audit", priority: 4 }],
  },
  {
    event: "tag.created",
    activities: [{ type: "tag_created", band: "audit", priority: 4 }],
  },
  {
    event: "transaction.updated",
    includeCorrelationIdInKey: true,
    activities: [{ type: "transaction_updated", band: "audit", priority: 4 }],
  },
];

registerActivityEvents(LANE_A_ACTIVITY_TYPES, LEDGER_LANE_A_EVENT_REGISTRATIONS);

/* ═══ Lane B — connections & budgets ═════════════════════════════════════════════════════════ */

/* ═══ Lane C — FX, merchants, inbox & agentic ═══════════════════════════════════════════════ */
