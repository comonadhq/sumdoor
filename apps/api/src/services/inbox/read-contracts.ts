import type { Db } from "@sumdoor/db/queries/db";
import {
  getInboxItem,
  lockInboxItem,
  openSuggestionForTransaction,
  openSuggestionsForItem,
} from "@sumdoor/db/queries/inbox";
import { inboxItems, matchSuggestions } from "@sumdoor/db/schema";
import { MATCH_TYPES } from "@sumdoor/db/vocabularies";
import { and, arrayOverlaps, eq, inArray, ne, sql } from "drizzle-orm";
import { z } from "zod";

import { inboxDocumentBase, inboxLink } from "../ledger/read-contracts";
import { currentMatchFacts } from "./match";

export async function merchantEvidenceSpaces(db: Db, merchantId: string) {
  const rows = await db
    .selectDistinct({ spaceId: inboxItems.spaceId })
    .from(inboxItems)
    .where(
      and(
        inArray(inboxItems.status, ["pending", "suggested", "matched", "no_match"]),
        sql`${inboxItems.extracted}->'merchantEvidence'->>'merchantId' = ${merchantId}`,
      ),
    );
  return rows.map(({ spaceId }) => spaceId);
}

export async function hasEmailedItem(db: Db, spaceId: string) {
  const [item] = await db
    .select({ id: inboxItems.id })
    .from(inboxItems)
    .where(and(eq(inboxItems.spaceId, spaceId), eq(inboxItems.source, "email")))
    .limit(1);
  return item !== undefined;
}

export function ownsDocumentPath(spaceId: string, path: string) {
  const prefix = spaceId.toLowerCase() + "/inbox/";
  return (
    path.startsWith(prefix) &&
    path
      .slice(prefix.length)
      .split("/")
      .every((part) => /^[a-zA-Z0-9_-][a-zA-Z0-9._-]*$/.test(part))
  );
}

export async function documentFilesOwned(
  db: Db,
  spaceId: string,
  item: Pick<typeof inboxItems.$inferSelect, "spaceId" | "id" | "filePaths">,
) {
  if (item.spaceId !== spaceId || !item.filePaths.every((path) => ownsDocumentPath(spaceId, path)))
    return false;
  const [shared] = await db
    .select({ id: inboxItems.id })
    .from(inboxItems)
    .where(
      and(
        eq(inboxItems.spaceId, spaceId),
        ne(inboxItems.id, item.id),
        arrayOverlaps(inboxItems.filePaths, item.filePaths),
      ),
    )
    .limit(1);
  return !shared;
}

export async function inboxAttachmentSource(db: Db, spaceId: string, inboxItemId: string) {
  const item = await lockInboxItem(db, spaceId, inboxItemId);
  if (
    !item ||
    !item.type ||
    item.type === "other" ||
    !(await documentFilesOwned(db, spaceId, item))
  )
    return null;
  const [path] = item.filePaths;
  if (!path) throw new Error("Inbox original is missing");
  return {
    inboxItemId: item.id,
    path,
    kind: item.type,
    extracted: item.extracted,
    lineItems: item.lineItems,
  };
}

export {
  getInboxItem,
  invoiceGroup,
  lockInboxItem,
  invoicesForBackfill,
  listInbox,
} from "@sumdoor/db/queries/inbox";

export const SUGGESTION = z.object({
  id: z.guid(),
  inboxItemId: z.guid(),
  transactionId: z.guid(),
  matchType: z.enum(MATCH_TYPES),
  confidence: z.int(),
  nameScore: z.int(),
  amountScore: z.int(),
  currencyScore: z.int(),
  dateScore: z.int(),
  evidence: z.record(z.string(), z.json()),
});
export const MATCH_READ = z.object({
  suggestions: z.array(SUGGESTION),
  unavailableReason: z.enum(["missing_rate", "missing_date", "missing_amount"]).nullable(),
  link: z.object({ transactionId: z.guid(), attachmentId: z.guid() }).nullable(),
});

export async function inboxSuggestions(
  db: Db,
  spaceId: string,
  query: { transactionId: string } | { inboxItemId: string },
) {
  const rows =
    "transactionId" in query
      ? [await openSuggestionForTransaction(db, spaceId, query.transactionId)].filter(
          (row) => row !== null,
        )
      : await openSuggestionsForItem(db, spaceId, query.inboxItemId);
  const [first] = rows;
  if (!first) return [];
  const item = await getInboxItem(db, spaceId, first.inboxItemId);
  if (
    !item ||
    (item.status !== "pending" && item.status !== "suggested") ||
    (await inboxLink(db, spaceId, item.id, "any"))
  )
    return [];
  const current = [];
  for (const row of rows) {
    if (await currentMatchFacts(db, spaceId, item, row)) current.push(SUGGESTION.parse(row));
  }
  return current;
}

export async function inboxMatchRead(
  db: Db,
  spaceId: string,
  item: NonNullable<Awaited<ReturnType<typeof lockInboxItem>>>,
) {
  const { id, date, amountMinor, currency, type } = item;
  const link = await inboxLink(db, spaceId, id);
  const suggestions = link ? [] : await inboxSuggestions(db, spaceId, { inboxItemId: id });
  const unavailableReason =
    link || (type !== "receipt" && type !== "invoice")
      ? null
      : !date
        ? "missing_date"
        : amountMinor === null || !currency
          ? "missing_amount"
          : (await inboxDocumentBase(db, spaceId, { date, amountMinor, currency }))?.amountMinor ==
              null
            ? "missing_rate"
            : null;
  return MATCH_READ.parse({ suggestions, link, unavailableReason });
}

export async function reviewReceipts(db: Db, spaceId: string) {
  const documents = await db
    .selectDistinct({
      id: inboxItems.id,
      receivedAt: inboxItems.receivedAt,
      merchant: inboxItems.merchantGuess,
      date: inboxItems.date,
      amountMinor: inboxItems.amountMinor,
      currency: inboxItems.currency,
    })
    .from(inboxItems)
    .innerJoin(
      matchSuggestions,
      and(eq(matchSuggestions.spaceId, spaceId), eq(matchSuggestions.inboxItemId, inboxItems.id)),
    )
    .where(
      and(
        eq(inboxItems.spaceId, spaceId),
        eq(matchSuggestions.status, "open"),
        inArray(inboxItems.status, ["pending", "suggested"]),
      ),
    );
  const cards = [];
  for (const document of documents) {
    const suggestions = await inboxSuggestions(db, spaceId, { inboxItemId: document.id });
    for (const { id, transactionId, confidence } of suggestions)
      cards.push({ id, transactionId, confidence, document });
  }
  return cards;
}

export async function hasStatement(db: Db, spaceId: string, id: string) {
  const [statement] = await db
    .select({ id: inboxItems.id })
    .from(inboxItems)
    .where(
      and(eq(inboxItems.spaceId, spaceId), eq(inboxItems.id, id), eq(inboxItems.type, "statement")),
    );
  return statement !== undefined;
}
