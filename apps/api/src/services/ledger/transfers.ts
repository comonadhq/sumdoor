import { getAccountById } from "@sumdoor/db/queries/accounts";
import type { Db } from "@sumdoor/db/queries/db";
import { linkedTransfers, type MergeState, relatedDecisions } from "@sumdoor/db/queries/duplicates";
import type { DomainEvent } from "@sumdoor/db/queries/events";
import { insertTransactions } from "@sumdoor/db/queries/transactions";
import {
  closeSuggestions,
  detectionRows,
  hasMirrorChange,
  type Leg,
  manualCashAccounts,
  matchingMirrors,
  moveRejections,
  type Pair,
  type PostedSource,
  transferPairs,
  transferRows,
} from "@sumdoor/db/queries/transfers";
import {
  attachments,
  rejectedTransfers as refusals,
  transactions as t,
  transfers as p,
  transferSuggestions as suggestions,
} from "@sumdoor/db/schema";
import { TRANSFER_KINDS } from "@sumdoor/db/vocabularies";
import { dayGap, isCandidate, isVisibleRow, orderedIds, pairKey } from "@sumdoor/ledger/candidates";
import { fingerprint } from "@sumdoor/ledger/fingerprint";
import type { DatedRate, MoneyCurrency } from "@sumdoor/ledger/fx";
import {
  AUTO_LINK_THRESHOLD,
  classifyTransferKind,
  deriveFxSpreadMinor,
  scoreTransfers,
  TRANSFER_WINDOWS,
  type TransferKind,
  type TransferPair,
  type TransferVerdict,
} from "@sumdoor/ledger/transfers";
import { and, arrayOverlaps, asc, eq, inArray, ne, or, sql } from "drizzle-orm";
import { z } from "zod";

import { systemCategoryBySlug } from "../enrichment/read-contracts";
import { lookupRate } from "../fx/rate-read";
import { dismissalMoves, followDismissals } from "./duplicate-decisions";
import { holdBaseCurrency, resnapshotTransactions, snapshotBase } from "./fx";
import { withLedgerWrite } from "./ledger-write";
import {
  lockPurchaseCredits,
  type RefundLocks,
  refundRefusal,
  requireLocked,
  withRefundRefusal,
} from "./refund-history";
import { classifyTransactions, refreshPurchaseCredits } from "./refunds";
import { triggerSnapshot, type WriteHooks } from "./snapshot-trigger";

export class TransferRefusal extends Error {
  constructor(
    message: string,
    readonly code: "FORBIDDEN" | "CONFLICT" = "FORBIDDEN",
  ) {
    super(message);
  }
}

export const evidenceSchema = z.record(z.string(), z.literal(true));
type Legs = ReadonlyMap<string, Leg>;
type Base = MoneyCurrency | null;
const byId = (rows: Leg[]) => new Map(rows.map((row) => [row.id, row]));
const legWhere = (spaceId: string, id: string) => and(eq(t.spaceId, spaceId), eq(t.id, id));
const pairWhere = (spaceId: string, id: string) => and(eq(p.spaceId, spaceId), eq(p.id, id));
const refusalWhere = (spaceId: string, aId: string, bId: string) =>
  and(eq(refusals.spaceId, spaceId), eq(refusals.aId, aId), eq(refusals.bId, bId));
const pairIds = (pair: Pair) => [pair.outflowTxnId, pair.inflowTxnId, ...pair.feeTxnIds];

function hasAmount(row: Leg): row is Leg & { amountMinor: number } {
  return row.amountMinor !== null;
}

function requireLeg(rows: Legs, id: string) {
  const row = rows.get(id);
  if (!row || !isVisibleRow(row) || !hasAmount(row))
    throw new TransferRefusal("Transfer leg unavailable");
  return row;
}

function datedPairs(db: Db, base: Base) {
  const cache = new Map<string, DatedRate | null>();
  return async (a: Leg, b: Leg, fees: Leg[]): Promise<TransferPair> => {
    if (!base || a.currency === b.currency) return { a, b, fees };
    const rates = new Map<string, DatedRate>();
    const date = a.effectiveDate;
    for (const { currency } of [a, b, ...fees]) {
      if (currency === base.code) continue;
      const key = currency + date;
      if (!cache.has(key))
        cache.set(key, await lookupRate(db, { base: currency, quote: base.code, date }));
      const rate = cache.get(key);
      if (rate && rate.rateDate <= date) rates.set(currency, { rate: rate.rate, rateDate: date });
    }
    return { a, b, fees, fx: { base, rates } };
  };
}

type RateReader = ReturnType<typeof datedPairs>;
async function spread(
  rate: RateReader,
  rows: Legs,
  outflowId: string,
  inflowId: string,
  feeTxnIds: readonly string[],
) {
  const pair = await rate(
    requireLeg(rows, outflowId),
    requireLeg(rows, inflowId),
    feeTxnIds.map((id) => requireLeg(rows, id)),
  );
  const fxSpreadMinor = deriveFxSpreadMinor(pair);
  return {
    fxSpreadMinor,
    fxSpreadCurrency: fxSpreadMinor === null ? null : (pair.fx?.base.code ?? null),
  };
}

