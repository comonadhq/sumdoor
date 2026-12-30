import type { Db } from "@sumdoor/db/queries/db";
import {
  appliedImportEvent,
  lockInboxItem,
  lockMatching,
  matchDocuments,
  matchExclusions,
  matchHistory,
  setMatchStatus,
} from "@sumdoor/db/queries/inbox";
import { inboxItems, matchSuggestions as suggestions } from "@sumdoor/db/schema";
import { MERCHANT_ALIAS_KINDS } from "@sumdoor/db/vocabularies";
import {
  calibrate,
  CALIBRATED_FLOOR,
  CALIBRATION,
  CANDIDATES,
  normaliseMatchName,
  rankMatches,
} from "@sumdoor/inbox";
import { and, eq, inArray, or, type SQL, sql } from "drizzle-orm";
import { z } from "zod";

import { serviceContextStatement } from "../../api/roles";
import { spaceOwnerId } from "../access/read-contracts";
import type { DomainEvent } from "../emission";
import {
  inboxLink,
  inboxMatchCandidates,
  type InboxSourceRestriction,
  inboxSourceWindow,
  inboxTransactionsForRecheck,
  lockInboxTransactions,
  removedImportRows,
} from "../ledger/read-contracts";
import { mergedMerchantWinners } from "../notifications/read-contracts";

export async function withInboxWrite<T>(db: Db, spaceId: string, work: (write: Db) => Promise<T>) {
  const [role] = await db.execute(sql`select current_user='authenticated' as scoped`);
  if (!role?.scoped) return work(db);
  if (!(await spaceOwnerId(db, spaceId))) throw new Error("Space unavailable");
  try {
    return await db.transaction(async (write) => {
      await write.execute(serviceContextStatement(null));
      return work(write);
    });
  } finally {
    await db.execute(sql`set local role authenticated`);
  }
}

const checkpoint = z.object({
  suggestedFloor: z.int().min(CALIBRATED_FLOOR.min).max(CALIBRATED_FLOOR.max),
  lastDecisionId: z.guid().nullable(),
  labelCount: z.int().nonnegative(),
});
const pair = z.tuple([z.string(), z.string()]);
const merchant = z.object({
  merchantEvidence: z.object({ merchantId: z.guid().nullable(), source: z.string() }),
});
const aliasSources: ReadonlySet<string> = new Set(MERCHANT_ALIAS_KINDS);
type DocumentRow = typeof inboxItems.$inferSelect;

function documentName(item: DocumentRow) {
  const fields = z
    .object({ merchant: z.string().nullish(), issuer: z.string().nullish() })
    .safeParse(item.extracted);
  return item.merchantGuess ?? fields.data?.merchant ?? fields.data?.issuer ?? null;
}

const baseSnapshot = z
  .object({
    currency: z.string(),
    exponent: z.int(),
    amountMinor: z.int().nullable(),
  })
  .nullable();
type BaseSnapshot = z.output<typeof baseSnapshot>;

function sameBase(saved: BaseSnapshot, current: BaseSnapshot) {
  return (
    saved?.currency === current?.currency &&
    saved?.exponent === current?.exponent &&
    saved?.amountMinor === current?.amountMinor
  );
}

const datedAmount = z.object({
  date: z.string(),
  currency: z.string(),
  amountMinor: z.int(),
  base: baseSnapshot,
});
const sourceFacts = z.object({
  type: z.enum(["receipt", "invoice"]),
  normalisedNamePair: pair,
  document: datedAmount,
  transaction: datedAmount,
});

