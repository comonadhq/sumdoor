import type { Db } from "@sumdoor/db/queries/db";
import { lockInboxItem, lockMatching, setMatchStatus } from "@sumdoor/db/queries/inbox";
import { matchSuggestions } from "@sumdoor/db/schema";
import { and, eq, sql } from "drizzle-orm";

import type { DomainEvent } from "../emission";
import { type CreateTransactionFromInbox, inboxLink } from "../ledger/read-contracts";
import { withInboxWrite } from "./match";

export const INBOX_TRANSACTION_SCOPE = "transactions.write";

export function createFromItem(
  db: Db,
  spaceId: string,
  input: Parameters<CreateTransactionFromInbox>[2],
  hooks: Parameters<CreateTransactionFromInbox>[3],
  create: CreateTransactionFromInbox,
) {
  return withInboxWrite(db, spaceId, async (write) => {
    await lockMatching(write, spaceId);
    const item = await lockInboxItem(write, spaceId, input.id);
    if (!item) return { ok: false, refusal: { code: "FORBIDDEN" } } as const;
    if (
      (item.type !== "receipt" && item.type !== "invoice") ||
      (item.status !== "pending" && item.status !== "suggested" && item.status !== "no_match") ||
      (await inboxLink(write, spaceId, item.id, "any"))
    )
      return { ok: false, refusal: { code: "CONFLICT", reason: "stale_match" } } as const;
    if (item.currency && item.currency !== input.currency)
      return { ok: false, refusal: { code: "BAD_REQUEST", reason: "currency_mismatch" } } as const;
    const created = await create(write, spaceId, input, hooks);
    if (!created.ok) return created;

    await write
      .update(matchSuggestions)
      .set({ status: "expired", decidedAt: sql`clock_timestamp()` })
      .where(
        and(
          eq(matchSuggestions.spaceId, spaceId),
          eq(matchSuggestions.inboxItemId, item.id),
          eq(matchSuggestions.status, "open"),
        ),
      );
    await setMatchStatus(write, spaceId, item.id, true);
    const event: DomainEvent = {
      event: "inbox.transaction_created",
      keyParts: [item.id],
      payload: {
        inboxItemId: item.id,
        transactionId: created.result.id,
        accountId: created.result.accountId,
      },
    };
    return { ...created, events: [...created.events, event] };
  });
}