async function lockedPairs(
  db: Db,
  spaceId: string,
  ids: string[],
  extra: string[] = [],
  scope?: RefundLocks,
) {
  const filter = inArray(p.id, ids);
  const before = await transferPairs(db, spaceId, filter);
  const targets = [...before.flatMap(pairIds), ...extra];
  const locked = scope ?? (await lockPurchaseCredits(db, spaceId, targets));
  const rows = byId(await transferRows(db, spaceId, inArray(t.id, targets)));
  requireLocked(locked, [...rows.values()]);
  const pairs = await transferPairs(db, spaceId, filter, true);
  for (const pair of pairs) for (const id of pairIds(pair)) requireLeg(rows, id);
  return { pairs, rows, locked };
}

export async function refreshOutflowRate(db: Db, spaceId: string, pair: Pair, locked: RefundLocks) {
  const rows = byId(await transferRows(db, spaceId, inArray(t.id, pairIds(pair))));
  requireLocked(locked, [...rows.values()]);
  const rate = datedPairs(db, await holdBaseCurrency(db, spaceId));
  const { outflowTxnId, inflowTxnId, feeTxnIds } = pair;
  const values = await spread(rate, rows, outflowTxnId, inflowTxnId, feeTxnIds);
  await db
    .update(p)
    .set({ ...values, fxRateDate: requireLeg(rows, outflowTxnId).effectiveDate })
    .where(pairWhere(spaceId, pair.id));
}

export async function rebuildSpreads(db: Db, spaceId: string, to: string) {
  const base = await holdBaseCurrency(db, spaceId);
  if (base?.code !== to) return 0;
  const conversions = await transferPairs(
    db,
    spaceId,
    sql`exists (
    select from public.transactions o join public.transactions i on i.space_id=o.space_id
    where o.space_id=${p.spaceId} and o.id=${p.outflowTxnId} and i.id=${p.inflowTxnId} and i.currency<>o.currency)`,
  );
  const { pairs, rows } = await lockedPairs(
    db,
    spaceId,
    conversions.map((pair) => pair.id),
  );
  const rate = datedPairs(db, base);
  let changed = 0;
  for (const pair of pairs) {
    const update = await spread(rate, rows, pair.outflowTxnId, pair.inflowTxnId, pair.feeTxnIds);
    if (
      update.fxSpreadMinor === pair.fxSpreadMinor &&
      update.fxSpreadCurrency === pair.fxSpreadCurrency
    )
      continue;
    await db.update(p).set(update).where(pairWhere(spaceId, pair.id));
    changed++;
  }
  return changed;
}

export function isProviderFee(fee: Leg | typeof t.$inferSelect) {
  return (
    isCandidate(fee) &&
    !fee.splitsStale &&
    !fee.manual &&
    !!fee.providerTxnId?.trim() &&
    !fee.transferId &&
    fee.flowType === "fees_interest" &&
    (fee.providerMode === "fee" || fee.method === "fee") &&
    fee.amountMinor !== null &&
    fee.amountMinor < 0
  );
}

async function checkFees(
  db: Db,
  spaceId: string,
  rows: Legs,
  { outflowId, inflowId, feeTxnIds }: Pick<Link, "outflowId" | "inflowId" | "feeTxnIds">,
  currentId?: string,
) {
  const ids = [outflowId, inflowId, ...feeTxnIds];
  if (new Set(ids).size !== ids.length)
    throw new TransferRefusal("Repeated Transfer leg or fee", "CONFLICT");
  for (const id of feeTxnIds) {
    if (!isProviderFee(requireLeg(rows, id)))
      throw new TransferRefusal("Invalid Transfer fee", "CONFLICT");
  }
  const [claimed] = await transferPairs(
    db,
    spaceId,
    and(arrayOverlaps(p.feeTxnIds, ids), currentId ? ne(p.id, currentId) : undefined),
    true,
  );
  if (claimed) throw new TransferRefusal("Transfer fee already linked", "CONFLICT");
}

export async function setTransferFees(db: Db, spaceId: string, id: string, feeTxnIds: string[]) {
  const base = await holdBaseCurrency(db, spaceId);
  const {
    pairs: [pair],
    rows,
  } = await lockedPairs(db, spaceId, [id], feeTxnIds);
  if (!pair) throw new TransferRefusal("Transfer unavailable");
  await checkFees(
    db,
    spaceId,
    rows,
    {
      outflowId: pair.outflowTxnId,
      inflowId: pair.inflowTxnId,
      feeTxnIds,
    },
    pair.id,
  );
  await writeFees(db, pair, rows, feeTxnIds, datedPairs(db, base));
}

async function writeFees(db: Db, pair: Pair, rows: Legs, feeTxnIds: string[], rate: RateReader) {
  const { spaceId, id } = pair;
  const values = await spread(rate, rows, pair.outflowTxnId, pair.inflowTxnId, feeTxnIds);
  if (
    pair.feeTxnIds.join() !== feeTxnIds.join() ||
    values.fxSpreadMinor !== pair.fxSpreadMinor ||
    values.fxSpreadCurrency !== pair.fxSpreadCurrency
  )
    await db
      .update(p)
      .set({ ...values, feeTxnIds })
      .where(pairWhere(spaceId, id));
}

function linkEvent(pair: Pair): DomainEvent {
  const {
    id: transferId,
    kind,
    outflowTxnId: outflowId,
    inflowTxnId: inflowId,
    feeTxnIds,
    fxSpreadMinor,
    status,
  } = pair;
  return {
    event: "transfer.linked",
    keyParts: [transferId],
    payload: {
      transferId,
      kind,
      outflowId,
      inflowId,
      feeTxnIds,
      ...(fxSpreadMinor === null ? {} : { fxSpreadMinor }),
      status,
    },
    undo: { op: "unlink", transferId, outflowId, inflowId, feeTxnIds },
  };
}

