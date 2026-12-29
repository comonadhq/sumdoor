import { calendarDay } from "@sumdoor/ledger/candidates";
import { roundHalfEven } from "@sumdoor/ledger/money";

import {
  ADVANCE_SCORE,
  AMOUNT_BANDS,
  BANK_DELAY_DAYS,
  CALIBRATED_FLOOR,
  COMPANY_SUFFIXES,
  CURRENCY,
  DATE_FLOOR,
  DECLINE,
  EXACT_BOOSTS,
  HIGH_CONFIDENCE,
  INVOICE_ADVANCE_DAYS,
  INVOICE_BANDS,
  KNOWN_FOREIGN_WEIGHTS,
  LARGE_BAND_DIVISOR,
  LARGE_BASE_MAJOR,
  MAX_EXPONENT,
  NAME,
  NO_NAME_FACTOR,
  RECEIPT_BANDS,
  RECEIPT_BEFORE_DAYS,
  SCALE,
  STALE_FACTOR,
  SUGGESTED_FLOOR,
  THRESHOLD_VERSION,
  VAT_PER_THOUSAND,
  VAT_SCORE,
  WEIGHTS,
} from "./thresholds";

interface Side {
  readonly name: string | null;
  readonly date: string | null;
  readonly amountMinor: number | null;
  readonly currency: string | null;
  readonly base?: {
    readonly currency: string;
    readonly exponent: number;
    readonly amountMinor: number | null;
  } | null;
}

interface DeclineMemory {
  readonly daysSinceDecline: number;
  readonly confirmationsSince: number;
}

interface Calibration {
  readonly suggestedFloor: number;
  readonly lastDecisionId: string;
}

export interface MatchFacts {
  readonly calibration?: Calibration;
  readonly type: "receipt" | "invoice";
  readonly document: Side;
  readonly transaction: Side & {
    readonly id: string;
    readonly activeAlias?: boolean;
    readonly knownMerchant?: boolean;
    readonly memory?: DeclineMemory;
  };
}

export function normalise(name: string | null) {
  const tokens =
    (name ?? "")
      .normalize("NFKD")
      .toLowerCase()
      .replace(/\p{M}/gu, "")
      .match(/[\p{L}\p{N}]+/gu) ?? [];
  while (COMPANY_SUFFIXES.includes(tokens.at(-1) ?? "")) tokens.pop();
  return tokens.join(" ");
}

function nameSignal(left: string, right: string) {
  if (!left || !right) return 0;
  if (left.replaceAll(" ", "") === right.replaceAll(" ", "")) return NAME.joined;
  if (
    (" " + left + " ").includes(" " + right + " ") ||
    (" " + right + " ").includes(" " + left + " ")
  )
    return NAME.containment;
  const [a = ""] = left.split(" ");
  const [b = ""] = right.split(" ");
  return Math.min([...a].length, [...b].length) >= NAME.prefixLength &&
    (a.startsWith(b) || b.startsWith(a))
    ? NAME.prefix
    : 0;
}

function magnitude(value: number | null) {
  if (value === null) return null;
  if (!Number.isSafeInteger(value)) throw new RangeError("Invalid minor units");
  return BigInt(Math.abs(value));
}

function validateExponent(exponent: number) {
  if (!Number.isSafeInteger(exponent) || exponent < 0 || exponent > MAX_EXPONENT)
    throw new RangeError("Invalid currency exponent");
}

function amountSignal(total: bigint, paid: bigint, large: boolean, same: boolean) {
  if (total === paid) return SCALE;
  const [low, high] = total < paid ? [total, paid] : [paid, total];
  const difference = (high - low) * BigInt(SCALE);
  const scaled = large ? difference * LARGE_BAND_DIVISOR : difference;
  const band = AMOUNT_BANDS.find(([limit]) => scaled <= total * BigInt(limit))?.[1] ?? 0;
  const vat = same && VAT_PER_THOUSAND.some((rate) => difference === low * BigInt(rate));
  return vat ? Math.max(band, VAT_SCORE) : band;
}