export async function currentMatchFacts(
  db: Db,
  spaceId: string,
  item: DocumentRow,
  suggestion: typeof suggestions.$inferSelect,
) {
  const { type, date, currency, amountMinor } = item;
  if ((type !== "receipt" && type !== "invoice") || !date || !currency || amountMinor === null)
    return false;
  const saved = sourceFacts.safeParse(suggestion.evidence).data;
  if (
    !saved ||
    saved.type !== type ||
    saved.document.date !== date ||
    saved.document.currency !== currency ||
    saved.document.amountMinor !== amountMinor
  )
    return false;
  const name = documentName(item);
  const { candidates, base } = await inboxMatchCandidates(db, spaceId, {
    type,
    date,
    currency,
    amountMinor,
    name,
    excludeTransactionIds: [],
    source: { transactionId: suggestion.transactionId },
  });
  const [row] = candidates;
  return (
    !!row &&
    saved.transaction.date === row.date &&
    saved.transaction.currency === row.currency &&
    saved.transaction.amountMinor === row.amountMinor &&
    sameBase(saved.document.base, base) &&
    sameBase(saved.transaction.base, row.base) &&
    saved.normalisedNamePair[0] === normaliseMatchName(name) &&
    saved.normalisedNamePair[1] === normaliseMatchName(row.name) &&
    (currency === row.currency || (base?.amountMinor != null && row.base?.amountMinor != null))
  );
}

async function profileFor(db: Db, spaceId: string) {
  const { labels, previous } = await matchHistory(db, spaceId, CALIBRATION.days);
  const memory = new Map<string, { daysSinceDecline: number; confirmationsSince: number }>();
  const decisions = labels.flatMap(({ status, id, confidence, pair: stored, age }) => {
    if (status !== "confirmed" && status !== "declined") return [];
    const names = pair.safeParse(stored).data;
    if (names?.[0] && names[1]) {
      const key = JSON.stringify(names);
      if (status === "declined") memory.set(key, { daysSinceDecline: age, confirmationsSince: 0 });
      else {
        const last = memory.get(key);
        if (last) last.confirmationsSince++;
      }
    }
    return [{ status, id, confidence }];
  });
  const floors = calibrate(decisions, checkpoint.safeParse(previous).data);
  return { floors: { ...floors, labelCount: decisions.length }, memory };
}

type Profile = Awaited<ReturnType<typeof profileFor>>;
type Search =
  | { inboxItemId: string; source?: never; restoreKey?: never }
  | { source: InboxSourceRestriction; restoreKey?: string; inboxItemId?: never };

async function searchDocument(
  db: Db,
  spaceId: string,
  item: DocumentRow,
  { source, restoreKey }: Search,
) {
  const { type, date, currency, amountMinor, id: inboxItemId } = item;
  if (
    (type !== "receipt" && type !== "invoice") ||
    !date ||
    !currency ||
    amountMinor === null ||
    (item.status !== "pending" && item.status !== "suggested") ||
    (await inboxLink(db, spaceId, inboxItemId, "any"))
  )
    return null;
  const { excluded, openCount } = await matchExclusions(db, spaceId, inboxItemId, !!restoreKey);
  if (openCount >= CANDIDATES.limit) return null;
  const name = documentName(item);
  const query = {
    type,
    date,
    name,
    currency,
    amountMinor,
    excludeTransactionIds: excluded,
    source,
  } as const;
  const first = await inboxMatchCandidates(db, spaceId, query);
  if (!first.candidates.length) return null;
  const ids = first.candidates.map((row) => row.id);
  return { query, ids, openCount, item };
}

type Selection = NonNullable<Awaited<ReturnType<typeof searchDocument>>>;