function canWriteKind(row: Pick<Leg, "lockedFields" | "kind">, kind: TransferKind | "standard") {
  return !row.lockedFields.includes("kind") || row.kind === kind;
}

async function writeLeg(
  db: Db,
  row: Leg,
  change: { kind: TransferKind; transferId: string } | "unlink" | "replay",
) {
  const kind = typeof change === "string" ? "standard" : change.kind;
  const transferId = typeof change === "string" ? null : change.transferId;
  const keepKind = change === "replay" && row.lockedFields.includes("kind");
  if (!keepKind && !canWriteKind(row, kind))
    throw new TransferRefusal("Locked Transaction kind", "CONFLICT");
  await db
    .update(t)
    .set({
      transferId,
      ...(keepKind ? {} : { kind }),
      ...(row.synthetic && transferId === null ? { removedAt: sql`now()` } : {}),
    })
    .where(legWhere(row.spaceId, row.id));
}

type Link = {
  outflowId: string;
  inflowId: string;
  feeTxnIds: readonly string[];
  kind: TransferKind;
  score: string;
  evidence: Readonly<Record<string, true>>;
  status: "auto" | "confirmed";
  fxSpreadMinor: number | null;
  fxSpreadCurrency: string | null;
};

type PairLeg = Pick<Leg, "accountId" | "amountMinor" | "transferId" | "synthetic">;

function canPair(out: PairLeg, incoming: PairLeg) {
  return (
    out.accountId !== incoming.accountId &&
    !out.transferId &&
    !incoming.transferId &&
    !(out.synthetic && incoming.synthetic) &&
    out.amountMinor !== null &&
    out.amountMinor < 0 &&
    incoming.amountMinor !== null &&
    incoming.amountMinor > 0
  );
}

async function storePair(db: Db, spaceId: string, rows: Legs, locked: RefundLocks, input: Link) {
  const { outflowId, inflowId, kind, score, status, evidence, fxSpreadMinor, fxSpreadCurrency } =
    input;
  const out = requireLeg(rows, outflowId);
  const incoming = requireLeg(rows, inflowId);
  if (!canPair(out, incoming)) throw new TransferRefusal("Invalid Transfer legs", "CONFLICT");
  await checkFees(db, spaceId, rows, input);
  const [aId, bId] = orderedIds(outflowId, inflowId);
  const [pair] = await db
    .insert(p)
    .values({
      spaceId,
      outflowTxnId: outflowId,
      inflowTxnId: inflowId,
      kind,
      score,
      status,
      evidence,
      fxSpreadMinor,
      fxSpreadCurrency,
      fxRateDate: out.effectiveDate,
      feeTxnIds: [...input.feeTxnIds],
    })
    .returning();
  if (!pair) throw new Error("Transfer insert failed");
  for (const leg of [out, incoming]) await writeLeg(db, leg, { kind, transferId: pair.id });
  await classifyTransactions(db, spaceId, [out.id, incoming.id], { locked });
  if (incoming.kind === "refund") await resnapshotTransactions(db, spaceId, [incoming.id]);
  await db
    .update(suggestions)
    .set({ status: "accepted" })
    .where(
      and(
        eq(suggestions.spaceId, spaceId),
        eq(suggestions.aId, aId),
        eq(suggestions.bId, bId),
        eq(suggestions.status, "open"),
      ),
    );
  await closeSuggestions(db, spaceId, aId, bId);
  return linkEvent(pair);
}

type Confirmation = {
  suggestionId?: string;
  outflowId: string;
  inflowId: string;
  feeTxnIds?: readonly string[];
};
export async function linkPair(
  db: Db,
  spaceId: string,
  { outflowId, inflowId, feeTxnIds = [], suggestionId }: Confirmation,
  scope?: RefundLocks,
) {
  const base = await holdBaseCurrency(db, spaceId);
  const ids = [outflowId, inflowId, ...feeTxnIds];
  const locked = scope ?? (await lockPurchaseCredits(db, spaceId, ids));
  const rows = byId(await transferRows(db, spaceId, inArray(t.id, ids)));
  requireLocked(locked, [...rows.values()]);
  const out = requireLeg(rows, outflowId),
    incoming = requireLeg(rows, inflowId);
  const kind = classifyTransferKind(out, incoming);
  if (kind === "standard") throw new TransferRefusal("Invalid Transfer destination", "CONFLICT");
  const [aId, bId] = orderedIds(outflowId, inflowId);
  await db.delete(refusals).where(refusalWhere(spaceId, aId, bId));
  const [proposal] = await db
    .select()
    .from(suggestions)
    .where(
      and(
        eq(suggestions.spaceId, spaceId),
        eq(suggestions.aId, aId),
        eq(suggestions.bId, bId),
        eq(suggestions.status, "open"),
      ),
    );
  if (suggestionId && proposal?.id !== suggestionId)
    throw new TransferRefusal("Suggestion unavailable");
  const values = await spread(datedPairs(db, base), rows, outflowId, inflowId, feeTxnIds);
  return storePair(db, spaceId, rows, locked, {
    outflowId,
    inflowId,
    feeTxnIds,
    kind,
    ...values,
    status: "confirmed",
    score: proposal?.score ?? "1.0000",
    evidence: evidenceSchema.parse(proposal?.evidence ?? {}),
  });
}

