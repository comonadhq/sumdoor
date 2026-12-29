import { and, asc, desc, eq, sql } from "drizzle-orm";

import { inboxBlocklist, inboxItems, matchSuggestions } from "../schema";
import type { InboxSource } from "../vocabularies";
import type { Db } from "./db";

export async function hasSenderBlock(db: Db, spaceId: string, senderPattern: string) {
  const pattern = senderPattern.trim().toLowerCase();
  if (!pattern) return false;
  const [block] = await db
    .select({ id: inboxBlocklist.id })
    .from(inboxBlocklist)
    .where(and(eq(inboxBlocklist.spaceId, spaceId), eq(inboxBlocklist.senderPattern, pattern)));
  return block !== undefined;
}

export async function inboxItemByPath(db: Db, spaceId: string, original: string) {
  const [item] = await db
    .select()
    .from(inboxItems)
    .where(and(eq(inboxItems.spaceId, spaceId), sql`${inboxItems.filePaths}[1] = ${original}`));
  return item ?? null;
}

type Arrival = { readonly original: string } & (
  | { readonly source: Exclude<InboxSource, "email"> }
  | {
      readonly source: "email";
      readonly messageId: string;
      readonly sender: string;
      readonly subject: string | null;
      readonly authVerdict: unknown;
    }
);

export async function createOrReuseInboxItem(db: Db, spaceId: string, input: Arrival) {
  const provenance =
    input.source === "email"
      ? {
          messageId: input.messageId,
          sender: input.sender,
          subject: input.subject,
          authVerdict: input.authVerdict,
        }
      : {};
  const [created] = await db
    .insert(inboxItems)
    .values({ spaceId, filePaths: [input.original], source: input.source, ...provenance })
    .onConflictDoNothing()
    .returning();
  if (created) return { outcome: "created" as const, item: created };
  const item = await inboxItemByPath(db, spaceId, input.original);
  if (!item) throw new Error("Inbox original disappeared during reuse");
  return { outcome: "reused" as const, item };
}

export async function lockInboxItem(db: Db, spaceId: string, inboxItemId: string) {
  const [item] = await db
    .select()
    .from(inboxItems)
    .where(and(eq(inboxItems.spaceId, spaceId), eq(inboxItems.id, inboxItemId)))
    .for("update");
  return item ?? null;
}

export function openSuggestionsForItem(db: Db, spaceId: string, inboxItemId: string) {
  return db
    .select()
    .from(matchSuggestions)
    .where(
      and(
        eq(matchSuggestions.spaceId, spaceId),
        eq(matchSuggestions.inboxItemId, inboxItemId),
        eq(matchSuggestions.status, "open"),
      ),
    )
    .orderBy(desc(matchSuggestions.confidence), asc(matchSuggestions.id));
}

export async function openSuggestionForTransaction(db: Db, spaceId: string, transactionId: string) {
  const [suggestion] = await db
    .select()
    .from(matchSuggestions)
    .where(
      and(
        eq(matchSuggestions.spaceId, spaceId),
        eq(matchSuggestions.transactionId, transactionId),
        eq(matchSuggestions.status, "open"),
      ),
    );
  return suggestion ?? null;
}
