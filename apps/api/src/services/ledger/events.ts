import {
  LANE_A_ACTIVITY_TYPES,
  LANE_C_ACTIVITY_TYPES,
  type LaneAActivityType,
  type LaneCActivityType,
} from "@sumdoor/db/vocabularies";
import { createServerTranslator, SOURCE_LOCALE } from "@sumdoor/i18n";
import { jobCurrencyCode } from "@sumdoor/jobs";
import { z } from "zod";

import {
  type ConsumerInput,
  defineUndo,
  type EventRegistration,
  registerActivityConsumer,
  registerActivityEvents,
} from "../notifications/events";
import { ACCOUNT_UNDO, checkAccountUndo, restoreAccount } from "./accounts";
import {
  checkPostedUndo,
  checkTransactionUndo,
  POSTED_UNDO,
  revertTransaction,
  TRANSACTION_UNDO,
  transactionUndoEffect,
  undoPosted,
} from "./transactions";
import { checkTransferUndo, TRANSFER_UNDO, undoTransfer } from "./transfers";
import { checkValuationUndo, restoreValuation, VALUATION_UNDO } from "./valuations";
import { checkWalletUndo, restoreWallet, WALLET_UNDO } from "./wallets";

const t = createServerTranslator({ locale: SOURCE_LOCALE, namespace: "ledger" });

const transferUndo = defineUndo({
  requiredScope: "transfers.write",
  schema: TRANSFER_UNDO,
  check: checkTransferUndo,
  inverse: undoTransfer,
  effect: ({ undo }) =>
    undo.op === "unlink"
      ? t("transfer.unlink")
      : undo.op === "restore"
        ? t("transfer.restore")
        : t("transfer.reopen"),
});
export { ASSIGNMENT_ROWS, checkAssignmentRows, restoreAssignmentRows } from "./merchant-patches";
export type { DomainEvent, JsonObject } from "@sumdoor/db/queries/events";

export function restoredTransaction(payload: unknown) {
  const { transactionId, diff } = TRANSACTION_UNDO.shape.payload.parse(payload);
  if (
    diff.some(
      ({ field, old, new: value }) =>
        field === "removed_at" && typeof old === "string" && value === null,
    )
  )
    return { transactionId };
}

/** Lane A Ledger domain events registered in the in-process activity handler registry (ADR 0019 D1). */
export const LEDGER_LANE_A_EVENT_REGISTRATIONS = [
  {
    event: "account.created",
    activities: [{ type: "account_created", band: "audit", priority: 4 }],
  },
  {
    event: "account.updated",
    handler: defineUndo({
      requiredScope: "accounts.write",
      schema: ACCOUNT_UNDO,
      effect: ({ undo }) => t("accounts.undoEffect", { id: undo.accountId }),
      check: checkAccountUndo,
      inverse: restoreAccount,
    }),
    includeCorrelationIdInKey: true,
    activities: [{ type: "account_updated", band: "audit", priority: 4 }],
  },
  {
    event: "wallet.created",
    activities: [{ type: "wallet_created", band: "audit", priority: 4 }],
  },
  {
    event: "wallet.updated",
    handler: defineUndo({
      requiredScope: "accounts.write",
      schema: WALLET_UNDO,
      effect: ({ undo }) => t("wallet.undoEffect", { id: undo.walletId }),
      check: checkWalletUndo,
      inverse: restoreWallet,
    }),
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
    handler: defineUndo({
      requiredScope: "accounts.write",
      schema: VALUATION_UNDO,
      effect: ({ undo }) =>
        undo.before === null
          ? t("valuation.undoRemoveEffect", { id: undo.accountId, date: undo.date })
          : t("valuation.undoRestoreEffect", { id: undo.accountId, date: undo.date }),
      check: checkValuationUndo,
      inverse: restoreValuation,
    }),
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
    handler: defineUndo({
      requiredScope: "transactions.write",
      schema: POSTED_UNDO,
      effect: ({ payload }) => t("transactions.undoPostedEffect", { id: payload.transactionId }),
      check: checkPostedUndo,
      inverse: undoPosted,
    }),
    activities: [{ type: "transactions_posted", band: "audit", priority: 4 }],
  },
  {
    event: "transfer.linked",
    handler: transferUndo,
    activities: [{ type: "transfer_linked", band: "audit", priority: 4 }],
  },
  {
    event: "transfer.suggested",
    activities: [{ type: "transfer_suggested", band: "audit", priority: 4 }],
  },
  {
    event: "transfer.rejected",
    handler: transferUndo,
    activities: [{ type: "transfer_rejected", band: "audit", priority: 4 }],
  },
  {
    event: "transfer.unlinked",
    handler: transferUndo,
    activities: [{ type: "transfer_unlinked", band: "audit", priority: 4 }],
  },
] as const satisfies readonly EventRegistration<LaneAActivityType>[];