async function mirror(db: Db, spaceId: string, leg: Leg, accountId: string, amountMinor: number) {
  const account = await getAccountById(db, spaceId, accountId);
  if (
    !account ||
    !account.enabled ||
    (!account.manual && account.connectionId !== null) ||
    accountId === leg.accountId ||
    !Number.isSafeInteger(amountMinor) ||
    leg.amountMinor === null ||
    Math.sign(amountMinor) !== -Math.sign(leg.amountMinor)
  )
    throw new TransferRefusal("Invalid mirror Account or amount");
  const { currency } = account;
  const bookedDate = leg.effectiveDate;
  const snapshot = await snapshotBase(db, spaceId, {
    amountMinor,
    currency,
    bookedDate,
    authorizedDate: null,
  });
  const [id] = await insertTransactions(db, spaceId, [
    {
      accountId,
      amountMinor,
      currency,
      bookedDate,
      synthetic: true,
      providerTxnId: null,
      status: "posted",
      rawDescription: leg.rawDescription,
      fingerprint: fingerprint({
        accountId,
        amountMinor,
        currency,
        description: leg.rawDescription,
      }),
      ...snapshot,
    },
  ]);
  if (!id) throw new Error("Missing mirror");
  return amountMinor > 0
    ? { outflowId: leg.id, inflowId: id }
    : { inflowId: leg.id, outflowId: id };
}

export async function linkMirror(
  db: Db,
  spaceId: string,
  input: { transactionId: string; accountId: string; amountMinor: number },
  hooks: WriteHooks,
) {
  await holdBaseCurrency(db, spaceId);
  const locked = await lockPurchaseCredits(db, spaceId, [input.transactionId]);
  const [leg] = await transferRows(db, spaceId, eq(t.id, input.transactionId));
  if (!leg || !isCandidate(leg) || leg.transferId)
    throw new TransferRefusal("Unavailable mirror source");
  const ids = await mirror(db, spaceId, leg, input.accountId, input.amountMinor);
  const event = await linkPair(db, spaceId, ids, new Set([...locked, ids.outflowId, ids.inflowId]));
  await triggerSnapshot(db, spaceId, hooks);
  return event;
}

type Move = "supersession" | "relink" | "merge" | "mirror";
export async function moveCanonical(
  db: Db,
  spaceId: string,
  fromId: string,
  toId: string,
  change: Move,
  scope?: RefundLocks,
  moveFiles?: typeof import("./write-contracts").moveLedgerAttachments,
  decisions?: MergeState["decisions"],
) {
  const from = fromId.toLowerCase();
  const to = toId.toLowerCase();
  const base = await holdBaseCurrency(db, spaceId);
  const affected = await transferPairs(
    db,
    spaceId,
    or(
      eq(p.outflowTxnId, from),
      eq(p.inflowTxnId, from),
      sql`${p.feeTxnIds} @> array[${from}::uuid]`,
    ),
  );
  const { rows, pairs, locked } = await lockedPairs(
    db,
    spaceId,
    affected.map((row) => row.id),
    [from, to],
    scope,
  );
  const prior = requireLeg(rows, from),
    next = requireLeg(rows, to);
  if (
    from === to ||
    prior.accountId !== next.accountId ||
    prior.currency !== next.currency ||
    next.synthetic ||
    (pairs.length > 0 && next.transferId) ||
    (prior.transferId !== null && !pairs.some((pair) => pair.id === prior.transferId)) ||
    (change === "supersession" && (prior.status !== "pending" || next.status !== "posted")) ||
    (change === "mirror" &&
      (!prior.synthetic ||
        prior.fingerprint === null ||
        prior.fingerprint !== next.fingerprint ||
        prior.amountMinor !== next.amountMinor ||
        !prior.transferId))
  )
    throw new Error("Inconsistent canonical move");
  const rate = datedPairs(db, base);
  const replace = (id: string) => (id === from ? to : id);
  for (const pair of pairs) {
    const outflowTxnId = replace(pair.outflowTxnId),
      inflowTxnId = replace(pair.inflowTxnId);
    const out = requireLeg(rows, outflowTxnId),
      incoming = requireLeg(rows, inflowTxnId);
    if (out.amountMinor >= 0 || incoming.amountMinor <= 0 || out.accountId === incoming.accountId)
      throw new Error("Inconsistent Transfer reassignment");
    const feeTxnIds = pair.feeTxnIds.map(replace);
    await checkFees(
      db,
      spaceId,
      rows,
      {
        outflowId: outflowTxnId,
        inflowId: inflowTxnId,
        feeTxnIds,
      },
      pair.id,
    );
    const values = await spread(rate, rows, outflowTxnId, inflowTxnId, feeTxnIds);
    await db
      .update(p)
      .set({ outflowTxnId, inflowTxnId, feeTxnIds, fxRateDate: out.effectiveDate, ...values })
      .where(pairWhere(spaceId, pair.id));
    if (prior.transferId) {
      await writeLeg(db, next, { kind: pair.kind, transferId: pair.id });
      if (next.kind === "refund") await resnapshotTransactions(db, spaceId, [next.id]);
    }
  }
  await db
    .update(t)
    .set({
      transferId: null,
      ...(change === "supersession" ? { supersededById: to } : { mergedIntoId: to }),
    })
    .where(legWhere(spaceId, from));
  await classifyTransactions(db, spaceId, [next.id], { locked, move: { from, to } });
  await refreshPurchaseCredits(db, spaceId, [from], locked);
  await moveRejections(db, spaceId, from, to);
  const moves = dismissalMoves(decisions ?? (await relatedDecisions(db, spaceId, [from, to])), {
    canonicalId: to,
    loserId: from,
  });
  if (moves.length)
    await withLedgerWrite(db, spaceId, (write) => followDismissals(write, spaceId, moves));
  const onSource = and(eq(attachments.spaceId, spaceId), eq(attachments.transactionId, from));
  const existing = await db.select({ id: attachments.id }).from(attachments).where(onSource);
  const moved = moveFiles
    ? await moveFiles(
        db,
        spaceId,
        from,
        to,
        existing.map((row) => row.id),
        "forward",
      )
    : await db
        .update(attachments)
        .set({ transactionId: to })
        .where(onSource)
        .returning({ id: attachments.id });
  if (moved.length !== existing.length) throw new Error("Incomplete canonical Attachment move");
  await closeSuggestions(db, spaceId, from, prior.transferId ? to : undefined);
  return canonicalMove(to, from);
}

