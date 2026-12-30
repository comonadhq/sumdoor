import { calendarDay, type CandidateRow, isCandidate } from "@sumdoor/ledger/candidates";

type Split = {
  readonly id: string;
  readonly amountMinor: number;
  readonly currency: string;
  readonly categoryId: string | null;
  readonly flowType: string | null;
  readonly note: string | null;
};

type Fields = {
  readonly authorizedDate: string | null;
  readonly providerMerchantId: string | null;
  readonly bookedDate: string | null;
  readonly rawDescription: string | null;
  readonly providerTxnId: string | null;
  readonly providerBankRef: string | null;
  readonly pendingProviderId: string | null;
  readonly categoryId: string | null;
  readonly notes: string | null;
  readonly flowTypeOverride: string | null;
  readonly displayName: string | null;
  readonly counterpartyName: string | null;
  readonly reconciledAt: string | null;
  readonly merchantId: string | null;
  readonly merchantSource: string | null;
  readonly merchantConfidence: number | null;
  readonly countryCode: string | null;
  readonly countrySource: string | null;
  readonly countryConfidence: number | null;
  readonly baseCurrency: string | null;
  readonly baseAmountMinor: number | null;
  readonly fxRate: string | null;
  readonly fxRateDate: string | null;
  readonly kind: string;
  readonly flowType: string;
  readonly transferId: string | null;
  readonly recurringSeriesId: string | null;
  readonly feeOf: string | null;
  readonly lockedFields: readonly string[];
  readonly tags: readonly string[];
  readonly attachments: readonly string[];
  readonly splits: readonly Split[];
};

export type MergeRow = CandidateRow &
  Fields & {
    readonly source: "provider" | "csv" | "manual";
    readonly connectionId?: string | null;
    readonly supersedesConnectionId?: string | null;
    readonly splitsStale: boolean;
  };

function preferred(a: MergeRow, b: MergeRow) {
  return (
    a.source === "provider" &&
    (b.source === "csv" ||
      (b.source === "provider" &&
        !!a.connectionId &&
        !!b.connectionId &&
        a.connectionId !== b.connectionId &&
        a.supersedesConnectionId === b.connectionId))
  );
}

export function mergeFields(row: MergeRow): Fields {
  return {
    bookedDate: row.bookedDate,
    authorizedDate: row.authorizedDate,
    providerMerchantId: row.providerMerchantId,
    rawDescription: row.rawDescription,
    providerTxnId: row.providerTxnId,
    providerBankRef: row.providerBankRef,
    pendingProviderId: row.pendingProviderId,
    categoryId: row.categoryId,
    notes: row.notes,
    flowTypeOverride: row.flowTypeOverride,
    displayName: row.displayName,
    counterpartyName: row.counterpartyName,
    reconciledAt: row.reconciledAt,
    merchantId: row.merchantId,
    merchantSource: row.merchantSource,
    merchantConfidence: row.merchantConfidence,
    countryCode: row.countryCode,
    countrySource: row.countrySource,
    countryConfidence: row.countryConfidence,
    baseCurrency: row.baseCurrency,
    baseAmountMinor: row.baseAmountMinor,
    fxRate: row.fxRate,
    fxRateDate: row.fxRateDate,
    kind: row.kind,
    flowType: row.flowType,
    transferId: row.transferId,
    recurringSeriesId: row.recurringSeriesId,
    feeOf: row.feeOf,
    lockedFields: row.lockedFields,
    tags: row.tags,
    attachments: row.attachments,
    splits: row.splits,
  };
}

function union(a: readonly string[], b: readonly string[]) {
  return [...new Set([...a, ...b])].sort();
}

function valid(row: MergeRow) {
  return (
    isCandidate(row) &&
    row.amountMinor !== null &&
    !(row.transferId && row.feeOf) &&
    row.status === "posted" &&
    !row.splitsStale &&
    (row.bookedDate !== null || row.authorizedDate !== null) &&
    (row.bookedDate === null || Number.isFinite(calendarDay(row.bookedDate))) &&
    (row.authorizedDate === null || Number.isFinite(calendarDay(row.authorizedDate))) &&
    (row.splits.length === 0 ||
      (new Set(row.splits.map((part) => part.id)).size === row.splits.length &&
        row.splits.every(
          (part) => part.currency === row.currency && Number.isSafeInteger(part.amountMinor),
        ) &&
        row.splits.reduce((sum, part) => sum + BigInt(part.amountMinor), 0n) ===
          BigInt(row.amountMinor)))
  );
}

export function planMerge(a: MergeRow, b: MergeRow, choice: string) {
  if (
    a.bookedDate === null ||
    b.bookedDate === null ||
    !valid(a) ||
    !valid(b) ||
    a.id === b.id ||
    a.spaceId !== b.spaceId ||
    a.accountId !== b.accountId ||
    a.amountMinor !== b.amountMinor ||
    a.currency !== b.currency ||
    (choice !== a.id && choice !== b.id) ||
    (preferred(a, b) && preferred(b, a))
  )
    return { kind: "refusal", reason: "invalid_pair" } as const;
  const keep = preferred(a, b) || (!preferred(b, a) && choice === a.id) ? a : b;
  const other = keep === a ? b : a;
  return combineFields(keep, other);
}

