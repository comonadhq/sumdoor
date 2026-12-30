import type { Db } from "@sumdoor/db/queries/db";
import {
  type DuplicateLookup,
  type DuplicateSource,
  duplicateWindow,
  lockDuplicateWindow,
  storeProposals,
} from "@sumdoor/db/queries/duplicates";
import type { ImportBatchRow } from "@sumdoor/db/queries/import-batches";
import { DUPLICATE_PROPOSAL_TIERS } from "@sumdoor/db/vocabularies";
import type { ImportRow } from "@sumdoor/import";
import {
  type DuplicateCandidate,
  type DuplicateIdentity,
  type DuplicateRow,
  type PendingCarry,
  scoreDuplicateCandidate,
} from "@sumdoor/matching";
import thresholds from "@sumdoor/matching/thresholds.json";
import type { NoticeSource } from "@sumdoor/notifications/policy";
import { z } from "zod";

import type { DomainEvent } from "../emission";

export const duplicateRules = z
  .object({
    windowDays: z.int().positive(),
    minDescriptorSimilarity: z.number().positive().max(1),
    maxTipPercent: z.int().nonnegative().max(100),
  })
  .parse(thresholds);

type DuplicateDecision =
  | { kind: "preview" | "dismissed" }
  | { kind: "automatic"; tier: DuplicateIdentity["tier"] | PendingCarry["tier"] }
  | { kind: "confirmed"; tier: DuplicateCandidate["tier"]; ownerId: string; actorId: string };

type FlagRow = Pick<
  DuplicateRow,
  | "id"
  | "accountId"
  | "spaceId"
  | "provider"
  | "providerTxnId"
  | "synthetic"
  | "status"
  | "mergedIntoId"
  | "supersededById"
  | "removedAt"
>;

function isSaltEdgePosting(row: FlagRow) {
  return (
    row.provider === "saltedge" &&
    row.status === "posted" &&
    !row.synthetic &&
    !row.removedAt &&
    !row.supersededById
  );
}

export function eligibleForSaltEdgeDuplicate(
  decision: DuplicateDecision,
  canonical: FlagRow,
  loser: FlagRow,
) {
  const canonicalId = canonical.id.trim();
  const loserId = loser.id.trim();
  const canonicalTxnId = canonical.providerTxnId?.trim();
  const loserTxnId = loser.providerTxnId?.trim();
  const spaceId = canonical.spaceId.trim();
  const accountId = canonical.accountId.trim();
  return (
    decision.kind === "confirmed" &&
    decision.actorId === decision.ownerId &&
    decision.ownerId.trim().length > 0 &&
    DUPLICATE_PROPOSAL_TIERS.includes(decision.tier) &&
    isSaltEdgePosting(canonical) &&
    isSaltEdgePosting(loser) &&
    spaceId.length > 0 &&
    spaceId === loser.spaceId.trim() &&
    accountId.length > 0 &&
    accountId === loser.accountId.trim() &&
    canonicalId.length > 0 &&
    loserId.length > 0 &&
    canonicalId !== loserId &&
    Boolean(canonicalTxnId && loserTxnId) &&
    canonicalTxnId !== loserTxnId &&
    !canonical.mergedIntoId &&
    loser.mergedIntoId?.trim() === canonicalId
  );
}

function ledgerRow(
  row: Awaited<ReturnType<typeof lockDuplicateWindow>>["rows"][number],
): DuplicateRow {
  return {
    ...row,
    provider: row.importBatchId ? "csv" : row.providerBankRef ? "saltedge" : "manual",
    bankRefSupported: row.providerBankRef !== null,
  };
}

async function proposals(
  db: Db,
  spaceId: string,
  rows: readonly DuplicateRow[],
  lookup: DuplicateLookup,
) {
  const matches = await duplicateWindow(db, spaceId, rows, duplicateRules.windowDays, lookup);
  return scoreOverlaps(rows, matches);
}

export function scoreOverlaps(
  rows: readonly DuplicateRow[],
  matches: Awaited<ReturnType<typeof duplicateWindow>>,
) {
  return matches.flatMap((match) => {
    const source = rows[match.position];
    if (!source) throw new Error("Missing statement row");
    const result = scoreDuplicateCandidate(source, ledgerRow(match), duplicateRules);
    return result.kind === "proposal"
      ? [{ position: match.position, transactionId: match.id, result }]
      : [];
  });
}

export async function statementOverlaps(db: Db, batch: ImportBatchRow, rows: readonly ImportRow[]) {
  const { accountId, spaceId } = batch;
  const inputs = rows.map((row): DuplicateRow => ({
    ...row,
    accountId,
    spaceId,
    id: String(row.line),
    effectiveDate: row.bookedDate,
    provider: "csv",
    status: "posted",
    synthetic: false,
  }));
  const matches = await proposals(db, spaceId, inputs, {
    mode: "preview",
    importBatchId: batch.id,
  });
  return matches.map(({ position, transactionId, result: { tier, score, evidence } }) => {
    const row = rows[position];
    if (!row || tier === 3) throw new Error("Invalid statement proposal");
    return { line: row.line, accountId, transactionId, tier, score, evidence };
  });
}

export async function detectDuplicates(
  db: Db,
  spaceId: string,
  source: DuplicateSource,
): Promise<DomainEvent[]> {
  const { rows, lockedIds } = await lockDuplicateWindow(
    db,
    spaceId,
    source,
    duplicateRules.windowDays,
  );
  const batchId =
    "importBatchId" in source ? source.importBatchId : (rows[0]?.importBatchId ?? undefined);
  const matches = await proposals(db, spaceId, rows.map(ledgerRow), {
    mode: "detect",
    lockedIds,
    importBatchId: batchId,
  });
  const ordered = matches
    .map(({ result: { aId, bId, tier, score, evidence } }) => ({ aId, bId, tier, score, evidence }))
    .sort((a, b) => a.aId.localeCompare(b.aId) || a.bId.localeCompare(b.bId));
  const key = "transactionId" in source ? source.transactionId : source.importBatchId;
  const inserted = await storeProposals(db, spaceId, ordered);
  return duplicateNotices(inserted, key, { origin: batchId ? "import" : "live" });
}

export function duplicateNotices(
  inserted: Awaited<ReturnType<typeof storeProposals>>,
  key: string,
  noticeSource: NoticeSource,
) {
  return DUPLICATE_PROPOSAL_TIERS.flatMap((tier): DomainEvent[] => {
    const candidateIds = inserted.filter((row) => row.tier === tier).map((row) => row.id);
    if (!candidateIds.length) return [];
    return [
      {
        event: "duplicate.found",
        keyParts: [key, String(tier)],
        payload: { candidateIds, tier, count: candidateIds.length },
        noticeSource,
      },
    ];
  });
}

export {
  previewMerge,
  confirmMerge,
  dismissDuplicate,
  mergeSelection,
  dismissSelection,
} from "./duplicate-merge";