export function canonicalMove(
  canonicalId: string,
  loserId: string,
  direction: "forward" | "undo" = "forward",
) {
  return {
    event: "transaction.canonical_moved",
    keyParts: [canonicalId, loserId],
    payload: { canonicalId, loserId, direction },
    undo: null,
  } as const;
}

async function replaceMirrors(
  db: Db,
  spaceId: string,
  matches: Awaited<ReturnType<typeof matchingMirrors>>,
  locked: RefundLocks,
) {
  const seen = new Set<string>(),
    ambiguous = new Set<string>();
  for (const { mirrorId, realId } of matches) {
    for (const id of [mirrorId, realId]) {
      if (seen.has(id)) ambiguous.add(id);
      seen.add(id);
    }
  }
  const events: DomainEvent[] = [];
  for (const { mirrorId, realId } of matches) {
    if (ambiguous.has(mirrorId) || ambiguous.has(realId)) continue;
    events.push(await moveCanonical(db, spaceId, mirrorId, realId, "mirror", locked));
  }
  return events;
}

type Suggestion = Extract<TransferVerdict, { status: "suggested" }>;
async function suggest(
  db: Db,
  spaceId: string,
  input: Suggestion,
): Promise<DomainEvent | undefined> {
  const { kind, score, evidence } = input;
  const [aId, bId] = orderedIds(input.outflowId, input.inflowId);
  const [row] = await db
    .insert(suggestions)
    .values({ spaceId, kind, score, evidence, aId, bId, status: "open" })
    .onConflictDoNothing()
    .returning({ suggestionId: suggestions.id });
  if (row)
    return {
      event: "transfer.suggested",
      keyParts: [aId, bId],
      payload: { ...row, aId, bId, kind, score, evidence },
      undo: null,
    };
}

const windowDays = TRANSFER_WINDOWS.cross_currency_or_international;
async function competingPairs(rows: Leg[], rate: RateReader, usedFees: Set<string>) {
  const available = rows
    .filter(hasAmount)
    .filter((row) => isCandidate(row) && !row.transferId && !row.lockedFields.includes("kind"));
  if (new Set(available.map((row) => row.accountId)).size < 2) return [];
  const fees = available.filter((row) => !usedFees.has(row.id) && isProviderFee(row));
  const incoming = available
    .filter((row) => row.amountMinor > 0)
    .map((row) => (row.kind === "refund" ? { ...row, kind: "standard" as const } : row))
    .sort((a, b) => a.effectiveDate.localeCompare(b.effectiveDate));
  const outgoing = available
    .filter((row) => row.amountMinor < 0 && row.mode !== "fee" && row.method !== "fee")
    .sort((a, b) => a.effectiveDate.localeCompare(b.effectiveDate));
  const pairs: TransferPair[] = [];
  let first = 0;
  for (const out of outgoing) {
    for (let at = first; at < incoming.length; at++) {
      const leg = incoming[at];
      if (!leg) continue;
      if (dayGap(out, leg) > windowDays) {
        if (leg.effectiveDate > out.effectiveDate) break;
        first = at + 1;
        continue;
      }
      if (leg.accountId === out.accountId) continue;
      const charges = fees.filter((fee) => {
        const side = fee.accountId === out.accountId ? out : leg;
        if (
          fee.accountId !== side.accountId ||
          fee.effectiveDate !== side.effectiveDate ||
          fee.currency !== side.currency
        )
          return false;
        return out.currency === leg.currency
          ? -BigInt(fee.amountMinor) === -BigInt(out.amountMinor) - BigInt(leg.amountMinor)
          : !!side.providerBankRef && side.providerBankRef === fee.providerBankRef;
      });
      if (!charges.length) pairs.push(await rate(out, leg, []));
      else for (const fee of charges) pairs.push(await rate(out, leg, [fee]));
    }
  }
  return pairs;
}

