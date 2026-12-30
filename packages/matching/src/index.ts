export {
  assignPendingLinks,
  pendingTie,
  scoreDuplicateCandidate,
  type DuplicateCandidate,
  type DuplicateIdentity,
  type DuplicateOutcome,
  type DuplicateRefusal,
  type DuplicateRow,
  type DuplicateRules,
  type PendingCarry,
} from "./dedup";
export { mergeConflicts, mergeFields, planMerge, planSupersession, type MergeRow } from "./merge";
