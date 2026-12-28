import {
  type CandidateRow,
  dayGap,
  isCandidate,
  orderedIds,
  pairKey,
} from "@sumdoor/ledger/candidates";
import { fingerprint, normaliseFingerprintDescription } from "@sumdoor/ledger/fingerprint";

export const DUPLICATE_WINDOW_DAYS = 3;
export const MIN_DESCRIPTOR_SIMILARITY = 0.6;

export interface DuplicateRow extends CandidateRow {
  readonly description: string | null;
  readonly providerBankRef?: string | null;
}

export interface DuplicateCandidate {
  readonly aId: string;
  readonly bId: string;
  readonly tier: 4 | 5;
  readonly score: number;
  readonly evidence: {
    readonly sameAmount: true;
    readonly daysApart: number;
    readonly descriptorSimilarity: number;
  };
}

function trigrams(description: string): Set<string> {
  const normal = normaliseFingerprintDescription(description)
    .replace(/^pending(?: -)? /u, "")
    .replace(/^(?:sq|paypal) ?\* */u, "");
  const grams = new Set<string>();
  for (const word of normal.match(/[\p{L}\p{N}]+/gu) ?? []) {
    const characters = [" ", " ", ...word, " "];
    for (let i = 2; i < characters.length; i++) {
      grams.add(characters.slice(i - 2, i + 1).join(""));
    }
  }
  return grams;
}

function similarity(a: string, b: string): number {
  const left = trigrams(a);
  const right = trigrams(b);
  if (!left.size || !right.size) return 0;
  let shared = 0;
  for (const gram of left) if (right.has(gram)) shared++;
  return shared / (left.size + right.size - shared);
}

/** Scores one unordered pair for review. A bank reference is supplied only when the Institution treats it as stable. */
export function scoreDuplicateCandidate(
  a: DuplicateRow,
  b: DuplicateRow,
  dismissed: ReadonlySet<string> = new Set(),
): DuplicateCandidate | null {
  const refA = a.providerBankRef?.trim();
  const refB = b.providerBankRef?.trim();
  if (
    a.id === b.id ||
    a.spaceId !== b.spaceId ||
    a.accountId !== b.accountId ||
    !isCandidate(a) ||
    !isCandidate(b) ||
    a.currency !== b.currency ||
    a.amountMinor !== b.amountMinor ||
    !a.description ||
    !b.description ||
    (refA && refB && refA !== refB) ||
    dismissed.has(pairKey(a.id, b.id))
  )
    return null;

  const daysApart = dayGap(a, b);
  if (!(daysApart <= DUPLICATE_WINDOW_DAYS)) return null;
  const key = fingerprint(a);
  const exact = key !== null && key === fingerprint(b);
  const score = exact ? 1 : similarity(a.description, b.description);
  if (score < MIN_DESCRIPTOR_SIMILARITY) return null;

  const [aId, bId] = orderedIds(a.id, b.id);
  return {
    aId,
    bId,
    tier: exact ? 4 : 5,
    score,
    evidence: { sameAmount: true, daysApart, descriptorSimilarity: score },
  };
}