export async function detectTransfers(db: Db, spaceId: string, source: PostedSource) {
  const base = await holdBaseCurrency(db, spaceId);
  const possible = await detectionRows(db, spaceId, source, windowDays, false);
  const matches = await matchingMirrors(db, spaceId, source);
  const mirrorIds = matches.map((match) => match.mirrorId);
  const pairs = mirrorIds.length
    ? await transferPairs(
        db,
        spaceId,
        or(inArray(p.inflowTxnId, mirrorIds), inArray(p.outflowTxnId, mirrorIds)),
      )
    : [];
  const locked = await lockPurchaseCredits(db, spaceId, [
    ...possible.map((row) => row.id),
    ...pairs.flatMap(pairIds),
    ...matches.flatMap(({ realId, mirrorId }) => [realId, mirrorId]),
  ]);
  const moves = await replaceMirrors(
    db,
    spaceId,
    await matchingMirrors(db, spaceId, source),
    locked,
  );
  const legs = await detectionRows(db, spaceId, source, windowDays, false);
  requireLocked(locked, legs);
  const rows = byId(legs);
  const targets = new Set(
    legs
      .filter((row) =>
        "transactionId" in source
          ? row.id === source.transactionId
          : row.importBatchId === source.importBatchId,
      )
      .map((row) => row.id),
  );
  const linked = await transferPairs(db, spaceId);
  const rejected = await db.select().from(refusals).where(eq(refusals.spaceId, spaceId));
  const rate = datedPairs(db, base);
  const { verdicts, withdrawals } = scoreTransfers({
    spaceId,
    pairs: await competingPairs(legs, rate, new Set(linked.flatMap((row) => row.feeTxnIds))),
    cashAccounts: await manualCashAccounts(db, spaceId),
    cashCategoryId: await systemCategoryBySlug(db, "cash"),
    unmatchedOutflows: legs.filter(
      (row) => targets.has(row.id) && !row.lockedFields.includes("kind"),
    ),
    linked: linked.map((row) => ({
      outflowId: row.outflowTxnId,
      inflowId: row.inflowTxnId,
      feeTxnIds: row.feeTxnIds,
    })),
    rejected: new Set(rejected.map((row) => pairKey(row.aId, row.bId))),
  });
  const events: DomainEvent[] = [...moves];
  const claimed = new Set<string>();
  for (const verdict of verdicts) {
    if (
      verdict.status !== "auto" ||
      (!targets.has(verdict.outflowId) && !targets.has(verdict.inflowId))
    )
      continue;
    events.push(await storePair(db, spaceId, rows, locked, verdict));
    claimed.add(verdict.outflowId);
    claimed.add(verdict.inflowId);
  }
  for (const verdict of verdicts) {
    if (
      verdict.status !== "suggested" ||
      (!targets.has(verdict.outflowId) && !targets.has(verdict.inflowId)) ||
      claimed.has(verdict.outflowId) ||
      claimed.has(verdict.inflowId)
    )
      continue;
    const event = await suggest(db, spaceId, verdict);
    if (event) events.push(event);
  }
  const choices = [];
  let inserted = 0;
  for (const plan of withdrawals) {
    if (!targets.has(plan.outflowId)) continue;
    const out = requireLeg(rows, plan.outflowId);
    switch (plan.action) {
      case "choose":
        choices.push(plan);
        break;
      case "mirror": {
        const [remembered] = await db
          .select({ id: refusals.id })
          .from(refusals)
          .innerJoin(
            t,
            and(
              eq(t.spaceId, refusals.spaceId),
              or(eq(t.id, refusals.aId), eq(t.id, refusals.bId)),
            ),
          )
          .where(
            and(
              eq(refusals.spaceId, spaceId),
              or(eq(refusals.aId, out.id), eq(refusals.bId, out.id)),
              eq(t.synthetic, true),
              eq(t.accountId, plan.accountId),
            ),
          );
        if (remembered) break;
        const ids = await mirror(db, spaceId, out, plan.accountId, -out.amountMinor);
        const [created] = await transferRows(db, spaceId, eq(t.id, ids.inflowId));
        if (!created) throw new Error("Missing mirror leg");
        rows.set(created.id, created);
        events.push(
          await storePair(db, spaceId, rows, new Set([...locked, created.id]), {
            ...ids,
            kind: plan.kind,
            status: "auto",
            score: AUTO_LINK_THRESHOLD,
            evidence: { atm: true, exact_amount: true },
            feeTxnIds: [],
            fxSpreadMinor: null,
            fxSpreadCurrency: null,
          }),
        );
        inserted++;
        break;
      }
      case "unallocated": {
        const categoryId = out.lockedFields.includes("category_id")
          ? out.categoryId
          : plan.categoryId;
        const flowType =
          out.lockedFields.includes("flow_type") || out.flowTypeOverride
            ? out.flowType
            : plan.flowType;
        if (out.categoryId !== categoryId || out.flowType !== flowType || out.kind !== plan.kind)
          await db
            .update(t)
            .set({ kind: plan.kind, flowType, categoryId })
            .where(legWhere(spaceId, out.id));
        break;
      }
      default: {
        const neverPlan: never = plan;
        throw new Error(String(neverPlan));
      }
    }
  }
  return {
    events,
    choices,
    inserted,
    replaced: moves.length,
    refresh: inserted > 0 || moves.length > 0 || (await hasMirrorChange(db, spaceId, source)),
  };
}

const unlinkSchema = z.strictObject({
  op: z.literal("unlink"),
  transferId: z.guid(),
  outflowId: z.guid(),
  inflowId: z.guid(),
  feeTxnIds: z.array(z.guid()),
});
const restoreSchema = z.strictObject({
  op: z.literal("restore"),
  outflowId: z.guid(),
  inflowId: z.guid(),
  feeTxnIds: z.array(z.guid()),
  kind: z.enum(TRANSFER_KINDS),
  score: z.string(),
  evidence: evidenceSchema,
  status: z.enum(["auto", "confirmed"]),
  mirrorId: z.guid().nullable(),
  refusalId: z.guid().nullable(),
});
export const TRANSFER_UNDO = z.object({
  undo: z.discriminatedUnion("op", [
    unlinkSchema,
    restoreSchema,
    z.strictObject({
      op: z.literal("reopen"),
      refusalId: z.guid(),
      suggestionId: z.guid(),
      aId: z.guid(),
      bId: z.guid(),
    }),
  ]),
});
type TransferUndo = z.infer<typeof TRANSFER_UNDO>;

