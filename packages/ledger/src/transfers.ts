import { type AccountClassification, defaultClassification } from "./accounts";
import {
  calendarDay,
  type CandidateRow,
  dayGap,
  isCandidate,
  isVisibleRow,
  orderedIds,
  pairKey,
} from "./candidates";
import { type DatedRate, type MoneyCurrency, snapshotAtEffectiveDate } from "./fx";
import { minorToDecimal, MoneyError } from "./money";
import {
  assertExponent,
  bigintToSafeNumber,
  MAX_EXPONENT,
  MAX_SAFE_BIGINT,
  MIN_EXPONENT,
} from "./money/errors";

export const TRANSFER_WINDOWS = {
  same_institution: 1,
  domestic: 3,
  cross_currency_or_international: 7,
} as const;
export const TRANSFER_FLOORS_MINOR = { GBP: 100, EUR: 100, USD: 100, CAD: 100, JPY: 100 } as const;
export const FX_TOLERANCE_PERCENT = 3;
export const AUTO_LINK_THRESHOLD = "0.9000";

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
  readonly manual: boolean;
  readonly flowType: string;
  readonly transferId: string | null;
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

function withdrawalKind(outflow: TransferLeg) {
  return outflow.accountKind === "credit_card" ? "cash_advance" : "cash_withdrawal";
}

