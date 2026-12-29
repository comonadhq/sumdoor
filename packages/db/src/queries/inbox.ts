import { and, asc, desc, eq, gt, inArray, isNotNull, ne, sql } from "drizzle-orm";

import { inboxBlocklist, inboxItems, matchSuggestions } from "../schema";
import type { InboxSource, InboxStatus } from "../vocabularies";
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

export type Arrival = { readonly original: string } & (
  | { readonly source: Exclude<InboxSource, "email"> }
  | {
      readonly source: "email";
      readonly messageId: string;
      readonly sender: string;
      readonly subject: string | null;
      readonly authVerdict: { readonly spf: string; readonly dkim?: string };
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
  if (input.source === "email") {
    const [promoted] = await db
      .update(inboxItems)
      .set({ source: "email", ...provenance })
      .where(
        and(
          eq(inboxItems.spaceId, spaceId),
          sql`${inboxItems.filePaths}[1] = ${input.original}`,
          ne(inboxItems.source, "email"),
        ),
      )
      .returning();
    if (promoted) return { outcome: "promoted" as const, item: promoted };
  }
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

export async function lockOriginal(db: Db, original: string) {
  await db.execute(sql`select pg_advisory_xact_lock(hashtextextended(${original}, 0))`);
}

export async function getInboxItem(db: Db, spaceId: string, id: string) {
  const [row] = await db
    .select()
    .from(inboxItems)
    .where(and(eq(inboxItems.spaceId, spaceId), eq(inboxItems.id, id)));
  return row ?? null;
}

export async function listInbox(
  db: Db,
  spaceId: string,
  query: {
    limit: number;
    after?: string | undefined;
    status?: InboxStatus[] | undefined;
    source?: InboxSource | undefined;
  },
) {
  const { id, receivedAt, status, source } = inboxItems;
  const rows = await db
    .select()
    .from(inboxItems)
    .where(
      and(
        eq(inboxItems.spaceId, spaceId),
        query.status && inArray(status, query.status),
        query.source && eq(source, query.source),
        query.after !== undefined
          ? sql`(${receivedAt},${id}) < (select i.received_at,i.id from public.inbox_items i where i.space_id=${spaceId} and i.id=${query.after})`
          : undefined,
      ),
    )
    .orderBy(desc(receivedAt), desc(id))
    .limit(query.limit + 1);
  const blocklist = await db
    .select({ senderPattern: inboxBlocklist.senderPattern, reason: inboxBlocklist.reason })
    .from(inboxBlocklist)
    .where(eq(inboxBlocklist.spaceId, spaceId))
    .orderBy(asc(inboxBlocklist.senderPattern));
  const items = rows.slice(0, query.limit);
  return { items, blocklist, next: rows.length > query.limit ? (items.at(-1)?.id ?? null) : null };
}

type Extraction = Pick<
  typeof inboxItems.$inferSelect,
  | "type"
  | "extracted"
  | "lineItems"
  | "amountMinor"
  | "currency"
  | "date"
  | "dueDate"
  | "merchantGuess"
  | "productNames"
>;

export async function saveExtraction(db: Db, spaceId: string, id: string, values: Extraction) {
  const [saved] = await db
    .update(inboxItems)
    .set({ ...values, status: "pending" })
    .where(
      and(
        eq(inboxItems.spaceId, spaceId),
        eq(inboxItems.id, id),
        eq(inboxItems.status, "processing"),
      ),
    )
    .returning({ id: inboxItems.id });
  return saved !== undefined;
}

export function invoicesForBackfill(db: Db, spaceId: string, after?: string) {
  const { id, type, dueDate, date, amountMinor, currency, merchantGuess, extracted, status } =
    inboxItems;
  return db
    .select({
      inboxItemId: id,
      dueDate,
      date,
      amountMinor,
      currency,
      merchantGuess,
      status,
      invoiceNumber: sql<string | null>`${extracted} ->> 'invoiceNumber'`,
    })
    .from(inboxItems)
    .where(
      and(
        eq(inboxItems.spaceId, spaceId),
        eq(type, "invoice"),
        isNotNull(dueDate),
        ne(status, "processing"),
        after ? gt(id, after) : undefined,
      ),
    )
    .orderBy(asc(id))
    .limit(100);
}

export function invoiceGroup(db: Db, spaceId: string, invoiceNumber: string) {
  const { id, type, extracted } = inboxItems;
  return db
    .select({ inboxItemId: id })
    .from(inboxItems)
    .where(
      and(
        eq(inboxItems.spaceId, spaceId),
        eq(type, "invoice"),
        sql`${extracted} ->> 'invoiceNumber' = ${invoiceNumber}`,
      ),
    )
    .orderBy(asc(id));
}

export async function inboxDelivery(db: Db, spaceId: string, inboxItemId: string) {
  const {
    id,
    status,
    type,
    amountMinor,
    currency,
    date,
    dueDate,
    merchantGuess,
    lineItems,
    extracted,
  } = inboxItems;
  const [row] = await db
    .select({
      id,
      status,
      type,
      amountMinor,
      currency,
      date,
      dueDate,
      merchantGuess,
      lineItems,
      extractedHash: sql<string | null>`${extracted} ->> 'extractedHash'`,
    })
    .from(inboxItems)
    .where(and(eq(inboxItems.spaceId, spaceId), eq(id, inboxItemId)));
  return row;
}

export async function lockMatching(db: Db, spaceId: string) {
  await db.execute(
    sql`select pg_advisory_xact_lock(hashtextextended('inbox.match:' || ${spaceId}::text,0))`,
  );
}

export async function appliedImportEvent(db: Db, spaceId: string, key: string) {
  const { spaceId: owner, evidence, id } = matchSuggestions;
  const [result] = await db
    .select({ id })
    .from(matchSuggestions)
    .where(
      and(
        eq(owner, spaceId),
        sql`${key}::text in (${evidence}->>'importUndoKey',${evidence}->>'restoreKey')`,
      ),
    )
    .limit(1);
  return result !== undefined;
}

export function matchDocuments(
  db: Db,
  spaceId: string,
  window: { first: string; last: string },
  days: { before: number; receipt: number; invoice: number },
) {
  const { id, type, status, date } = inboxItems;
  return db
    .select()
    .from(inboxItems)
    .where(
      and(
        eq(inboxItems.spaceId, spaceId),
        inArray(status, ["pending", "suggested"]),
        inArray(type, ["receipt", "invoice"]),
        sql`${date} between ${window.first}::date - (case when ${type}='invoice' then ${days.invoice}::int else ${days.receipt}::int end)
      and ${window.last}::date + ${days.before}::int`,
      ),
    )
    .orderBy(id)
    .for("update");
}

export async function setMatchStatus(db: Db, spaceId: string, id: string, matched = false) {
  const open = sql`exists (select 1 from public.match_suggestions s where s.space_id=${spaceId} and s.inbox_item_id=${id} and s.status='open')`;
  const status = matched ? "matched" : sql`case when ${open} then 'suggested' else 'pending' end`;
  await db
    .update(inboxItems)
    .set({ status })
    .where(
      and(eq(inboxItems.spaceId, spaceId), eq(inboxItems.id, id), ne(inboxItems.status, status)),
    );
}

export async function matchHistory(db: Db, spaceId: string, days: number) {
  const { id, status, confidence, decidedAt, evidence } = matchSuggestions;
  const labels = await db
    .select({
      id,
      status,
      confidence,
      pair: sql<unknown>`${evidence}->'normalisedNamePair'`,
      age: sql<number>`floor(extract(epoch from (statement_timestamp()-${decidedAt}))/86400)::int`,
    })
    .from(matchSuggestions)
    .where(
      and(
        eq(matchSuggestions.spaceId, spaceId),
        inArray(status, ["confirmed", "declined"]),
        sql`${decidedAt} between statement_timestamp() - make_interval(days => ${days}::int) and statement_timestamp()`,
      ),
    )
    .orderBy(decidedAt, id);
  const [previous] = await db
    .select({ evidence })
    .from(matchSuggestions)
    .where(and(eq(matchSuggestions.spaceId, spaceId), sql`${evidence} ? 'calibratedAt'`))
    .orderBy(desc(sql`(${evidence}->>'calibratedAt')::timestamptz`), desc(id))
    .limit(1);
  return { labels, previous: previous?.evidence };
}

export async function matchExclusions(
  db: Db,
  spaceId: string,
  inboxItemId: string,
  restore: boolean,
) {
  const s = matchSuggestions;
  const rows = await db
    .select({
      id: s.transactionId,
      open: sql<boolean>`${s.status}='open' and ${s.inboxItemId}=${inboxItemId}`,
    })
    .from(s)
    .where(
      and(
        eq(s.spaceId, spaceId),
        sql`(${s.status}='open' or (${s.inboxItemId}=${inboxItemId} and
       not (${s.status}='expired' and (
         ${s.evidence} ? 'staleFacts' or ${s.evidence} @> '{"supersededByConfirm":true}'::jsonb
         or (${restore} and ${s.evidence} ? 'importUndoKey')))))`,
      ),
    )
    .orderBy(s.id)
    .for("update");
  return { excluded: rows.map((row) => row.id), openCount: rows.filter((row) => row.open).length };
}
