import type { Db } from "@sumdoor/db/queries/db";
import {
  lockInboxItem,
  openSuggestionForTransaction,
  openSuggestionsForItem,
} from "@sumdoor/db/queries/inbox";
import { MATCH_TYPES } from "@sumdoor/db/vocabularies";
import { z } from "zod";

import { availableInboxTransactions, inboxDocumentBase, inboxLink } from "../ledger/read-contracts";

export async function inboxAttachmentSource(db: Db, spaceId: string, inboxItemId: string) {
  const item = await lockInboxItem(db, spaceId, inboxItemId);
  if (!item || !item.type || item.type === "other") return null;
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
  const visible = await availableInboxTransactions(
    db,
    spaceId,
    rows.map((row) => row.transactionId),
  );
  return rows.filter((row) => visible.has(row.transactionId)).map((row) => SUGGESTION.parse(row));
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
