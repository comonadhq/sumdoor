import {
  LANE_A_ACTIVITY_TYPES,
  LANE_C_ACTIVITY_TYPES,
  type LaneAActivityType,
  type LaneCActivityType,
} from "@sumdoor/db/vocabularies";

import {
  defineUndo,
  type EventRegistration,
  registerActivityEvents,
} from "../notifications/events";
import {
  checkTransactionUndo,
  revertTransaction,
  TRANSACTION_UNDO,
  transactionUndoEffect,
} from "./transactions";

export type { DomainEvent, JsonObject } from "@sumdoor/db/queries/events";

/** Lane A Ledger domain events registered in the in-process activity handler registry (ADR 0019 D1). */
export const LEDGER_LANE_A_EVENT_REGISTRATIONS = [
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
    handler: defineUndo({
      requiredScope: "transactions.write",
      schema: TRANSACTION_UNDO,
      effect: transactionUndoEffect,
      check: checkTransactionUndo,
      inverse: revertTransaction,
    }),
    includeCorrelationIdInKey: true,
    activities: [{ type: "transaction_updated", band: "audit", priority: 4 }],
  },
  {
    event: "valuation.anchored",
    includeCorrelationIdInKey: true,
    activities: [{ type: "valuation_anchored", band: "audit", priority: 4 }],
  },
  {
    event: "balance.snapshotted",
    includeCorrelationIdInKey: true,
    activities: [{ type: "balances_snapshotted", band: "audit", priority: 4 }],
  },
  {
    event: "transaction.posted",
    activities: [{ type: "transactions_posted", band: "audit", priority: 4 }],
  },
] as const satisfies readonly EventRegistration<LaneAActivityType>[];

registerActivityEvents(LANE_A_ACTIVITY_TYPES, LEDGER_LANE_A_EVENT_REGISTRATIONS);

/** Lane C Ledger domain events registered in the in-process activity handler registry (ADR 0019 D1). */
export const LEDGER_LANE_C_EVENT_REGISTRATIONS = [
  {
    event: "base_currency.recomputed",
    includeCorrelationIdInKey: true,
    activities: [{ type: "base_currency_recomputed", band: "notify", priority: 2 }],
  },
  {
    event: "export.requested",
    includeCorrelationIdInKey: true,
    activities: [{ type: "export_requested", band: "audit", priority: 4 }],
  },
  {
    event: "export.completed",
    activities: [{ type: "export_completed", band: "notify", priority: 2 }],
  },
] as const satisfies readonly EventRegistration<LaneCActivityType>[];

registerActivityEvents(LANE_C_ACTIVITY_TYPES, LEDGER_LANE_C_EVENT_REGISTRATIONS);
