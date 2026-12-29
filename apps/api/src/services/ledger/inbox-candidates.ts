import type { Db } from "@sumdoor/db/queries/db";
import { currencyExponents } from "@sumdoor/db/queries/fx_snapshots";
import { visibleTransactionsWhere } from "@sumdoor/db/queries/transactions";
import { attachments, transactions as tx } from "@sumdoor/db/schema";
import { CANDIDATES } from "@sumdoor/inbox";
import { and, asc, desc, eq, inArray, isNotNull, or, sql } from "drizzle-orm";

import { baseCurrency } from "../access/read-contracts";
import { convertOn } from "../fx/read-contracts";

export type InboxSourceRestriction =
  | { transactionId: string }
  | { importBatchId: string; restoredIds?: readonly string[] }
  | { syncRunId: string };

function selected(source?: InboxSourceRestriction) {
  if (!source) return undefined;
  if ("transactionId" in source) return eq(tx.id, source.transactionId);
  if ("syncRunId" in source) return sql`false`;
  return and(
    eq(tx.importBatchId, source.importBatchId),
    source.restoredIds && ids(source.restoredIds),
  );
}

function ids(values: readonly string[]) {
  return sql`${tx.id} in (select value::uuid from jsonb_array_elements_text(${JSON.stringify(values)}::jsonb))`;
}

function posted(spaceId: string) {
  return and(eq(tx.spaceId, spaceId), visibleTransactionsWhere(), eq(tx.status, "posted"));
}

function unattached() {
  return sql`not exists (select 1 from public.attachments a where a.space_id=${tx.spaceId} and a.transaction_id=${tx.id})`;
}

export async function inboxSourceWindow(db: Db, spaceId: string, source: InboxSourceRestriction) {
  const [window] = await db
    .select({
      first: sql<string | null>`min(${tx.effectiveDate})::text`,
      last: sql<string | null>`max(${tx.effectiveDate})::text`,
    })
    .from(tx)
    .where(and(posted(spaceId), selected(source), unattached()));
  return window?.first && window.last ? { first: window.first, last: window.last } : null;
}

export async function removedImportRows(
  db: Db,
  spaceId: string,
  importBatchId: string,
  removed: readonly string[],
) {
  const rows = await db
    .select({ id: tx.id })
    .from(tx)
    .where(
      and(
        eq(tx.spaceId, spaceId),
        eq(tx.importBatchId, importBatchId),
        ids(removed),
        isNotNull(tx.removedAt),
      ),
    )
    .orderBy(tx.id)
    .for("update");
  return rows.map((row) => row.id);
}

interface InboxQuery {
  type: "receipt" | "invoice";
  date: string;
  name: string | null;
  amountMinor: number;
  currency: string;
  excludeTransactionIds: readonly string[];
  source?: InboxSourceRestriction | undefined;
}

export async function inboxDocumentBase(
  db: Db,
  spaceId: string,
  { currency, amountMinor, date }: Pick<InboxQuery, "currency" | "amountMinor" | "date">,
) {
  const base = await baseCurrency(db, spaceId);
  if (!base) return null;
  const result = await convertOn(db, { currency, amountMinor, date, to: base.code });
  return {
    currency: base.code,
    exponent: base.exponent,
    amountMinor: result.state === "ready" ? result.data.amountMinor : null,
  };
}

