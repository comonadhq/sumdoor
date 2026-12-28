import { type AccountClassification, defaultClassification } from "./accounts";
import {
  type CandidateRow,
  dayGap,
  isCandidate,
  isVisibleRow,
  orderedIds,
  pairKey,
} from "./candidates";
import { type DatedRate, type MoneyCurrency, snapshotAtEffectiveDate } from "./fx";
import { assertExponent, bigintToSafeNumber, MAX_SAFE_BIGINT, MoneyError } from "./money/errors";

export const TRANSFER_WINDOWS = {
  same_institution: 1,
  domestic: 3,
  cross_currency_or_international: 7,
} as const;
export const TRANSFER_FLOORS_MINOR = { GBP: 100, EUR: 100, USD: 100, CAD: 100, JPY: 100 } as const;
export const FX_TOLERANCE_PERCENT = 3;
export const AUTO_LINK_THRESHOLD = 0.9;

const floors: ReadonlyMap<string, number> = new Map(Object.entries(TRANSFER_FLOORS_MINOR));

export function transferFloorMinor({ code, exponent }: MoneyCurrency): bigint {
  const scale = assertExponent(exponent);
  const floor = floors.get(code);
  return floor === undefined ? 10n ** BigInt(scale) : BigInt(floor);
}

export type TransferKind =
  | "transfer"
  | "cc_payment"
  | "cash_advance"
  | "balance_transfer"
  | "loan_payment"
  | "cash_withdrawal";

export interface TransferLeg extends CandidateRow {
  readonly accountKind: string;
  readonly classification?: AccountClassification;
  readonly institutionId: string | null;
  readonly exponent: number;
  readonly transferId?: string | null;
  readonly kind?: string;
  readonly originalAmountMinor?: number | null;
  readonly originalCurrency?: string | null;
  readonly method?: string | null;
  readonly mode?: string | null;
  readonly transactionCode?: string | null;
  readonly pfc?: string | null;
  readonly hasTransferAccountName?: boolean;
  readonly ownIdentifierMatch?: "iban" | "sort_code" | "last_four";
}

export interface TransferFee extends CandidateRow {
  readonly exponent: number;
  readonly providerTxnId: string | null;
  readonly method?: string | null;
  readonly mode?: string | null;
}

export interface TransferFx {
  readonly base: MoneyCurrency;
  readonly rates: ReadonlyMap<string, DatedRate>;
}

export interface TransferPair {
  readonly a: TransferLeg;
  readonly b: TransferLeg;
  readonly international?: boolean;
  readonly fees?: readonly TransferFee[];
  readonly fx?: TransferFx;
}

function isAtm(leg: TransferLeg): boolean {
  return leg.method === "card_atm" || leg.transactionCode === "atm";
}

export function classifyTransferKind(
  outflow: TransferLeg,
  inflow: TransferLeg | null,
): TransferKind | "standard" {
  if (!inflow) return "standard";
  const to = inflow.accountKind;
  const destination = inflow.classification ?? defaultClassification(to);
  if (outflow.accountKind === "credit_card" && destination === "asset") return "cash_advance";
  if (isAtm(outflow)) return to === "cash" ? "cash_withdrawal" : "standard";
  if (to === "loan" || to === "mortgage") return "loan_payment";
  const source = outflow.classification ?? defaultClassification(outflow.accountKind);
  if (source === "liability" && destination === "liability") return "balance_transfer";
  if (source === "asset" && to === "credit_card") return "cc_payment";
  return "transfer";
}

export interface CashAccount {
  readonly id: string;
  readonly spaceId: string;
  readonly currency: string;
  readonly manual: boolean;
  readonly kind: string;
}