function normaliseCurrency(value: string | null) {
  const code = value?.trim().toUpperCase();
  return code && /^[A-Z]{3}$/.test(code) ? code : null;
}

function moneyAndDate(side: Side) {
  return {
    amountMinor: side.amountMinor,
    currency: normaliseCurrency(side.currency),
    base: side.base
      ? ({ ...side.base, currency: normaliseCurrency(side.base.currency) } as const)
      : null,
    date: side.date,
  };
}

type MoneyAndDate = ReturnType<typeof moneyAndDate>;

function compareAmounts(document: MoneyAndDate, transaction: MoneyAndDate, same: boolean) {
  const total = magnitude(document.amountMinor);
  const paid = magnitude(transaction.amountMinor);
  const a = document.base;
  const b = transaction.base;
  const baseTotal = a && magnitude(a.amountMinor);
  const basePaid = b && magnitude(b.amountMinor);
  if (a !== null) validateExponent(a.exponent);
  if (b !== null) validateExponent(b.exponent);
  const common =
    a !== null &&
    b !== null &&
    baseTotal !== null &&
    basePaid !== null &&
    a.currency !== null &&
    a.currency === b.currency &&
    a.exponent === b.exponent;
  const currencyScore = same ? CURRENCY.same : common ? CURRENCY.commonBase : CURRENCY.other;
  if (
    total === null ||
    paid === null ||
    document.currency === null ||
    transaction.currency === null
  ) {
    return { currencyScore, amountScore: 0, amountBasis: "missing_amount" } as const;
  }
  if (same) {
    const amountScore = amountSignal(total, paid, false, true);
    return { currencyScore, amountScore, amountBasis: "native" } as const;
  }
  if (!common) return { currencyScore, amountScore: 0, amountBasis: "missing_rate" } as const;
  const large = baseTotal >= LARGE_BASE_MAJOR * 10n ** BigInt(a.exponent);
  const amountScore = amountSignal(baseTotal, basePaid, large, false);
  return { currencyScore, amountScore, amountBasis: large ? "large_base" : "base" } as const;
}

function paymentGap(document: Side, transaction: Side) {
  if (document.date === null || transaction.date === null) return null;
  const days = calendarDay(transaction.date) - calendarDay(document.date);
  return Number.isFinite(days) ? days : null;
}

function dateSignal(type: MatchFacts["type"], days: number | null) {
  if (days === null) return DATE_FLOOR;
  if (type === "receipt" && days > 0)
    return days <= RECEIPT_BEFORE_DAYS ? ADVANCE_SCORE : DATE_FLOOR;
  if (type === "invoice" && days < 0)
    return days >= -INVOICE_ADVANCE_DAYS ? ADVANCE_SCORE : DATE_FLOOR;
  const gap = Math.max(0, Math.abs(days) - BANK_DELAY_DAYS);
  const bands = type === "receipt" ? RECEIPT_BANDS : INVOICE_BANDS;
  return bands.find(([last]) => gap <= last)?.[1] ?? DATE_FLOOR;
}

function declinePenalty(memory: DeclineMemory | undefined) {
  if (!memory) return 0;
  const { daysSinceDecline, confirmationsSince } = memory;
  if (![daysSinceDecline, confirmationsSince].every((n) => Number.isSafeInteger(n) && n >= 0))
    throw new RangeError("Invalid decline memory");
  if (confirmationsSince >= DECLINE.cancelAfter || daysSinceDecline >= DECLINE.days) return 0;
  return Number(
    roundHalfEven(BigInt(DECLINE.cap * (DECLINE.days - daysSinceDecline)), BigInt(DECLINE.days)),
  );
}

interface Signals {
  readonly nameScore: number;
  readonly amountScore: number;
  readonly dateScore: number;
  readonly currencyScore: number;
}