async function remember(db: Db, spaceId: string, aId: string, bId: string, reason?: string) {
  const [row] = await db
    .insert(refusals)
    .values({ spaceId, aId, bId, reason: reason ?? null })
    .returning({ id: refusals.id });
  if (!row) throw new Error("Missing rejection");
  return row.id;
}

export async function detachRemovedTransactions(
  db: Db,
  spaceId: string,
  removed: ReadonlySet<string>,
  locked: RefundLocks,
) {
  const affected = await linkedTransfers(db, spaceId, [...removed], true);
  if (!affected.length) return [];
  const ids = affected.flatMap(pairIds);
  const linked = await transferRows(db, spaceId, inArray(t.id, ids));
  requireLocked(locked, linked);
  const rows = byId(linked.map((row) => ({ ...row, held: false })));
  for (const id of ids) requireLeg(rows, id);
  const rate = datedPairs(db, await holdBaseCurrency(db, spaceId));
  const events: DomainEvent[] = [];
  for (const pair of affected) {
    if (removed.has(pair.outflowTxnId) || removed.has(pair.inflowTxnId)) {
      events.push(await detachPair(db, pair, rows, locked, { kind: "replay" }));
    } else {
      const fees = pair.feeTxnIds.filter((id) => !removed.has(id));
      await writeFees(db, pair, rows, fees, rate);
    }
  }
  return events;
}

type UserDetachment =
  { kind: "unlink"; hooks: WriteHooks } | { kind: "reject"; hooks: WriteHooks; reason?: string };

async function detach(
  db: Db,
  spaceId: string,
  id: string,
  action: UserDetachment,
  scope?: RefundLocks,
): Promise<DomainEvent> {
  await holdBaseCurrency(db, spaceId);
  const {
    pairs: [pair],
    rows,
    locked,
  } = await lockedPairs(db, spaceId, [id], [], scope);
  if (!pair) throw new TransferRefusal("Transfer unavailable");
  return detachPair(db, pair, rows, locked, action);
}

async function detachPair(
  db: Db,
  pair: Pair,
  rows: Legs,
  locked: RefundLocks,
  action: UserDetachment | { kind: "replay" },
): Promise<DomainEvent> {
  const { spaceId, id } = pair;
  const { outflowTxnId: outflowId, inflowTxnId: inflowId, kind, status, score, feeTxnIds } = pair;
  const [aId, bId] = orderedIds(outflowId, inflowId);
  const evidence = evidenceSchema.parse(pair.evidence);
  let mirrorId = null;
  for (const legId of [aId, bId]) {
    const leg = requireLeg(rows, legId);
    await writeLeg(db, leg, action.kind === "replay" ? "replay" : "unlink");
    if (leg.synthetic) mirrorId = leg.id;
  }
  await db.delete(p).where(pairWhere(spaceId, id));
  await classifyTransactions(db, spaceId, [aId, bId], { locked });
  const refusalId =
    action.kind === "reject" ? await remember(db, spaceId, aId, bId, action.reason) : null;
  if (mirrorId && action.kind !== "replay") await triggerSnapshot(db, spaceId, action.hooks);
  return {
    event: action.kind === "reject" ? "transfer.rejected" : "transfer.unlinked",
    keyParts: [aId, bId],
    payload: { transferId: id, aId, bId, kind, score, evidence },
    undo: {
      op: "restore",
      outflowId,
      inflowId,
      kind,
      status,
      score,
      evidence,
      feeTxnIds,
      mirrorId,
      refusalId,
    },
  };
}

export function unlink(db: Db, spaceId: string, id: string, hooks: WriteHooks) {
  return detach(db, spaceId, id, { kind: "unlink", hooks });
}

export async function reject(
  db: Db,
  spaceId: string,
  input: { transferId: string } | { suggestionId: string },
  hooks: WriteHooks,
  reason?: string,
): Promise<DomainEvent> {
  if ("transferId" in input)
    return detach(db, spaceId, input.transferId, { kind: "reject", hooks, reason });
  const { suggestionId } = input;
  const open = and(
    eq(suggestions.spaceId, spaceId),
    eq(suggestions.id, suggestionId),
    eq(suggestions.status, "open"),
  );
  const [proposed] = await db
    .select({ aId: suggestions.aId, bId: suggestions.bId })
    .from(suggestions)
    .where(open);
  if (!proposed) throw new TransferRefusal("Suggestion unavailable");
  const legs = await transferRows(db, spaceId, inArray(t.id, [proposed.aId, proposed.bId]), {
    lock: true,
  });
  if (legs.length !== 2 || legs.some((leg) => leg.transferId || !isCandidate(leg)))
    throw new TransferRefusal("Suggestion unavailable");
  const [row] = await db.update(suggestions).set({ status: "rejected" }).where(open).returning();
  if (!row) throw new TransferRefusal("Suggestion unavailable");
  const { aId, bId, kind, score } = row;
  const refusalId = await remember(db, spaceId, aId, bId, reason);
  return {
    event: "transfer.rejected",
    keyParts: [aId, bId],
    payload: { suggestionId, aId, bId, kind, score, evidence: evidenceSchema.parse(row.evidence) },
    undo: { op: "reopen", suggestionId, refusalId, aId, bId },
  };
}