export function planCashWithdrawal(
  outflow: TransferLeg,
  accounts: readonly CashAccount[],
  categoryId: string,
) {
  if (
    !eligible(outflow) ||
    !isAtm(outflow) ||
    outflow.amountMinor === null ||
    outflow.amountMinor >= 0
  )
    return { action: "none" } as const;
  const choices = accounts.filter(
    (account) =>
      account.kind === "cash" &&
      account.manual &&
      account.spaceId === outflow.spaceId &&
      account.currency === outflow.currency &&
      account.id !== outflow.accountId,
  );
  const [only] = choices;
  if (!only) {
    if (!categoryId) throw new RangeError("missing system Cash category");
    return {
      action: "unallocated",
      kind: "standard",
      flowType: "discretionary_irregular",
      categoryId,
    } as const;
  }
  if (choices.length > 1)
    return { action: "choose", accountIds: choices.map((c) => c.id).sort() } as const;
  return { action: "match", accountId: only.id } as const;
}

function validFees({ a, b, fees = [] }: TransferPair): boolean {
  const ids = new Set([a.id, b.id]);
  for (const fee of fees) {
    if (
      !fee ||
      (fee.method !== "fee" && fee.mode !== "fee") ||
      typeof fee.providerTxnId !== "string" ||
      fee.providerTxnId.trim().length === 0 ||
      (a.currency === b.currency &&
        (fee.currency !== a.currency ||
          (fee.accountId !== a.accountId && fee.accountId !== b.accountId))) ||
      fee.spaceId !== a.spaceId ||
      ids.has(fee.id) ||
      !isCandidate(fee) ||
      fee.amountMinor === null ||
      fee.amountMinor >= 0
    )
      return false;
    ids.add(fee.id);
  }
  return true;
}

function baseMagnitude(
  row: TransferLeg | TransferFee,
  fx: TransferFx,
  effectiveDate: string,
): number | null {
  if (row.amountMinor === null || !Number.isSafeInteger(row.amountMinor)) return null;
  try {
    return snapshotAtEffectiveDate({
      amountMinor: Math.abs(row.amountMinor),
      currency: { code: row.currency, exponent: row.exponent },
      effectiveDate,
      base: fx.base,
      rate: fx.rates.get(row.currency) ?? null,
    }).baseAmountMinor;
  } catch (error) {
    if (error instanceof MoneyError && error.code === "out_of_range") return null;
    throw error;
  }
}

function convertedLegs(outflow: TransferLeg, inflow: TransferLeg, fx: TransferFx) {
  const out = baseMagnitude(outflow, fx, outflow.effectiveDate);
  const incoming = baseMagnitude(inflow, fx, outflow.effectiveDate);
  if (out === null || incoming === null) return null;
  return { out: BigInt(out), delta: BigInt(out) - BigInt(incoming) };
}

function hasValidOriginal({ originalAmountMinor, originalCurrency }: TransferLeg): boolean {
  return (
    Number.isSafeInteger(originalAmountMinor) &&
    originalAmountMinor !== 0 &&
    typeof originalCurrency === "string" &&
    /^[A-Z]{3}$/.test(originalCurrency) &&
    originalCurrency !== "XXX"
  );
}

function spread(
  delta: bigint,
  outflow: TransferLeg,
  inflow: TransferLeg,
  fees: readonly TransferFee[],
  fx: TransferFx,
): number | null {
  if (!hasValidOriginal(outflow) || !hasValidOriginal(inflow)) return null;
  let residual = delta;
  for (const fee of fees) {
    const amount = baseMagnitude(fee, fx, outflow.effectiveDate);
    if (amount === null) return null;
    residual -= BigInt(amount);
  }
  if (residual < -MAX_SAFE_BIGINT || residual > MAX_SAFE_BIGINT) return null;
  return bigintToSafeNumber(residual);
}

function directedLegs({ a, b }: TransferPair) {
  if (
    a.id === b.id ||
    a.spaceId !== b.spaceId ||
    a.accountId === b.accountId ||
    a.amountMinor === null ||
    b.amountMinor === null
  )
    return null;
  if (a.amountMinor < 0 && b.amountMinor > 0) return { outflow: a, inflow: b };
  if (b.amountMinor < 0 && a.amountMinor > 0) return { outflow: b, inflow: a };
  return null;
}