registerActivityEvents(LANE_A_ACTIVITY_TYPES, LEDGER_LANE_A_EVENT_REGISTRATIONS);

import { LANE_B_ACTIVITY_TYPES, type LaneBActivityType } from "@sumdoor/db/vocabularies";

import { checkMergeUndo, MERGE_UNDO, unmerge } from "./duplicate-merge";
import { IMPORT_UNDO } from "./import-contract";
import { checkImportUndo, restoreImport } from "./import-undo";

const tImports = createServerTranslator({ locale: SOURCE_LOCALE, namespace: "imports" });

export const LEDGER_LANE_B_EVENT_REGISTRATIONS = [
  {
    event: "duplicate.merged",
    includeCorrelationIdInKey: true,
    handler: defineUndo({
      requiredScope: "transactions.write",
      schema: MERGE_UNDO,
      check: checkMergeUndo,
      inverse: unmerge,
      effect: () => t("duplicates.undoEffect"),
    }),
    activities: [{ type: "duplicate_merged", band: "audit", priority: 4 }],
  },
  {
    event: "reconciliation.started",
    activities: [{ type: "reconciliation_started", band: "audit", priority: 4 }],
  },
  {
    event: "duplicate.dismissed",
    activities: [{ type: "duplicate_dismissed", band: "audit", priority: 4 }],
  },
  {
    event: "transaction.canonical_moved",
    includeCorrelationIdInKey: true,
    activities: [{ type: "transaction_canonical_moved", band: "audit", priority: 4 }],
  },
  {
    event: "duplicate.found",
    activities: [{ type: "duplicate_found", band: "notify", priority: 3 }],
  },
  {
    event: "transaction.needs_review",
    activities: [{ type: "transaction_needs_review", band: "notify", priority: 3 }],
  },
  {
    event: "import.created",
    includeCorrelationIdInKey: true,
    activities: [{ type: "import_created", band: "audit", priority: 4 }],
  },
  {
    event: "import.requested",
    includeCorrelationIdInKey: true,
    activities: [{ type: "import_requested", band: "audit", priority: 4 }],
  },
  {
    event: "import.completed",
    activities: [{ type: "import_completed", band: "notify", priority: 3 }],
  },
  {
    event: "import.undone",
    handler: defineUndo({
      requiredScope: "transactions.write",
      schema: IMPORT_UNDO,
      effect: () => tImports("undo.restoreEffect"),
      check: checkImportUndo,
      inverse: restoreImport,
    }),
    includeCorrelationIdInKey: true,
    activities: [{ type: "import_undone", band: "audit", priority: 4 }],
  },
  {
    event: "import.restored",
    includeCorrelationIdInKey: true,
    activities: [{ type: "import_restored", band: "audit", priority: 4 }],
  },
] as const satisfies readonly EventRegistration<LaneBActivityType>[];

registerActivityEvents(LANE_B_ACTIVITY_TYPES, LEDGER_LANE_B_EVENT_REGISTRATIONS);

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

function postedSource({ envelope: { spaceId }, event: { payload } }: ConsumerInput) {
  const { transactionId, importBatchId, syncRunId, postedIds } = payload;
  if (
    [transactionId, importBatchId, syncRunId].filter((id) => id !== undefined).length > 1 ||
    payload.to !== undefined
  )
    throw new Error("Ambiguous posted Transaction source");
  if (importBatchId !== undefined)
    return { spaceId, importBatchId: z.string().parse(importBatchId) };
  if (syncRunId !== undefined) return { spaceId, syncRunId: z.string().parse(syncRunId) };
  return {
    spaceId,
    transactionId:
      transactionId === undefined
        ? z.tuple([z.string()]).parse(postedIds)[0]
        : z.string().parse(transactionId),
  };
}

for (const id of ["ledger.detect_transfers", "ledger.detect_duplicates"])
  registerActivityConsumer({
    event: "transaction.posted",
    id,
    kind: "task",
    payload: postedSource,
  });
registerActivityConsumer({
  event: "base_currency.recomputed",
  id: "ledger.detect_transfers",
  kind: "task",
  payload({ envelope: { spaceId }, event: { payload } }) {
    if (["transactionId", "syncRunId", "importBatchId", "postedIds"].some((key) => key in payload))
      throw new Error("Unexpected source in Base currency rebuild");
    return { spaceId, to: jobCurrencyCode().parse(payload.to) };
  },
});
export { applyRuleChanges, checkRuleChanges, restoreRuleChanges } from "./rule-changes";