export function planSupersession(pending: MergeRow, posted: MergeRow) {
  if (
    !isCandidate(pending) ||
    pending.status !== "pending" ||
    pending.splitsStale ||
    !valid(posted) ||
    pending.id === posted.id ||
    pending.accountId !== posted.accountId ||
    pending.spaceId !== posted.spaceId ||
    pending.currency !== posted.currency
  )
    return { kind: "refusal", reason: "invalid_pair" } as const;
  const plan = combineFields(posted, pending);
  if (plan.kind === "refusal") return plan;
  const effectiveDate = plan.survivingFields.authorizedDate ?? posted.bookedDate;
  if (!effectiveDate) return { kind: "refusal", reason: "invalid_pair" } as const;
  const splitsStale = pending.amountMinor !== posted.amountMinor;
  if (splitsStale && (plan.survivingFields.transferId || plan.survivingFields.feeOf))
    return { kind: "refusal", reason: "incompatible_links" } as const;
  return {
    kind: "supersession",
    effectiveDate,
    canonicalId: posted.id,
    loserId: pending.id,
    survivingFields: {
      ...plan.survivingFields,
      splits: splitsStale ? posted.splits : plan.survivingFields.splits,
    },
    loserValues: plan.loserValues,
    splitsStale,
  } as const;
}

function combineFields(keep: MergeRow, other: MergeRow) {
  const survivor = mergeFields(keep);
  const loserValues = mergeFields(other);
  if (
    ((keep.transferId || keep.feeOf) && (other.transferId || other.feeOf)) ||
    (keep.recurringSeriesId &&
      other.recurringSeriesId &&
      keep.recurringSeriesId !== other.recurringSeriesId)
  )
    return { kind: "refusal", reason: "incompatible_links" } as const;
  const edited = (column: string, fallback = false) =>
    !keep.lockedFields.includes(column) && (other.lockedFields.includes(column) || fallback);
  function groupEdited(columns: string[]) {
    return (
      !columns.some((key) => keep.lockedFields.includes(key)) &&
      columns.some((key) => other.lockedFields.includes(key))
    );
  }
  function pick<K extends keyof Fields>(field: K, move: boolean) {
    return move ? loserValues[field] : survivor[field];
  }
  const merchant = groupEdited(["merchant_id", "merchant_source", "merchant_confidence"]);
  const country = groupEdited(["country_code", "country_source", "country_confidence"]);
  const fx = groupEdited(["base_amount_minor", "base_currency", "fx_rate", "fx_rate_date"]);
  const transferId = keep.transferId ?? other.transferId;
  const kind = pick("kind", !!other.transferId || (!keep.transferId && edited("kind")));
  if (
    transferId &&
    [keep, other].some((row) => row.lockedFields.includes("kind") && row.kind !== kind)
  )
    return { kind: "refusal", reason: "incompatible_links" } as const;
  const survivingFields = {
    ...survivor,
    authorizedDate: pick("authorizedDate", edited("authorized_date")),
    categoryId: pick("categoryId", edited("category_id", keep.categoryId === null)),
    notes: pick("notes", edited("notes", !keep.notes)),
    flowTypeOverride: pick(
      "flowTypeOverride",
      edited("flow_type_override", keep.flowTypeOverride === null),
    ),
    displayName: pick("displayName", edited("display_name", merchant)),
    counterpartyName: pick("counterpartyName", edited("counterparty_name")),
    reconciledAt: pick("reconciledAt", edited("reconciled_at", keep.reconciledAt === null)),
    kind,
    flowType: pick("flowType", edited("flow_type")),
    merchantId: pick("merchantId", merchant),
    merchantSource: pick("merchantSource", merchant),
    merchantConfidence: pick("merchantConfidence", merchant),
    countryCode: pick("countryCode", country),
    countrySource: pick("countrySource", country),
    countryConfidence: pick("countryConfidence", country),
    baseCurrency: pick("baseCurrency", fx),
    baseAmountMinor: pick("baseAmountMinor", fx),
    fxRate: pick("fxRate", fx),
    fxRateDate: pick("fxRateDate", fx),
    transferId,
    feeOf: keep.feeOf ?? other.feeOf,
    recurringSeriesId: keep.recurringSeriesId ?? other.recurringSeriesId,
    lockedFields: union(keep.lockedFields, other.lockedFields),
    tags: union(keep.tags, other.tags),
    attachments: union(keep.attachments, other.attachments),
    splits: pick("splits", keep.splits.length === 0),
  };
  return {
    kind: "merge",
    canonicalId: keep.id,
    loserId: other.id,
    survivingFields,
    loserValues,
    conflicts: mergeConflicts(survivor, loserValues, survivingFields),
  } as const;
}

function sameField(field: keyof Fields, a: Fields, b: Fields) {
  if (field !== "splits") return a[field] === b[field];
  return (
    a.splits.length === b.splits.length &&
    a.splits.every((part, index) => {
      const other = b.splits[index];
      return (
        other &&
        part.id === other.id &&
        part.amountMinor === other.amountMinor &&
        part.currency === other.currency &&
        part.categoryId === other.categoryId &&
        part.flowType === other.flowType &&
        part.note === other.note
      );
    })
  );
}

export function mergeConflicts(survivor: Fields, loserValues: Fields, survivingFields: Fields) {
  const conflicts = [];
  for (const field in survivor) {
    if (
      !isField(field, survivor) ||
      field === "tags" ||
      field === "attachments" ||
      field === "lockedFields"
    )
      continue;
    const left = survivor[field],
      right = loserValues[field];
    if (sameField(field, survivor, loserValues)) continue;
    conflicts.push({
      field,
      survivor: left,
      loser: right,
      winner: sameField(field, survivingFields, loserValues)
        ? ("loser" as const)
        : sameField(field, survivingFields, survivor)
          ? ("survivor" as const)
          : ("derived" as const),
    });
  }
  return conflicts;
}

function isField(key: string, value: Fields): key is keyof Fields {
  return Object.hasOwn(value, key);
}