const stale = { ok: false, refusal: { code: "CONFLICT", reason: "undo_stale" } } as const;
export const checkTransferUndo = withRefundRefusal(prepareTransferUndo);

async function prepareTransferUndo(db: Db, spaceId: string, { undo }: TransferUndo) {
  const base = await holdBaseCurrency(db, spaceId);
  const [a, b] = undo.op === "reopen" ? [undo.aId, undo.bId] : [undo.outflowId, undo.inflowId];
  const ids = undo.op === "reopen" ? [a, b] : [a, b, ...undo.feeTxnIds];
  const locked = await lockPurchaseCredits(db, spaceId, ids);
  const rows = await db
    .select()
    .from(t)
    .where(and(eq(t.spaceId, spaceId), inArray(t.id, ids)))
    .orderBy(asc(t.id))
    .for("update");
  if (rows.length !== ids.length) return stale;
  const first = rows.find((row) => row.id === a);
  const second = rows.find((row) => row.id === b);
  if (!first || !second) return stale;
  for (const row of [first, second]) {
    const mirror = undo.op === "restore" && row.id === undo.mirrorId;
    if (mirror && (!row.synthetic || !row.removedAt)) return stale;
    if (
      !isVisibleRow({ ...row, held: row.splitsStale, removedAt: mirror ? null : row.removedAt }) ||
      row.amountMinor === null ||
      row.transferId !== (undo.op === "unlink" ? undo.transferId : null)
    )
      return stale;
    if (undo.op !== "reopen" && !canWriteKind(row, undo.op === "restore" ? undo.kind : "standard"))
      return stale;
  }
  const fees = rows.filter((row) => row.id !== a && row.id !== b);
  if (!fees.every(isProviderFee)) return stale;
  if (undo.op === "unlink") {
    const [pair] = await transferPairs(db, spaceId, eq(p.id, undo.transferId), true);
    if (
      !pair ||
      pair.outflowTxnId !== a ||
      pair.inflowTxnId !== b ||
      pair.feeTxnIds.join() !== undo.feeTxnIds.join()
    )
      return stale;
  } else {
    const [aId, bId] = orderedIds(a, b);
    const [refusal] = await db
      .select()
      .from(refusals)
      .where(refusalWhere(spaceId, aId, bId))
      .for("update");
    if ((refusal?.id ?? null) !== undo.refusalId) return stale;
    if (undo.op === "restore") {
      if (!canPair(first, second)) return stale;
      const [claimed] = await transferPairs(db, spaceId, arrayOverlaps(p.feeTxnIds, ids));
      if (claimed) return stale;
    } else {
      const reviews = await db
        .select({ id: suggestions.id, status: suggestions.status })
        .from(suggestions)
        .where(
          and(
            eq(suggestions.spaceId, spaceId),
            eq(suggestions.aId, aId),
            eq(suggestions.bId, bId),
            or(eq(suggestions.id, undo.suggestionId), eq(suggestions.status, "open")),
          ),
        )
        .orderBy(asc(suggestions.id))
        .for("update");
      if (
        reviews.length !== 1 ||
        reviews[0]?.id !== undo.suggestionId ||
        reviews[0].status !== "rejected"
      )
        return stale;
    }
  }
  return { ok: true, prepared: { base, locked } } as const;
}

export function undoTransfer(...args: Parameters<typeof applyTransferUndo>) {
  return applyTransferUndo(...args).catch((error: unknown) => ({
    ...refundRefusal(error),
    events: [] as const,
  }));
}

async function applyTransferUndo(
  db: Db,
  spaceId: string,
  { undo }: TransferUndo,
  hooks: WriteHooks,
  { base, locked }: { base: Base; locked: RefundLocks },
) {
  if (undo.op === "unlink") {
    const event = await detach(db, spaceId, undo.transferId, { kind: "unlink", hooks }, locked);
    return { ok: true, events: [{ ...event, undo: null }] } as const;
  }
  if (undo.refusalId)
    await db
      .delete(refusals)
      .where(and(eq(refusals.spaceId, spaceId), eq(refusals.id, undo.refusalId)));
  if (undo.op === "reopen") {
    const [row] = await db
      .update(suggestions)
      .set({ status: "open" })
      .where(
        and(
          eq(suggestions.spaceId, spaceId),
          eq(suggestions.id, undo.suggestionId),
          eq(suggestions.status, "rejected"),
        ),
      )
      .returning();
    if (!row) throw new Error("Stale suggestion");
    const { aId, bId, kind, score } = row;
    return {
      ok: true,
      events: [
        {
          event: "transfer.suggested",
          keyParts: [aId, bId],
          payload: {
            aId,
            bId,
            kind,
            score,
            evidence: evidenceSchema.parse(row.evidence),
            suggestionId: row.id,
          },
          undo: null,
        },
      ],
    } as const;
  }
  if (undo.mirrorId) {
    await db.update(t).set({ removedAt: null }).where(legWhere(spaceId, undo.mirrorId));
    await triggerSnapshot(db, spaceId, hooks);
  }
  const rows = byId(
    await transferRows(
      db,
      spaceId,
      inArray(t.id, [undo.outflowId, undo.inflowId, ...undo.feeTxnIds]),
      { lock: true },
    ),
  );
  const values = await spread(
    datedPairs(db, base),
    rows,
    undo.outflowId,
    undo.inflowId,
    undo.feeTxnIds,
  );
  const event = await storePair(db, spaceId, rows, locked, { ...undo, ...values });
  return { ok: true, events: [{ ...event, undo: null }] } as const;
}