function combine(
  { nameScore, amountScore, dateScore, currencyScore }: Signals,
  knownForeign: boolean,
  penalty: number,
) {
  const weights = knownForeign ? KNOWN_FOREIGN_WEIGHTS : WEIGHTS;
  const weighted =
    nameScore * weights.name +
    amountScore * weights.amount +
    dateScore * weights.date +
    currencyScore * weights.currency;
  const divisor = weights.name + weights.amount + weights.date + weights.currency;
  const boostFloor =
    amountScore === SCALE
      ? (EXACT_BOOSTS.find(({ minName, minDate }) => nameScore >= minName && dateScore >= minDate)
          ?.floor ?? 0)
      : 0;
  const boosted = Math.max(weighted, boostFloor * divisor);
  const nameFactor = nameScore === 0 ? NO_NAME_FACTOR : SCALE;
  const dateFactor = dateScore === DATE_FLOOR ? STALE_FACTOR : SCALE;
  const rounded = roundHalfEven(
    BigInt(boosted) * BigInt(nameFactor) * BigInt(dateFactor),
    BigInt(divisor) * BigInt(SCALE) ** 2n,
  );
  const confidence = Math.min(SCALE, Math.max(0, Number(rounded) - penalty));
  return { confidence, boostFloor };
}

export function classifyMatch(confidence: number, floor = SUGGESTED_FLOOR) {
  if (confidence < floor) return null;
  return confidence >= HIGH_CONFIDENCE ? ("high_confidence" as const) : ("suggested" as const);
}

/** Supply dated snapshots and recent decisions for this normalised pair in one Space. A null matchType withholds the suggestion. */
export function scoreMatch({ document, transaction, type, calibration }: MatchFacts) {
  const suggestedFloor = calibration?.suggestedFloor ?? SUGGESTED_FLOOR;
  if (
    !Number.isSafeInteger(suggestedFloor) ||
    suggestedFloor < CALIBRATED_FLOOR.min ||
    suggestedFloor > CALIBRATED_FLOOR.max
  )
    throw new RangeError("Invalid suggestion floor");
  const normalisedNamePair = [normalise(document.name), normalise(transaction.name)] as const;
  const nameScore = Math.max(
    nameSignal(...normalisedNamePair),
    transaction.activeAlias ? NAME.alias : 0,
  );
  const doc = moneyAndDate(document);
  const txn = moneyAndDate(transaction);
  const same = doc.currency !== null && doc.currency === txn.currency;
  const { amountScore, currencyScore, amountBasis } = compareAmounts(doc, txn, same);
  const missingRate = amountBasis === "missing_rate";
  const days = paymentGap(document, transaction);
  const dateScore = dateSignal(type, days);
  const signals = { nameScore, amountScore, dateScore, currencyScore };
  const knownMerchant = transaction.knownMerchant === true || transaction.activeAlias === true;
  const penalty = declinePenalty(transaction.memory);
  const { confidence, boostFloor } = combine(
    signals,
    knownMerchant && doc.currency !== null && txn.currency !== null && !same,
    penalty,
  );
  return {
    id: transaction.id,
    ...signals,
    confidence,
    matchType:
      missingRate || amountBasis === "missing_amount"
        ? null
        : classifyMatch(confidence, suggestedFloor),
    evidence: {
      normalisedNamePair,
      type,
      document: doc,
      transaction: txn,
      activeAlias: transaction.activeAlias ?? false,
      knownMerchant,
      days,
      missingRate,
      amountBasis,
      memory: transaction.memory ?? null,
      declinePenalty: penalty,
      boostFloor,
      thresholdVersion: THRESHOLD_VERSION,
      suggestedFloor,
      lastDecisionId: calibration?.lastDecisionId ?? null,
    },
  };
}

export function rankMatches(
  type: MatchFacts["type"],
  document: Side,
  candidates: readonly MatchFacts["transaction"][],
  calibration?: Calibration,
) {
  return candidates
    .map((transaction) => scoreMatch({ type, document, transaction, calibration }))
    .sort((a, b) => b.confidence - a.confidence || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}