export function deriveFxSpreadMinor(pair: TransferPair): number | null {
  const { a, b, fx, fees = [] } = pair;
  const directed = directedLegs(pair);
  if (!isVisibleRow(a) || !isVisibleRow(b)) return null;
  if (!directed || !fx || a.currency === b.currency || !validFees(pair)) return null;
  const { outflow, inflow } = directed;
  const legs = convertedLegs(outflow, inflow, fx);
  return legs && spread(legs.delta, outflow, inflow, fees, fx);
}

function windowFor(
  a: TransferLeg,
  b: TransferLeg,
  international = false,
): keyof typeof TRANSFER_WINDOWS {
  if (international || a.currency !== b.currency) return "cross_currency_or_international";
  return a.institutionId && a.institutionId === b.institutionId ? "same_institution" : "domestic";
}

type AmountSignal = "equal" | "linked_fees" | "within_floor" | "within_fx_tolerance";

function amountMatch(
  outflow: TransferLeg,
  inflow: TransferLeg,
  { fx, fees = [] }: TransferPair,
):
  | { signal: AmountSignal; fxSpreadMinor: number | null }
  | "missing_rate"
  | "amount"
  | "invalid_fee" {
  if (outflow.currency !== inflow.currency) {
    if (!fx) return "missing_rate";
    const legs = convertedLegs(outflow, inflow, fx);
    if (!legs) return "missing_rate";
    const gap = legs.delta < 0n ? -legs.delta : legs.delta;
    if (gap > transferFloorMinor(fx.base) && gap * 100n > legs.out * BigInt(FX_TOLERANCE_PERCENT))
      return "amount";
    return {
      signal: "within_fx_tolerance",
      fxSpreadMinor: spread(legs.delta, outflow, inflow, fees, fx),
    };
  }
  if (outflow.exponent !== inflow.exponent) return "amount";
  if (outflow.amountMinor === null || inflow.amountMinor === null) return "amount";
  const delta = -BigInt(outflow.amountMinor) - BigInt(inflow.amountMinor);
  if (fees.length) {
    let charges = 0n;
    for (const fee of fees) {
      if (fee.amountMinor === null) return "invalid_fee";
      charges -= BigInt(fee.amountMinor);
    }
    if (charges !== delta) return "invalid_fee";
    return { signal: "linked_fees", fxSpreadMinor: null };
  }
  if (delta === 0n) return { signal: "equal", fxSpreadMinor: null };
  const floor = transferFloorMinor({ code: outflow.currency, exponent: outflow.exponent });
  return delta >= -floor && delta <= floor
    ? { signal: "within_floor", fxSpreadMinor: null }
    : "amount";
}

function providerHint(leg: TransferLeg, direction: "IN" | "OUT"): boolean {
  const code = "TRANSFER_" + direction;
  return (
    leg.mode === "transfer" ||
    leg.method === "transfer" ||
    leg.transactionCode === "transfer" ||
    leg.pfc === code ||
    leg.pfc?.startsWith(code + "_") === true
  );
}

type Refusal =
  | "ineligible"
  | "conflicting_pair"
  | "rejected"
  | "window"
  | "amount"
  | "missing_rate"
  | "invalid_fee"
  | "no_cash_account";
interface Refused {
  readonly status: "refused";
  readonly reason: Refusal;
  readonly aId: string;
  readonly bId: string;
}

interface Scored {
  readonly outflowId: string;
  readonly inflowId: string;
  readonly feeTxnIds: readonly string[];
  readonly kind: TransferKind;
  readonly fxRateDate: string;
  readonly fxSpreadMinor: number | null;
  readonly fxSpreadCurrency: string | null;
  readonly score: number;
  readonly evidence: {
    readonly windowType: keyof typeof TRANSFER_WINDOWS;
    readonly daysApart: number;
    readonly amount: AmountSignal;
    readonly outflowHint: boolean;
    readonly inflowHint: boolean;
    readonly ownIdentifier: boolean;
    readonly name: boolean;
    readonly atm: boolean;
  };
}

export type TransferVerdict =
  | Refused
  | (Scored & { readonly status: "auto" })
  | (Scored & { readonly status: "suggested"; readonly reason: "below_threshold" | "ambiguous" });