async function proposals(
  db: Db,
  spaceId: string,
  profile: Profile,
  { query, ids, openCount, item }: Selection,
) {
  const { name, date, currency, amountMinor, type } = query;
  const inboxItemId = item.id;
  if (await inboxLink(db, spaceId, inboxItemId, "any")) return [];
  const { candidates, base } = await inboxMatchCandidates(db, spaceId, query);
  const evidence = merchant.safeParse(item.extracted).data?.merchantEvidence;
  const selected = candidates.filter((row) => ids.includes(row.id));
  const merchantIds = evidence?.merchantId
    ? [evidence.merchantId, ...selected.flatMap((row) => row.merchantId ?? [])]
    : [];
  const winners = await mergedMerchantWinners(db, spaceId, [...new Set(merchantIds)]);
  const resolve = (id: string) => winners.get(id) ?? id;
  const facts = selected.map((row) => {
    const memory = profile.memory.get(
      JSON.stringify([normaliseMatchName(name), normaliseMatchName(row.name)]),
    );
    const sameMerchant =
      !!evidence?.merchantId &&
      !!row.merchantId &&
      resolve(row.merchantId) === resolve(evidence.merchantId);
    return {
      ...row,
      knownMerchant: sameMerchant,
      activeAlias: sameMerchant && aliasSources.has(evidence.source),
      ...(memory && { memory }),
    };
  });
  const { floors } = profile;
  const scores = rankMatches(
    type,
    { name, date, currency, amountMinor, base },
    facts,
    floors.lastDecisionId ? { ...floors, lastDecisionId: floors.lastDecisionId } : undefined,
  );
  return scores
    .filter((row) => row.matchType !== null)
    .slice(0, CANDIDATES.limit - openCount)
    .map((row) => {
      const candidate = candidates.find((candidate) => candidate.id === row.id);
      if (!candidate) throw new Error("Missing scored Transaction");
      return { inboxItemId, row, similarity: candidate.similarity, imported: candidate.imported };
    });
}

async function expireStaleSuggestions(
  db: Db,
  spaceId: string,
  items: DocumentRow[],
  search: Search,
): Promise<DomainEvent[]> {
  const [item] = items;
  const scope =
    search.source ??
    (item?.date && (item.type === "receipt" || item.type === "invoice")
      ? { date: item.date, type: item.type }
      : null);
  const affected = or(
    inArray(
      suggestions.inboxItemId,
      items.map(({ id }) => id),
    ),
    scope
      ? inArray(suggestions.transactionId, inboxTransactionsForRecheck(db, spaceId, scope))
      : undefined,
  );
  return expireOpen(db, spaceId, affected);
}

export async function expireCanonicalSuggestions(
  db: Db,
  spaceId: string,
  canonicalId: string,
  loserId: string,
) {
  await lockMatching(db, spaceId);
  return expireOpen(db, spaceId, inArray(suggestions.transactionId, [canonicalId, loserId]));
}

async function expireOpen(
  db: Db,
  spaceId: string,
  affected: SQL | undefined,
): Promise<DomainEvent[]> {
  const open = await db
    .select({ item: inboxItems, suggestion: suggestions })
    .from(suggestions)
    .innerJoin(
      inboxItems,
      and(eq(inboxItems.spaceId, spaceId), eq(inboxItems.id, suggestions.inboxItemId)),
    )
    .where(and(eq(suggestions.spaceId, spaceId), eq(suggestions.status, "open"), affected))
    .orderBy(inboxItems.id, suggestions.id)
    .for("update");
  if (!open.length) return [];
  await lockInboxTransactions(
    db,
    spaceId,
    open.map(({ suggestion }) => suggestion.transactionId),
  );
  const stale: string[] = [];
  const changed = new Set<string>();
  for (const { item, suggestion } of open) {
    if (await currentMatchFacts(db, spaceId, item, suggestion)) continue;
    stale.push(suggestion.id);
    if (item.status === "suggested") changed.add(item.id);
  }
  if (!stale.length) return [];
  const expired = await db
    .update(suggestions)
    .set({
      status: "expired",
      decidedAt: sql`clock_timestamp()`,
      evidence: sql`${suggestions.evidence} || '{"staleFacts":true}'::jsonb`,
    })
    .where(and(eq(suggestions.spaceId, spaceId), inArray(suggestions.id, stale)))
    .returning({
      suggestionId: suggestions.id,
      inboxItemId: suggestions.inboxItemId,
      transactionId: suggestions.transactionId,
    });
  for (const id of changed) await setMatchStatus(db, spaceId, id);
  return expired.map((payload) => ({
    event: "receipt.match_expired",
    keyParts: [payload.suggestionId],
    payload,
    undo: null,
  }));
}

