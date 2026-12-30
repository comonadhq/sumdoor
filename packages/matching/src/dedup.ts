import {
  calendarDay,
  type CandidateRow,
  dayGap,
  isVisibleRow,
  orderedIds,
  pairKey,
} from "@sumdoor/ledger/candidates";
import {
  fingerprint,
  isFingerprintAccountId,
  normaliseFingerprintDescription,
} from "@sumdoor/ledger/fingerprint";

export interface DuplicateRules {
  readonly windowDays: number;
  readonly minDescriptorSimilarity: number;
  readonly maxTipPercent: number;
}

export interface DuplicateRow extends CandidateRow {
  readonly provider: "plaid" | "saltedge" | "manual" | "csv";
  readonly bookedDate: string | null;
  readonly description: string | null;
  readonly providerTxnId?: string | null;
  readonly pendingProviderId?: string | null;
  readonly method?: string | null;
  readonly paymentChannel?: string | null;
  readonly bankRefSupported?: boolean;
  readonly providerBankRef?: string | null;
  readonly duplicated?: boolean;
  readonly possibleDuplicate?: boolean;
}

export type DuplicateIdentity =
  | { readonly kind: "identity"; readonly tier: 1; readonly evidence: "provider_txn_id" }
  | { readonly kind: "identity"; readonly tier: 1.5; readonly evidence: "provider_bank_ref" };

export type PendingCarry = {
  readonly kind: "carry";
  readonly pendingId: string;
  readonly postedId: string;
  readonly amountChanged: boolean;
} & (
  | { readonly tier: 2; readonly evidence: "pending_provider_id" }
  | {
      readonly tier: "2b";
      readonly evidence: {
        readonly daysApart: number;
        readonly descriptorSimilarity: number;
        readonly amountDifferenceMinor: number;
      };
    }
);

type ProviderFlag = "duplicated" | "extra.possible_duplicate";

export interface DuplicateCandidate {
  readonly kind: "proposal";
  readonly aId: string;
  readonly bId: string;
  readonly pairKey: string;
  readonly tier: 3 | 4 | 5;
  readonly score: number;
  readonly evidence: {
    readonly sameAmount: true;
    readonly daysApart: number;
    readonly descriptorSimilarity: number;
    readonly providerFlags?: readonly ProviderFlag[];
  };
}

export interface DuplicateRefusal {
  readonly kind: "refusal";
  readonly reason:
    | "self_pair"
    | "different_space"
    | "different_account"
    | "different_currency"
    | "invalid_account_id"
    | "invalid_currency"
    | "synthetic"
    | "hidden"
    | "invalid_amount"
    | "opposite_sign"
    | "unequal_amount"
    | "conflicting_reference"
    | "invalid_date"
    | "outside_window"
    | "blank_descriptor"
    | "below_similarity"
    | "dismissed"
    | "pending_pair"
    | "missing_reference"
    | "not_provider"
    | "different_provider";
}

export type DuplicateOutcome =
  DuplicateIdentity | PendingCarry | DuplicateCandidate | DuplicateRefusal;

function refuse(reason: DuplicateRefusal["reason"]): DuplicateRefusal {
  return { kind: "refusal", reason };
}

function stableId(row: DuplicateRow) {
  if (row.provider === "plaid" || (row.provider === "saltedge" && row.status === "posted"))
    return row.providerTxnId?.trim();
  return undefined;
}

function bankReference(row: DuplicateRow) {
  return row.provider === "saltedge" && row.bankRefSupported
    ? row.providerBankRef?.trim()
    : undefined;
}

function providerFlags(a: DuplicateRow, b: DuplicateRow) {
  const flags: ProviderFlag[] = [];
  const rows = [a, b].filter((row) => row.provider === "saltedge");
  if (rows.some((row) => row.duplicated)) flags.push("duplicated");
  if (rows.some((row) => row.possibleDuplicate)) flags.push("extra.possible_duplicate");
  return flags;
}

function stripPrefixes(description: string | null) {
  return normaliseFingerprintDescription(description ?? "")
    .replace(/^pending(?: -)?(?: |$)/u, "")
    .replace(/^(?:sq|paypal) ?\* */u, "");
}