export async function inboxMatchCandidates(db: Db, spaceId: string, query: InboxQuery) {
  const { date, name, currency, amountMinor, excludeTransactionIds, source, type } = query;
  const base = await inboxDocumentBase(db, spaceId, query);
  const exponent = (await currencyExponents(db, new Set([currency]))).get(currency);
  if (exponent === undefined) throw new Error("Unknown document currency");
  const title = sql<
    string | null
  >`coalesce(nullif(${tx.displayName},''),nullif(${tx.counterpartyName},''),${tx.rawDescription})`;
  const similarity = sql<number>`greatest(
    extensions.word_similarity(${name}::text, ${title}),
    extensions.word_similarity(${title}, ${name}::text), 0
  )`;
  const total = Math.abs(amountMinor);
  const native = sql`${tx.currency}=${currency} and
    abs(abs(${tx.amountMinor}::numeric)-${total}::numeric) <= greatest(${CANDIDATES.native.units * 10 ** exponent}::numeric,
      ${total}::numeric * ${CANDIDATES.native.percent}::numeric / 100)`;
  const converted = base?.amountMinor == null ? null : Math.abs(base.amountMinor);
  const common =
    converted !== null && base
      ? sql`${tx.baseCurrency}=${base.currency} and
    abs(abs(${tx.baseAmountMinor}::numeric)-${converted}::numeric) <= greatest(${CANDIDATES.base.units * 10 ** base.exponent}::numeric,
      ${converted}::numeric * ${CANDIDATES.base.percent}::numeric / 100)`
      : undefined;
  const rows = await db
    .select({
      id: tx.id,
      imported: sql<boolean>`${tx.importBatchId} is not null`,
      name: title,
      date: tx.effectiveDate,
      amountMinor: tx.amountMinor,
      currency: tx.currency,
      baseCurrency: tx.baseCurrency,
      baseAmountMinor: tx.baseAmountMinor,
      merchantId: tx.merchantId,
      lockedFields: tx.lockedFields,
      similarity,
    })
    .from(tx)
    .where(
      and(
        posted(spaceId),
        unattached(),
        selected(source),
        excludeTransactionIds.length ? sql`not (${ids(excludeTransactionIds)})` : undefined,
        documentWindow(date, type),
        or(native, common, sql`${similarity} >= ${CANDIDATES.similarity}`),
      ),
    )
    .orderBy(desc(similarity), asc(tx.id))
    .limit(CANDIDATES.limit);
  return {
    base,
    reason: converted === null ? ("missing_rate" as const) : null,
    candidates: rows.map((row) => ({
      ...row,
      base:
        base && row.baseCurrency === base.currency
          ? { ...base, amountMinor: row.baseAmountMinor }
          : null,
    })),
  };
}

export async function lockInboxTransactions(
  db: Db,
  spaceId: string,
  transactionIds: readonly string[],
) {
  if (!transactionIds.length) return;
  await db
    .select({ id: tx.id })
    .from(tx)
    .where(and(eq(tx.spaceId, spaceId), ids(transactionIds)))
    .orderBy(tx.id)
    .for("update");
}

function documentWindow(date: string, type: InboxQuery["type"]) {
  return sql`${tx.effectiveDate} between ${date}::date - ${CANDIDATES.before}::int and ${date}::date + ${CANDIDATES[type]}::int`;
}

export function inboxTransactionsForRecheck(
  db: Db,
  spaceId: string,
  scope: InboxSourceRestriction | Pick<InboxQuery, "date" | "type">,
) {
  const condition = "date" in scope ? documentWindow(scope.date, scope.type) : selected(scope);
  return db
    .select({ id: tx.id })
    .from(tx)
    .where(and(eq(tx.spaceId, spaceId), condition));
}

export async function inboxLink(
  db: Db,
  spaceId: string,
  inboxItemId: string,
  mode: "visible" | "lock" | "any" = "visible",
) {
  const query = db
    .select({ attachmentId: attachments.id, transactionId: attachments.transactionId })
    .from(attachments)
    .where(
      and(
        eq(attachments.spaceId, spaceId),
        eq(attachments.inboxItemId, inboxItemId),
        mode === "any"
          ? undefined
          : inArray(
              attachments.transactionId,
              db
                .select({ id: tx.id })
                .from(tx)
                .where(and(eq(tx.spaceId, spaceId), visibleTransactionsWhere())),
            ),
      ),
    );
  const [link] = await (mode === "lock" ? query.for("update") : query);
  return link ?? null;
}