function compareIds(a: string, b: string) {
  return a < b ? -1 : a > b ? 1 : 0;
}

export async function match(db: Db, spaceId: string, search: Search) {
  await lockMatching(db, spaceId);
  if (search.restoreKey && (await appliedImportEvent(db, spaceId, search.restoreKey))) return [];
  let items: DocumentRow[];
  if (search.inboxItemId !== undefined) {
    const item = await lockInboxItem(db, spaceId, search.inboxItemId);
    if (!item) return null;
    items = [item];
  } else {
    const window = await inboxSourceWindow(db, spaceId, search.source);
    items = window ? await matchDocuments(db, spaceId, window, CANDIDATES) : [];
  }
  const events = await expireStaleSuggestions(db, spaceId, items, search);
  if (!items.length) return events;
  const selections: Selection[] = [];
  for (const item of items) {
    const result = await searchDocument(db, spaceId, item, search);
    if (result) selections.push(result);
  }
  if (!selections.length) return events;
  await lockInboxTransactions(db, spaceId, [
    ...new Set(selections.flatMap((selection) => selection.ids)),
  ]);
  const profile = await profileFor(db, spaceId);
  const ranked: Awaited<ReturnType<typeof proposals>> = [];
  for (const selection of selections)
    ranked.push(...(await proposals(db, spaceId, profile, selection)));
  ranked.sort(
    (a, b) =>
      b.row.confidence - a.row.confidence ||
      b.similarity - a.similarity ||
      compareIds(a.inboxItemId, b.inboxItemId) ||
      compareIds(a.row.id, b.row.id),
  );
  const changed = new Set<string>();
  const taken = new Set<string>();
  for (const { inboxItemId, row, imported } of ranked) {
    const { id: transactionId, matchType, evidence, ...scores } = row;
    if (!matchType || taken.has(transactionId)) continue;
    const [inserted] = await db
      .insert(suggestions)
      .values({
        spaceId,
        inboxItemId,
        transactionId,
        matchType,
        ...scores,
        evidence: sql`${JSON.stringify({ ...evidence, ...profile.floors, ...(search.restoreKey && { restoreKey: search.restoreKey }) })}::jsonb ||
        jsonb_build_object('calibratedAt',clock_timestamp())`,
      })
      .onConflictDoNothing()
      .returning({ id: suggestions.id });
    if (!inserted) continue;
    changed.add(inboxItemId);
    taken.add(transactionId);
    const { confidence, ...signals } = scores;
    events.push({
      event: "receipt.match_suggested",
      noticeSource: { origin: imported ? "import" : "live" },
      keyParts: [inboxItemId, transactionId],
      payload: { inboxItemId, suggestions: [{ transactionId, confidence, scores: signals }] },
      undo: null,
    });
  }
  for (const id of changed) await setMatchStatus(db, spaceId, id);
  return events;
}

export async function expireImport(
  db: Db,
  spaceId: string,
  batchId: string,
  removed: readonly string[],
  key: string,
) {
  await lockMatching(db, spaceId);
  if (await appliedImportEvent(db, spaceId, key)) return;
  const ids = await removedImportRows(db, spaceId, batchId, removed);
  if (!ids.length) return;
  const affected = await db
    .update(suggestions)
    .set({
      status: "expired",
      decidedAt: sql`clock_timestamp()`,
      evidence: sql`${suggestions.evidence} || jsonb_build_object('importUndoKey',${key}::text)`,
    })
    .where(
      and(
        eq(suggestions.spaceId, spaceId),
        eq(suggestions.status, "open"),
        inArray(suggestions.transactionId, ids),
      ),
    )
    .returning({ id: suggestions.inboxItemId });
  for (const id of [...new Set(affected.map((row) => row.id))].sort()) {
    const item = await lockInboxItem(db, spaceId, id);
    if (item?.status === "suggested") await setMatchStatus(db, spaceId, id);
  }
}