function trigrams(description: string): Set<string> {
  const grams = new Set<string>();
  for (const word of description.match(/[\p{L}\p{N}]+/gu) ?? []) {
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

export function pendingTie(pending: DuplicateRow, posted: DuplicateRow) {
  const [aId, bId] = orderedIds(pending.id, posted.id);
  const descriptorSimilarity = similarity(
    stripPrefixes(pending.description),
    stripPrefixes(posted.description),
  );
  return {
    aId,
    bId,
    tier: 3,
    score: descriptorSimilarity,
    evidence: {
      reason: "tie",
      sameAmount: pending.amountMinor === posted.amountMinor,
      daysApart: dayGap(pending, posted),
      descriptorSimilarity,
    },
  } as const;
}

function isCardPresentPurchase(pending: DuplicateRow, posted: DuplicateRow) {
  const method = pending.method ?? posted.method;
  const channel = pending.paymentChannel ?? posted.paymentChannel;
  return (
    method === "card_purchase" &&
    channel === "in store" &&
    (posted.method == null || posted.method === method) &&
    (posted.paymentChannel == null || posted.paymentChannel === channel)
  );
}

function pendingLink(
  pending: DuplicateRow,
  posted: DuplicateRow,
  rules: DuplicateRules,
): PendingCarry | DuplicateRefusal {
  if (
    pending.provider === "csv" ||
    pending.provider === "manual" ||
    posted.provider === "csv" ||
    posted.provider === "manual"
  )
    return refuse("not_provider");
  if (pending.provider !== posted.provider) return refuse("different_provider");
  const before = pending.amountMinor;
  const after = posted.amountMinor;
  if (before === null || after === null) return refuse("invalid_amount");
  const link = { pendingId: pending.id, postedId: posted.id, amountChanged: before !== after };
  const predecessor = posted.pendingProviderId?.trim();
  if (predecessor) {
    if (posted.provider !== "plaid") return refuse("conflicting_reference");
    const id = stableId(pending);
    if (!id) return refuse("missing_reference");
    if (id !== predecessor) return refuse("conflicting_reference");
  }
  if (Math.sign(before) !== Math.sign(after)) return refuse("opposite_sign");
  if (predecessor) return { kind: "carry", ...link, tier: 2, evidence: "pending_provider_id" };
  const daysApart = dayGap(pending, posted);
  if (!Number.isFinite(daysApart)) return refuse("invalid_date");
  if (daysApart > rules.windowDays) return refuse("outside_window");
  const difference = before - after || 0;
  if (
    difference !== 0 &&
    (before >= 0 ||
      difference < 0 ||
      !isCardPresentPurchase(pending, posted) ||
      BigInt(difference) * 100n > -BigInt(before) * BigInt(rules.maxTipPercent))
  )
    return refuse("unequal_amount");

  const left = stripPrefixes(pending.description);
  const right = stripPrefixes(posted.description);
  if (!left || !right) return refuse("blank_descriptor");
  const descriptorSimilarity = similarity(left, right);
  if (descriptorSimilarity < rules.minDescriptorSimilarity) return refuse("below_similarity");
  return {
    kind: "carry",
    ...link,
    tier: "2b",
    evidence: { daysApart, descriptorSimilarity, amountDifferenceMinor: difference },
  };
}

/** Compare one pair in the caller's Space. Only proposals belong in the duplicate queue. */
export function scoreDuplicateCandidate(
  a: DuplicateRow,
  b: DuplicateRow,
  rules: DuplicateRules,
  dismissed?: ReadonlySet<string>,
): DuplicateOutcome {
  if (a.id === b.id) return refuse("self_pair");
  if (a.spaceId !== b.spaceId) return refuse("different_space");
  if (a.accountId !== b.accountId) return refuse("different_account");
  if (a.currency !== b.currency) return refuse("different_currency");
  if (!isFingerprintAccountId(a.accountId)) return refuse("invalid_account_id");
  if (!/^[A-Z]{3}$/.test(a.currency)) return refuse("invalid_currency");
  if (a.synthetic || b.synthetic) return refuse("synthetic");
  if (!isVisibleRow(a) || !isVisibleRow(b)) return refuse("hidden");
  if (
    a.amountMinor === null ||
    b.amountMinor === null ||
    !Number.isSafeInteger(a.amountMinor) ||
    !Number.isSafeInteger(b.amountMinor)
  )
    return refuse("invalid_amount");

  const id = stableId(a);
  if (a.provider === b.provider && id && id === stableId(b))
    return { kind: "identity", tier: 1, evidence: "provider_txn_id" };
  const refA = bankReference(a);
  const refB = bankReference(b);
  if (refA && refA === refB) return { kind: "identity", tier: 1.5, evidence: "provider_bank_ref" };

  if (a.status === "pending" || b.status === "pending") {
    if (a.status === b.status) return refuse("pending_pair");
    if (refA && refB) return refuse("conflicting_reference");
    return a.status === "pending" ? pendingLink(a, b, rules) : pendingLink(b, a, rules);
  }
  const key = pairKey(a.id, b.id);
  if (dismissed?.has(key)) return refuse("dismissed");
  if (Math.sign(a.amountMinor) !== Math.sign(b.amountMinor)) return refuse("opposite_sign");
  if (a.amountMinor !== b.amountMinor) return refuse("unequal_amount");
  const daysApart = Math.abs(calendarDay(a.bookedDate ?? "") - calendarDay(b.bookedDate ?? ""));
  if (!Number.isFinite(daysApart)) return refuse("invalid_date");
  if (daysApart > rules.windowDays) return refuse("outside_window");
  if (
    !a.description ||
    !b.description ||
    !normaliseFingerprintDescription(a.description) ||
    !normaliseFingerprintDescription(b.description)
  )
    return refuse("blank_descriptor");

  const [aId, bId] = orderedIds(a.id, b.id);
  const pair = { aId, bId, pairKey: key };
  const flags = providerFlags(a, b);
  if (flags.length)
    return {
      kind: "proposal",
      ...pair,
      tier: 3,
      score: 1,
      evidence: {
        sameAmount: true,
        daysApart,
        descriptorSimilarity: similarity(
          stripPrefixes(a.description),
          stripPrefixes(b.description),
        ),
        providerFlags: flags,
      },
    };
  if (refA && refB) return refuse("conflicting_reference");
  const exact = fingerprint(a) === fingerprint(b);
  const score = exact ? 1 : similarity(stripPrefixes(a.description), stripPrefixes(b.description));
  if (score < rules.minDescriptorSimilarity) return refuse("below_similarity");
  return {
    kind: "proposal",
    ...pair,
    tier: exact ? 4 : 5,
    score,
    evidence: { sameAmount: true, daysApart, descriptorSimilarity: score },
  };
}

type PendingMatch =
  | PendingCarry
  | (DuplicateIdentity & {
      readonly pendingId: string;
      readonly postedId: string;
      readonly amountChanged: boolean;
    });

type SignRefusal = {
  readonly kind: "refusal";
  readonly tier: 2;
  readonly reason: "opposite_sign";
  readonly pendingId: string;
  readonly postedId: string;
};

type Ranked = PendingMatch | SignRefusal;

function compareRank(a: Ranked, b: Ranked) {
  if (a.tier !== "2b") return b.tier === "2b" ? -1 : a.tier - b.tier;
  if (b.tier !== "2b") return 1;
  return (
    b.evidence.descriptorSimilarity - a.evidence.descriptorSimilarity ||
    a.evidence.amountDifferenceMinor - b.evidence.amountDifferenceMinor ||
    a.evidence.daysApart - b.evidence.daysApart
  );
}

function byId(a: DuplicateRow, b: DuplicateRow) {
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** Assign a set of pending and posted rows with unique IDs. Only links with unchanged amounts
 * and no competing match of the same rank can carry edits without review. */
export function assignPendingLinks(
  rows: readonly DuplicateRow[],
  rules: DuplicateRules,
  dismissed?: ReadonlySet<string>,
) {
  const pending = rows.filter((row) => row.status === "pending").sort(byId);
  const claimed = new Set(rows.flatMap((row) => row.supersededById ?? []));
  const posted = rows.filter((row) => row.status === "posted" && !claimed.has(row.id)).sort(byId);
  const matches: Ranked[] = [];
  for (const a of pending) {
    for (const b of posted) {
      if (dismissed?.has(pairKey(a.id, b.id))) continue;
      const result = scoreDuplicateCandidate(a, b, rules);
      if (result.kind === "identity")
        matches.push({
          ...result,
          pendingId: a.id,
          postedId: b.id,
          amountChanged: a.amountMinor !== b.amountMinor,
        });
      if (result.kind === "carry") matches.push(result);
      if (
        result.kind === "refusal" &&
        result.reason === "opposite_sign" &&
        b.pendingProviderId?.trim()
      )
        matches.push({
          kind: "refusal",
          tier: 2,
          reason: result.reason,
          pendingId: a.id,
          postedId: b.id,
        });
    }
  }
  matches.sort(compareRank);
  const links: PendingMatch[] = [];
  const review: (SignRefusal | (PendingMatch & { readonly reason: "amount_changed" | "tie" }))[] =
    [];
  const reserved = new Set<string>();
  let index = 0;
  while (index < matches.length) {
    const best = matches[index];
    if (!best) break;
    const group: Ranked[] = [];
    const seen = new Set<string>();
    const tied = new Set<string>();
    while (index < matches.length) {
      const match = matches[index];
      if (!match || compareRank(best, match) !== 0) break;
      index++;
      if (reserved.has(match.pendingId) || reserved.has(match.postedId)) continue;
      group.push(match);
      for (const id of [match.pendingId, match.postedId]) {
        if (seen.has(id)) tied.add(id);
        seen.add(id);
      }
    }
    for (const match of group) {
      reserved.add(match.pendingId);
      reserved.add(match.postedId);
      if (match.kind === "refusal") review.push(match);
      else if (tied.has(match.pendingId) || tied.has(match.postedId))
        review.push({ ...match, reason: "tie" });
      else if (match.amountChanged) review.push({ ...match, reason: "amount_changed" });
      else links.push(match);
    }
  }
  return { links, review };
}
