import type { Db } from "@sumdoor/db/queries/db";
import { lockInboxItem, lockMatching, setMatchStatus } from "@sumdoor/db/queries/inbox";
import { matchSuggestions as s } from "@sumdoor/db/schema";
import { createServerTranslator, SOURCE_LOCALE } from "@sumdoor/i18n";
import { and, eq, or, sql } from "drizzle-orm";
import { z } from "zod";

import type { DomainEvent } from "../emission";
import { inboxLink, type InboxWriters, lockInboxTransactions } from "../ledger/read-contracts";
import { defineUndo } from "../notifications/events";
import { currentMatchFacts, withInboxWrite } from "./match";

type Action = "confirm" | "decline" | "unmatch";
type Input = { id: string; suggestionId?: string | undefined; reason?: string | undefined };
const stale = { ok: false, refusal: { code: "CONFLICT", reason: "stale_match" } } as const;
const missing = { ok: false, refusal: { code: "FORBIDDEN" } } as const;
const undoStale = { ok: false, refusal: { code: "CONFLICT", reason: "undo_stale" } } as const;
const t = createServerTranslator({ locale: SOURCE_LOCALE, namespace: "inbox" });
const decision = z.strictObject({
  op: z.enum(["confirm", "decline", "unmatch"]),
  inboxItemId: z.guid(),
  suggestionId: z.guid(),
  transactionId: z.guid(),
  decisionId: z.guid(),
  attachmentId: z.guid().nullable(),
});
type Decision = z.output<typeof decision>;
const eventName = {
  confirm: "receipt.match_confirmed",
  decline: "receipt.match_declined",
  unmatch: "receipt.unmatched",
} as const;
const expectedStatus = { confirm: "confirmed", decline: "declined", unmatch: "expired" } as const;

async function lockPair(
  db: Db,
  spaceId: string,
  input: Input,
  status: typeof s.$inferSelect.status,
  action: Action | "undo",
) {
  await lockMatching(db, spaceId);
  const item = await lockInboxItem(db, spaceId, input.id);
  if (!item) return missing;
  const choices = await db
    .select()
    .from(s)
    .where(
      and(
        eq(s.spaceId, spaceId),
        eq(s.inboxItemId, item.id),
        input.suggestionId ? eq(s.id, input.suggestionId) : eq(s.status, status),
      ),
    )
    .orderBy(s.id)
    .for("update");
  const [suggestion] = choices;
  if (!suggestion && input.suggestionId) return missing;
  if (!suggestion && action === "unmatch" && item.status === "matched")
    return { ...stale, directItemId: item.id };
  if (!suggestion || choices.length !== 1 || suggestion.status !== status) return stale;
  const { transactionId } = suggestion;
  await lockInboxTransactions(db, spaceId, [transactionId]);
  const link = await inboxLink(db, spaceId, item.id, status === "confirmed" ? "lock" : "any");
  if (status === "confirmed") {
    if (item.status !== "matched" || link?.transactionId !== transactionId) return stale;
  } else {
    if (
      (item.type !== "receipt" && item.type !== "invoice") ||
      link ||
      (item.status !== "pending" && item.status !== "suggested") ||
      (action !== "decline" && !(await currentMatchFacts(db, spaceId, item, suggestion)))
    )
      return stale;
    const [other] = await db
      .select({ id: s.id })
      .from(s)
      .where(and(eq(s.spaceId, spaceId), eq(s.transactionId, transactionId), eq(s.status, "open")))
      .for("update");
    if (other && other.id !== suggestion.id) return stale;
  }
  return { ok: true, prepared: { item, suggestion, link } } as const;
}

export async function expireCompetingSuggestions(
  db: Db,
  spaceId: string,
  inboxItemId: string,
  transactionId: string,
) {
  await db
    .update(s)
    .set({
      status: "expired",
      decidedAt: sql`clock_timestamp()`,
      evidence: sql`${s.evidence} || '{"supersededByConfirm":true}'::jsonb`,
    })
    .where(
      and(
        eq(s.spaceId, spaceId),
        eq(s.status, "open"),
        or(eq(s.inboxItemId, inboxItemId), eq(s.transactionId, transactionId)),
      ),
    );
}

async function mark(db: Db, spaceId: string, change: Decision) {
  const { op, transactionId, inboxItemId, suggestionId, decisionId } = change;
  await db
    .update(s)
    .set({
      status: expectedStatus[op],
      decidedAt: sql`clock_timestamp()`,
      evidence: sql`${s.evidence} || jsonb_build_object('decisionId',${decisionId}::text)`,
    })
    .where(and(eq(s.spaceId, spaceId), eq(s.id, suggestionId)));
  if (op === "confirm") await expireCompetingSuggestions(db, spaceId, inboxItemId, transactionId);
  await setMatchStatus(db, spaceId, inboxItemId, op === "confirm");
}

type Prepared = Extract<Awaited<ReturnType<typeof lockPair>>, { ok: true }>["prepared"];