function eligible(leg: TransferLeg): boolean {
  return (
    isCandidate(leg) &&
    !leg.transferId &&
    leg.kind !== "refund" &&
    leg.method !== "fee" &&
    leg.mode !== "fee"
  );
}

function scorePair(pair: TransferPair, rejected: ReadonlySet<string>): Refused | Scored {
  const { a, b } = pair;
  const [aId, bId] = orderedIds(a.id, b.id);
  const refuse = (reason: Refusal): Refused => ({ aId, bId, status: "refused", reason });
  const directed = directedLegs(pair);
  if (!directed || !eligible(a) || !eligible(b)) return refuse("ineligible");
  if (rejected.has(pairKey(aId, bId))) return refuse("rejected");
  if (!validFees(pair)) return refuse("invalid_fee");
  const windowType = windowFor(a, b, pair.international);
  const daysApart = dayGap(a, b);
  if (!(daysApart <= TRANSFER_WINDOWS[windowType])) return refuse("window");
  const { outflow, inflow } = directed;
  const kind = classifyTransferKind(outflow, inflow);
  if (kind === "standard") return refuse("no_cash_account");
  const match = amountMatch(outflow, inflow, pair);
  if (typeof match === "string") return refuse(match);

  const evidence = {
    windowType,
    daysApart,
    amount: match.signal,
    outflowHint: providerHint(outflow, "OUT"),
    inflowHint: providerHint(inflow, "IN"),
    ownIdentifier: Boolean(a.ownIdentifierMatch || b.ownIdentifierMatch),
    name: Boolean(a.hasTransferAccountName || b.hasTransferAccountName),
    atm: isAtm(outflow),
  };
  const signals = [
    evidence.outflowHint,
    evidence.inflowHint,
    evidence.ownIdentifier,
    evidence.atm,
  ].filter(Boolean).length;
  const core = (match.signal === "within_floor" ? 79 : 80) + signals * 10;
  const points = core < 89 ? core + Number(evidence.name) : Math.min(100, core);
  return {
    outflowId: outflow.id,
    inflowId: inflow.id,
    kind,
    score: points / 100,
    evidence,
    feeTxnIds: (pair.fees ?? []).map((fee) => fee.id).sort(),
    fxRateDate: outflow.effectiveDate,
    fxSpreadMinor: match.fxSpreadMinor,
    fxSpreadCurrency: match.fxSpreadMinor === null ? null : (pair.fx?.base.code ?? null),
  };
}

/** Pass all competing pairs for both sides together. Rejection keys come from pairKey in ./candidates. */
export function scoreTransferCandidates(
  pairs: readonly TransferPair[],
  rejected: ReadonlySet<string> = new Set(),
): TransferVerdict[] {
  const byPair = new Map<string, Scored | Refused>();
  const best = new Map<string, { score: number; unique: boolean }>();
  for (const pair of pairs) {
    const key = pairKey(pair.a.id, pair.b.id);
    const result = scorePair(pair, rejected);
    const seen = byPair.get(key);
    if (seen && JSON.stringify(seen) !== JSON.stringify(result)) {
      const [aId, bId] = orderedIds(pair.a.id, pair.b.id);
      byPair.set(key, { aId, bId, status: "refused", reason: "conflicting_pair" });
    } else {
      byPair.set(key, result);
    }
  }
  for (const result of byPair.values()) {
    if ("status" in result) continue;
    for (const id of [result.outflowId, result.inflowId]) {
      const previous = best.get(id);
      if (!previous || result.score > previous.score)
        best.set(id, { score: result.score, unique: true });
      else if (result.score === previous.score) previous.unique = false;
    }
  }
  return [...byPair]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([, result]) => {
      if ("status" in result) return result;
      const uniqueBest = [result.outflowId, result.inflowId].every((id) => {
        const top = best.get(id);
        return top?.unique && top.score === result.score;
      });
      if (!uniqueBest) return { ...result, status: "suggested", reason: "ambiguous" };
      if (result.score < AUTO_LINK_THRESHOLD)
        return { ...result, status: "suggested", reason: "below_threshold" };
      return { ...result, status: "auto" };
    });
}