export function classifyTransferKind(
  outflow: TransferLeg,
  inflow: TransferLeg | null,
): TransferKind | "standard" {
  if (!inflow) return "standard";
  const to = inflow.accountKind;
  if (to === "loan" || to === "mortgage") return "loan_payment";
  if (isAtm(outflow)) return to === "cash" ? withdrawalKind(outflow) : "standard";
  const destination = inflow.classification ?? defaultClassification(to);
  if (outflow.accountKind === "credit_card" && destination === "asset") return "cash_advance";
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

function cashInCurrency(account: CashAccount, leg: TransferLeg): boolean {
  return (
    account.kind === "cash" &&
    account.manual &&
    account.spaceId === leg.spaceId &&
    account.currency === leg.currency
  );
}

function cashAccountIds(
  accounts: readonly CashAccount[],
  sourceAccountId: string,
  target: TransferLeg,
) {
  const ids = new Set<string>();
  for (const account of accounts) {
    if (account.id !== sourceAccountId && cashInCurrency(account, target)) ids.add(account.id);
  }
  return [...ids].sort();
}

export function planCashWithdrawal(
  outflow: TransferLeg,
  accounts: readonly CashAccount[],
  categoryId: string,
) {
  if (
    !eligible(outflow) ||
    !isAtm(outflow) ||
    !validUnits(outflow.currency, outflow.exponent) ||
    !Number.isFinite(calendarDay(outflow.effectiveDate)) ||
    outflow.amountMinor === null ||
    outflow.amountMinor >= 0
  )
    return { action: "none" } as const;
  const choices = cashAccountIds(accounts, outflow.accountId, outflow);
  const [only] = choices;
  if (!only) {
    if (!categoryId?.trim()) throw new RangeError("missing system Cash category");
    return {
      action: "unallocated",
      kind: "standard",
      flowType: "discretionary_irregular",
      categoryId,
      sankeyNode: "cash_unallocated",
    } as const;
  }
  if (choices.length > 1) return { action: "choose", accountIds: choices } as const;
  return { action: "match", accountId: only, kind: withdrawalKind(outflow) } as const;
}

function knownCurrency(code: string | null | undefined): boolean {
  return typeof code === "string" && /^[A-Z]{3}$/.test(code) && code !== "XXX";
}

function validUnits(currency: string, exponent: number): boolean {
  return (
    knownCurrency(currency) &&
    Number.isInteger(exponent) &&
    exponent >= MIN_EXPONENT &&
    exponent <= MAX_EXPONENT
  );
}

function validFees({ a, b, fees = [] }: TransferPair, used?: ReadonlySet<string>): boolean {
  const ids = new Set([a.id, b.id]);
  for (const fee of fees) {
    if (
      !fee ||
      fee.manual !== false ||
      fee.flowType !== "fees_interest" ||
      fee.transferId !== null ||
      (fee.method !== "fee" && fee.mode !== "fee") ||
      typeof fee.providerTxnId !== "string" ||
      fee.providerTxnId.trim().length === 0 ||
      (a.currency === b.currency &&
        (fee.currency !== a.currency ||
          fee.exponent !== a.exponent ||
          (fee.accountId !== a.accountId && fee.accountId !== b.accountId))) ||
      fee.spaceId !== a.spaceId ||
      ids.has(fee.id) ||
      used?.has(fee.id) ||
      !isCandidate(fee) ||
      !Number.isFinite(calendarDay(fee.effectiveDate)) ||
      !validUnits(fee.currency, fee.exponent) ||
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
  const rate = fx.rates.get(row.currency) ?? null;
  if (row.currency === fx.base.code) {
    if (row.exponent !== fx.base.exponent) return null;
  } else if (!rate || !/^\d{1,10}(?:\.\d{1,10})?$/.test(rate.rate)) return null;
  try {
    return snapshotAtEffectiveDate({
      amountMinor: Math.abs(row.amountMinor),
      currency: { code: row.currency, exponent: row.exponent },
      effectiveDate,
      base: fx.base,
      rate,
    }).baseAmountMinor;
  } catch (error) {
    if (error instanceof MoneyError) return null;
    throw error;
  }
}

function convertedAmounts(
  outflow: TransferLeg,
  inflow: TransferLeg,
  fees: readonly TransferFee[],
  fx: TransferFx,
) {
  if (
    !fx.base ||
    !validUnits(fx.base.code, fx.base.exponent) ||
    !Number.isFinite(calendarDay(outflow.effectiveDate))
  )
    return null;
  const out = baseMagnitude(outflow, fx, outflow.effectiveDate);
  const incoming = baseMagnitude(inflow, fx, outflow.effectiveDate);
  if (out === null || incoming === null) return null;
  const delta = BigInt(out) - BigInt(incoming);
  let residual = delta;
  for (const fee of fees) {
    const amount = baseMagnitude(fee, fx, outflow.effectiveDate);
    if (amount === null) return null;
    residual -= BigInt(amount);
  }
  const available =
    hasValidOriginal(outflow) &&
    hasValidOriginal(inflow) &&
    residual >= -MAX_SAFE_BIGINT &&
    residual <= MAX_SAFE_BIGINT;
  return {
    out: BigInt(out),
    delta,
    fxSpreadMinor: available ? bigintToSafeNumber(residual) : null,
  };
}

function hasValidOriginal({ originalAmountMinor, originalCurrency }: TransferLeg): boolean {
  return (
    Number.isSafeInteger(originalAmountMinor) &&
    originalAmountMinor !== 0 &&
    knownCurrency(originalCurrency)
  );
}

function directedLegs({ a, b }: TransferPair) {
  if (
    a.id === b.id ||
    (a.synthetic && b.synthetic) ||
    !validUnits(a.currency, a.exponent) ||
    !validUnits(b.currency, b.exponent) ||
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
  return convertedAmounts(outflow, inflow, fees, fx)?.fxSpreadMinor ?? null;
}

function windowFor(
  a: TransferLeg,
  b: TransferLeg,
  international = false,
): keyof typeof TRANSFER_WINDOWS {
  if (international || a.currency !== b.currency) return "cross_currency_or_international";
  return a.institutionId?.trim() && a.institutionId === b.institutionId
    ? "same_institution"
    : "domestic";
}

type AmountSignal = "exact_amount" | "fee_explained" | "within_floor" | "within_fx_tolerance";
type TransferSignal =
  | "same_institution"
  | "domestic"
  | "cross_currency"
  | "international"
  | AmountSignal
  | "provider_transfer"
  | "own_account"
  | "account_name"
  | "atm";

export type TransferEvidence = Readonly<Partial<Record<TransferSignal, true>>>;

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
    const legs = convertedAmounts(outflow, inflow, fees, fx);
    if (!legs) return "missing_rate";
    const gap = legs.delta < 0n ? -legs.delta : legs.delta;
    if (gap > transferFloorMinor(fx.base) && gap * 100n > legs.out * BigInt(FX_TOLERANCE_PERCENT))
      return "amount";
    return {
      signal: "within_fx_tolerance",
      fxSpreadMinor: legs.fxSpreadMinor,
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
    return { signal: "fee_explained", fxSpreadMinor: null };
  }
  if (delta === 0n) return { signal: "exact_amount", fxSpreadMinor: null };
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

function scoreSignals(
  outflow: TransferLeg,
  inflow: TransferLeg,
  amount: AmountSignal,
  windowType: keyof typeof TRANSFER_WINDOWS,
  international = false,
) {
  const outHint = providerHint(outflow, "OUT");
  const inHint = providerHint(inflow, "IN");
  const own = Boolean(outflow.ownIdentifierMatch || inflow.ownIdentifierMatch);
  const name = Boolean(outflow.hasTransferAccountName || inflow.hasTransferAccountName);
  const atm = isAtm(outflow);
  const evidence: Partial<Record<TransferSignal, true>> = { [amount]: true };
  if (windowType !== "cross_currency_or_international") evidence[windowType] = true;
  if (outflow.currency !== inflow.currency) evidence.cross_currency = true;
  if (international) evidence.international = true;
  if (outHint || inHint) evidence.provider_transfer = true;
  if (own) evidence.own_account = true;
  if (name) evidence.account_name = true;
  if (atm) evidence.atm = true;

  const signals = [outHint, inHint, own, atm].filter(Boolean).length;
  const core = (amount === "within_floor" ? 79 : 80) + signals * 10;
  const points = core < 89 ? core + Number(name) : Math.min(100, core);
  return { score: minorToDecimal(points * 100, 4), evidence };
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
  readonly score: string;
  readonly evidence: TransferEvidence;
}

type TransferDecision =
  | { readonly status: "auto" }
  | { readonly status: "suggested"; readonly reason: "below_threshold" | "ambiguous" };

export type TransferVerdict = Refused | (Scored & TransferDecision);

export function transferDecision(score: string, uniqueBest: boolean): TransferDecision {
  if (!/^(?:0\.\d{4}|1\.0000)$/.test(score)) throw new RangeError("invalid Transfer score");
  if (!uniqueBest) return { status: "suggested", reason: "ambiguous" };
  if (score < AUTO_LINK_THRESHOLD) return { status: "suggested", reason: "below_threshold" };
  return { status: "auto" };
}

function eligible(leg: TransferLeg): boolean {
  return (
    isCandidate(leg) &&
    !leg.transferId &&
    leg.kind !== "refund" &&
    leg.kind !== "loan_interest" &&
    leg.method !== "interest" &&
    leg.method !== "fee" &&
    leg.mode !== "fee"
  );
}

type CashPlan = Exclude<ReturnType<typeof planCashWithdrawal>, { action: "none" }>;

interface ScoringContext {
  readonly rejected: ReadonlySet<string>;
  readonly used: ReadonlySet<string>;
  readonly conflicts: ReadonlySet<string>;
  readonly batch?: TransferBatch;
}

interface ScoredCandidate extends Scored {
  readonly cashChoices?: string[];
}

function scorePair(
  pair: TransferPair,
  { rejected, used, batch }: ScoringContext,
): Refused | ScoredCandidate {
  const { a, b } = pair;
  const [aId, bId] = orderedIds(a.id, b.id);
  const refuse = (reason: Refusal): Refused => ({ aId, bId, status: "refused", reason });
  const directed = directedLegs(pair);
  if (
    !directed ||
    (batch && a.spaceId !== batch.spaceId) ||
    !eligible(a) ||
    !eligible(b) ||
    used.has(a.id) ||
    used.has(b.id)
  )
    return refuse("ineligible");
  if (rejected.has(pairKey(aId, bId))) return refuse("rejected");
  const windowType = windowFor(a, b, pair.international);
  const daysApart = dayGap(a, b);
  if (!(daysApart <= TRANSFER_WINDOWS[windowType])) return refuse("window");
  const { outflow, inflow } = directed;
  if (!validFees(pair, used)) return refuse("invalid_fee");
  const match = amountMatch(outflow, inflow, pair);
  if (typeof match === "string") return refuse(match);

  const kind = classifyTransferKind(outflow, inflow);
  if (kind === "standard") return refuse("no_cash_account");
  let cashChoices: string[] | undefined;
  if (isAtm(outflow) && inflow.accountKind === "cash" && batch) {
    const ids = cashAccountIds(batch.cashAccounts, outflow.accountId, inflow);
    if (!ids.includes(inflow.accountId)) return refuse("no_cash_account");
    if (ids.length > 1) cashChoices = ids;
  }
  return {
    ...(cashChoices && { cashChoices }),
    outflowId: outflow.id,
    inflowId: inflow.id,
    kind,
    ...scoreSignals(outflow, inflow, match.signal, windowType, pair.international),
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
  const { conflicts } = indexRows(pairs);
  return rankPairs(pairs, { rejected, used: new Set(), conflicts });
}

type LinkedPair = Pick<Scored, "outflowId" | "inflowId" | "feeTxnIds">;

export interface TransferBatch {
  readonly spaceId: string;
  readonly unmatchedOutflows?: readonly TransferLeg[];
  readonly pairs: readonly TransferPair[];
  readonly cashAccounts: readonly CashAccount[];
  readonly cashCategoryId: string;
  readonly rejected?: ReadonlySet<string>;
  readonly linked?: readonly LinkedPair[];
}

function sameTransaction(leg: TransferLeg, fee: TransferFee): boolean {
  return (
    leg.spaceId === fee.spaceId &&
    leg.accountId === fee.accountId &&
    leg.amountMinor === fee.amountMinor &&
    leg.currency === fee.currency &&
    leg.exponent === fee.exponent &&
    leg.effectiveDate === fee.effectiveDate &&
    leg.status === fee.status &&
    leg.synthetic === fee.synthetic &&
    Boolean(leg.held) === Boolean(fee.held) &&
    (leg.removedAt ?? null) === (fee.removedAt ?? null) &&
    (leg.mergedIntoId ?? null) === (fee.mergedIntoId ?? null) &&
    (leg.supersededById ?? null) === (fee.supersededById ?? null) &&
    (leg.transferId ?? null) === fee.transferId &&
    (leg.method ?? null) === (fee.method ?? null) &&
    (leg.mode ?? null) === (fee.mode ?? null)
  );
}

function indexRows(pairs: readonly TransferPair[], unmatched: readonly TransferLeg[] = []) {
  const legs = new Map<string, TransferLeg>();
  const fees = new Map<string, TransferFee>();
  const conflicts = new Set<string>();
  function record<T extends TransferLeg | TransferFee>(rows: Map<string, T>, row: T) {
    const previous = rows.get(row.id);
    if (!previous) rows.set(row.id, row);
    else if (!sameRow(previous, row)) conflicts.add(row.id);
  }
  for (const { fees: charges } of pairs) {
    for (const fee of charges ?? []) {
      if (fee) record(fees, fee);
    }
  }
  function recordLeg(leg: TransferLeg, charges?: readonly TransferFee[]) {
    record(legs, leg);
    const fee = fees.get(leg.id);
    if (!fee || charges?.some((charge) => charge?.id === leg.id)) return;
    if (!sameTransaction(leg, fee)) conflicts.add(leg.id);
  }
  for (const { a, b, fees: charges } of pairs) {
    recordLeg(a, charges);
    recordLeg(b, charges);
  }
  for (const leg of unmatched) recordLeg(leg);
  return { legs, conflicts };
}

/** Scores both directions in one Space. Only S3 writes the chosen pairs or mirrors (ADR 0015 D3, D6). */
export function scoreTransfers(input: TransferBatch) {
  if (!input.cashCategoryId?.trim()) throw new RangeError("missing system Cash category");
  const used = new Set((input.linked ?? []).flatMap(pairRows));
  const rejected = input.rejected ?? new Set<string>();
  const fallback = new Map<string, CashPlan>();
  const { legs, conflicts } = indexRows(input.pairs, input.unmatchedOutflows);
  const ranked = rankPairs(input.pairs, { rejected, used, conflicts, batch: input });
  const claimed = new Set(
    ranked.flatMap((verdict) => (verdict.status === "auto" ? pairRows(verdict) : [])),
  );
  for (const leg of legs.values()) {
    if (
      leg.spaceId !== input.spaceId ||
      used.has(leg.id) ||
      claimed.has(leg.id) ||
      conflicts.has(leg.id) ||
      !isAtm(leg)
    )
      continue;
    const next = planCashWithdrawal(leg, input.cashAccounts, input.cashCategoryId);
    if (next.action !== "none") fallback.set(leg.id, next);
  }
  const conflictingLegs = new Set<string>();
  const suppressedFallbacks = new Set<string>();
  const choices = new Map<string, Set<string>>();
  function suppressRejectedMirror(outflowId: string, otherId: string) {
    const target = fallback.get(outflowId);
    const other = legs.get(otherId);
    if (
      target?.action === "match" &&
      other?.accountKind === "cash" &&
      other.accountId === target.accountId &&
      input.cashAccounts.some(
        (account) => account.id === target.accountId && cashInCurrency(account, other),
      )
    )
      suppressedFallbacks.add(outflowId);
  }
  const verdicts: TransferVerdict[] = [];
  for (const verdict of ranked) {
    if (verdict.status === "refused") {
      if (verdict.reason === "rejected") {
        suppressRejectedMirror(verdict.aId, verdict.bId);
        suppressRejectedMirror(verdict.bId, verdict.aId);
      } else if (verdict.reason === "conflicting_pair") {
        conflictingLegs.add(verdict.aId);
        conflictingLegs.add(verdict.bId);
      }
      verdicts.push(verdict);
      continue;
    }
    const { cashChoices, ...decision } = verdict;
    verdicts.push(decision);
    if (!fallback.has(verdict.outflowId) || pairRows(verdict).some((id) => claimed.has(id)))
      continue;
    if (!cashChoices) {
      suppressedFallbacks.add(verdict.outflowId);
      continue;
    }
    const ids = choices.get(verdict.outflowId) ?? new Set<string>();
    for (const id of cashChoices) ids.add(id);
    choices.set(verdict.outflowId, ids);
  }
  const withdrawals = [...fallback]
    .filter(([id]) => !conflictingLegs.has(id) && (choices.has(id) || !suppressedFallbacks.has(id)))
    .sort((left, right): number => (left[0] < right[0] ? -1 : left[0] > right[0] ? 1 : 0))
    .map(([outflowId, plan]) => {
      const ids = choices.get(outflowId);
      if (ids) return { action: "choose", outflowId, accountIds: [...ids].sort() } as const;
      if (plan.action === "match") return { ...plan, outflowId, action: "mirror" } as const;
      return { ...plan, outflowId };
    });
  return { verdicts, withdrawals };
}

function pairRows(pair: LinkedPair) {
  return [pair.outflowId, pair.inflowId, ...pair.feeTxnIds];
}

function sameRow<T extends TransferLeg | TransferFee>(left: T, right: T): boolean {
  if (left === right) return true;
  for (const key in left) if (!Object.is(left[key], right[key])) return false;
  for (const key in right) if (!Object.is(left[key], right[key])) return false;
  return true;
}

function sameFx(left?: TransferFx, right?: TransferFx): boolean {
  if (left === right) return true;
  if (
    !left ||
    !right ||
    left.base.code !== right.base.code ||
    left.base.exponent !== right.base.exponent ||
    left.rates.size !== right.rates.size
  )
    return false;
  for (const [currency, rate] of left.rates) {
    const other = right.rates.get(currency);
    if (rate.rate !== other?.rate || rate.rateDate !== other.rateDate) return false;
  }
  return true;
}

interface PairAssessment {
  readonly result: Refused | ScoredCandidate;
  readonly disputedFees?: ReadonlySet<string>;
}

function assessPair(
  variants: readonly [TransferPair, ...TransferPair[]],
  context: ScoringContext,
): PairAssessment {
  const first = variants[0];
  const [aId, bId] = orderedIds(first.a.id, first.b.id);
  const { conflicts } = context;
  if (
    (aId !== bId && (conflicts.has(aId) || conflicts.has(bId))) ||
    variants.some(
      (pair) =>
        Boolean(first.international) !== Boolean(pair.international) ||
        !sameFx(first.fx, pair.fx) ||
        pair.fees?.some((fee) => fee && conflicts.has(fee.id)),
    )
  )
    return { result: { aId, bId, status: "refused", reason: "conflicting_pair" } };
  if (variants.length === 1) return { result: scorePair(first, context) };

  const assignments = new Set<string>();
  const disputedFees = new Set<string>();
  const initial = scorePair(first, context);
  let result = initial;
  for (const pair of variants) {
    const candidate = pair === first ? initial : scorePair(pair, context);
    if ("status" in candidate) {
      if ("status" in result && candidate.reason < result.reason) result = candidate;
      continue;
    }
    for (const id of candidate.feeTxnIds) disputedFees.add(id);
    assignments.add(JSON.stringify(candidate.feeTxnIds));
    if (
      "status" in result ||
      candidate.score > result.score ||
      (candidate.score === result.score && candidate.evidence.fee_explained)
    )
      result = candidate;
  }
  if ("status" in result || assignments.size === 1) return { result };
  return {
    result: { ...result, feeTxnIds: [], fxSpreadMinor: null, fxSpreadCurrency: null },
    disputedFees,
  };
}

function rankPairs(pairs: readonly TransferPair[], context: ScoringContext) {
  const groups = new Map<string, [TransferPair, ...TransferPair[]]>();
  for (const pair of pairs) {
    const key = pairKey(pair.a.id, pair.b.id);
    const group = groups.get(key);
    if (group) group.push(pair);
    else groups.set(key, [pair]);
  }
  const byPair = new Map<string, PairAssessment>();
  const disputed = new Set<string>();
  const best = new Map<string, { score: string; unique: boolean }>();
  for (const [key, variants] of groups) {
    const assessment = assessPair(variants, context);
    byPair.set(key, assessment);
    for (const id of assessment.disputedFees ?? []) disputed.add(id);
    const { result } = assessment;
    if ("status" in result) continue;
    for (const id of pairRows(result)) {
      const previous = best.get(id);
      if (!previous || result.score > previous.score)
        best.set(id, { score: result.score, unique: true });
      else if (result.score === previous.score) previous.unique = false;
    }
  }
  return [...byPair]
    .sort((left, right): number => (left[0] < right[0] ? -1 : left[0] > right[0] ? 1 : 0))
    .map(([, { result, disputedFees }]) => {
      if ("status" in result) return result;
      const uniqueBest =
        !disputedFees &&
        !result.cashChoices &&
        pairRows(result).every((id) => {
          const top = best.get(id);
          return !disputed.has(id) && top?.unique && top.score === result.score;
        });
      return { ...result, ...transferDecision(result.score, uniqueBest) };
    });
}