async function apply(
  db: Db,
  spaceId: string,
  op: Action,
  { item, suggestion, link }: Prepared,
  writers: InboxWriters,
  reason?: string,
) {
  const { transactionId, inboxItemId, id: suggestionId } = suggestion;
  const pair = { inboxItemId, transactionId };
  const attachment =
    op === "confirm"
      ? await writers.linkInboxAttachment(db, spaceId, pair)
      : op === "unmatch" && link
        ? await writers.unlinkInboxAttachment(db, spaceId, {
            ...pair,
            attachmentId: link.attachmentId,
          })
        : null;
  if (op !== "decline" && !attachment) return stale;
  const attachmentId = attachment?.attachmentId ?? null;
  const undo = { op, ...pair, suggestionId, attachmentId, decisionId: crypto.randomUUID() };
  await mark(db, spaceId, undo);
  const event = eventName[op];
  const receipt: DomainEvent = {
    event,
    keyParts: op === "confirm" ? [inboxItemId, transactionId] : [inboxItemId, transactionId, event],
    payload: {
      ...pair,
      suggestionId,
      attachmentId,
      ...(reason && { reason }),
      ...(op === "confirm" && { lineItems: z.array(z.json()).nullable().parse(item.lineItems) }),
    },
    undo,
  };
  return {
    ok: true as const,
    events: [...(attachment?.events ?? []), receipt],
    result: { ...pair, suggestionId, attachmentId },
  };
}

export async function unmatchItem(db: Db, spaceId: string, input: Input, writers: InboxWriters) {
  return withInboxWrite(db, spaceId, async (write) => {
    const locked = await lockPair(write, spaceId, input, "confirmed", "unmatch");
    if (locked.ok) return apply(write, spaceId, "unmatch", locked.prepared, writers);
    if (!("directItemId" in locked)) return locked;
    const inboxItemId = locked.directItemId;
    const link = await inboxLink(write, spaceId, inboxItemId);
    if (!link) return stale;
    await lockInboxTransactions(write, spaceId, [link.transactionId]);
    const pair = { inboxItemId, ...link };
    const removed = await writers.unlinkInboxAttachment(write, spaceId, pair);
    if (!removed) return stale;
    await setMatchStatus(write, spaceId, inboxItemId);
    const result = { ...pair, suggestionId: null };
    const event: DomainEvent = {
      event: "receipt.unmatched",
      keyParts: [inboxItemId, link.transactionId, "receipt.unmatched"],
      payload: result,
    };
    return { ok: true as const, result, events: [...removed.events, event] };
  });
}

export async function decideMatch(
  db: Db,
  spaceId: string,
  op: "confirm" | "decline",
  input: Input,
  writers: InboxWriters,
) {
  return withInboxWrite(db, spaceId, async (write) => {
    const locked = await lockPair(write, spaceId, input, "open", op);
    if (!locked.ok) return locked;
    return apply(write, spaceId, op, locked.prepared, writers, input.reason);
  });
}

async function checkInverse(db: Db, spaceId: string, change: Decision) {
  const locked = await lockPair(
    db,
    spaceId,
    { id: change.inboxItemId, suggestionId: change.suggestionId },
    expectedStatus[change.op],
    "undo",
  );
  if (!locked.ok) return undoStale;
  const { suggestion, link } = locked.prepared;
  if (
    suggestion.transactionId !== change.transactionId ||
    z.object({ decisionId: z.guid() }).safeParse(suggestion.evidence).data?.decisionId !==
      change.decisionId ||
    (change.op === "confirm" && link?.attachmentId !== change.attachmentId)
  )
    return undoStale;
  return locked;
}

export function matchUndo(op: Action) {
  return defineUndo({
    requiredScope: "inbox.write",
    schema: z
      .object({
        undo: decision,
        payload: z.object({
          inboxItemId: z.guid(),
          transactionId: z.guid(),
          suggestionId: z.guid(),
          attachmentId: z.guid().nullable(),
        }),
      })
      .refine(
        ({ undo, payload }) =>
          undo.op === op &&
          undo.transactionId === payload.transactionId &&
          undo.inboxItemId === payload.inboxItemId &&
          undo.suggestionId === payload.suggestionId &&
          undo.attachmentId === payload.attachmentId,
      ),
    effect: () =>
      op === "confirm"
        ? t("undo.confirm")
        : op === "decline"
          ? t("undo.decline")
          : t("undo.unmatch"),
    check: (db, spaceId, { undo }) =>
      withInboxWrite(db, spaceId, (write) => checkInverse(write, spaceId, undo)),
    inverse: async (db, spaceId, _change, { inboxWriters }, prepared) =>
      withInboxWrite(db, spaceId, async (write) => {
        if (op === "decline") {
          await write
            .update(s)
            .set({ status: "open", decidedAt: null, evidence: sql`${s.evidence} - 'decisionId'` })
            .where(and(eq(s.spaceId, spaceId), eq(s.id, prepared.suggestion.id)));
          await setMatchStatus(write, spaceId, prepared.item.id);
          return { ok: true as const, events: [] };
        }
        if (!inboxWriters) return undoStale;
        const inverse = await apply(
          write,
          spaceId,
          op === "confirm" ? "unmatch" : "confirm",
          prepared,
          inboxWriters,
        );
        if (!inverse.ok) return undoStale;
        return {
          ok: true as const,
          events: inverse.events.map((event) => ({ ...event, undo: null })),
        };
      }),
  });
}
