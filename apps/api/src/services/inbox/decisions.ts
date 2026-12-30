import type { Db } from "@sumdoor/db/queries/db";
import { lockInboxItem, lockMatching, setMatchStatus } from "@sumdoor/db/queries/inbox";
import { matchSuggestions as s } from "@sumdoor/db/schema";
import { createServerTranslator, SOURCE_LOCALE } from "@sumdoor/i18n";
import { and, eq, or, sql } from "drizzle-orm";
import { z } from "zod";

import type { DomainEvent } from "../emission";
import {
  inboxLink,
  inboxSourceWindow,
  type InboxWriters,
  lockInboxTransactions,
} from "../ledger/read-contracts";
import { defineUndo } from "../notifications/events";
import { latestUnmatchedAttachment } from "../notifications/read-contracts";
import { currentMatchFacts, withInboxWrite } from "./match";

type Action = "confirm" | "decline" | "unmatch";
type Input = { id: string; suggestionId?: string | undefined; reason?: string | undefined };
const stale = { ok: false, refusal: { code: "CONFLICT", reason: "stale_match" } } as const;
const missing = { ok: false, refusal: { code: "FORBIDDEN" } } as const;
const undoStale = { ok: false, refusal: { code: "CONFLICT", reason: "undo_stale" } } as const;
const t = createServerTranslator({ locale: SOURCE_LOCALE, namespace: "inbox" });
const receiptPayload = z.object({
  inboxItemId: z.guid(),
  transactionId: z.guid(),
  suggestionId: z.guid().nullable(),
  attachmentId: z.guid().nullable(),
});
const decision = z.strictObject({
  ...receiptPayload.shape,
  op: z.enum(["confirm", "decline", "unmatch"]),
  suggestionId: z.guid(),
  decisionId: z.guid(),
});
const directUnmatch = z.strictObject({
  ...receiptPayload.shape,
  op: z.literal("unmatch"),
  suggestionId: z.null(),
  attachmentId: z.guid(),
});
const inverseDecision = z.union([decision, directUnmatch]);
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
  const transactionId =
    action === "unmatch"
      ? (await inboxLink(db, spaceId, item.id))?.transactionId
      : suggestion.transactionId;
  if (!transactionId) return stale;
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
  const expired = await db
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
    )
    .returning({ id: s.inboxItemId });
  for (const { id } of expired) {
    if (id !== inboxItemId) await setMatchStatus(db, spaceId, id);
  }
}

async function mark(db: Db, spaceId: string, op: Action, suggestion: Prepared["suggestion"]) {
  const { transactionId, inboxItemId, id: suggestionId } = suggestion;
  const decisionId = crypto.randomUUID();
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
  return decisionId;
}

type Prepared = Extract<Awaited<ReturnType<typeof lockPair>>, { ok: true }>["prepared"];

function receiptEvent(
  op: Action,
  result: z.output<typeof receiptPayload>,
  undo: z.output<typeof inverseDecision> | null,
  lineItems?: unknown,
  reason?: string,
): DomainEvent {
  const { inboxItemId, transactionId } = result;
  const event = eventName[op];
  return {
    event,
    keyParts: op === "confirm" ? [inboxItemId, transactionId] : [inboxItemId, transactionId, event],
    payload: {
      ...result,
      ...(reason && { reason }),
      ...(op === "confirm" && { lineItems: z.array(z.json()).nullable().parse(lineItems) }),
    },
    undo,
  };
}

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
  const result = { ...pair, suggestionId, attachmentId };
  const decisionId = await mark(db, spaceId, op, suggestion);
  const undo = { op, ...result, decisionId };
  const receipt = receiptEvent(op, result, undo, item.lineItems, reason);
  return {
    ok: true as const,
    events: [...(attachment?.events ?? []), receipt],
    result,
  };
}

export async function unmatchItem(db: Db, spaceId: string, input: Input, writers: InboxWriters) {
  return withInboxWrite(db, spaceId, async (write) => {
    const locked = await lockPair(write, spaceId, input, "confirmed", "unmatch");
    if (!locked.ok && !("directItemId" in locked)) return locked;
    const inboxItemId = locked.ok ? locked.prepared.item.id : locked.directItemId;
    const link = locked.ok ? locked.prepared.link : await inboxLink(write, spaceId, inboxItemId);
    if (!link) return stale;
    if (locked.ok && link.transactionId === locked.prepared.suggestion.transactionId)
      return apply(write, spaceId, "unmatch", locked.prepared, writers);
    if (!locked.ok) await lockInboxTransactions(write, spaceId, [link.transactionId]);
    const pair = { inboxItemId, ...link };
    const removed = await writers.unlinkInboxAttachment(write, spaceId, pair);
    if (!removed) return stale;
    if (locked.ok) await mark(write, spaceId, "unmatch", locked.prepared.suggestion);
    else await setMatchStatus(write, spaceId, inboxItemId);
    const result = { ...pair, suggestionId: null };
    const event = receiptEvent("unmatch", result, { op: "unmatch", ...result });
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

type DirectRestore = { item: Prepared["item"]; transactionId: string };

async function restoreDirect(
  db: Db,
  spaceId: string,
  { item, transactionId }: DirectRestore,
  writers: InboxWriters,
) {
  const pair = { inboxItemId: item.id, transactionId };
  const link = await writers.linkInboxAttachment(db, spaceId, pair);
  if (!link) return undoStale;
  await expireCompetingSuggestions(db, spaceId, item.id, transactionId);
  await setMatchStatus(db, spaceId, item.id, true);
  const result = { ...pair, suggestionId: null, attachmentId: link.attachmentId };
  const receipt = receiptEvent("confirm", result, null, item.lineItems);
  return { ok: true as const, events: [...link.events, receipt] };
}

async function checkInverse(
  db: Db,
  spaceId: string,
  change: z.output<typeof inverseDecision>,
): Promise<typeof undoStale | { ok: true; prepared: Prepared | DirectRestore }> {
  if (change.suggestionId === null) {
    const { inboxItemId, transactionId, attachmentId } = change;
    await lockMatching(db, spaceId);
    const item = await lockInboxItem(db, spaceId, inboxItemId);
    if (
      !item ||
      (item.type !== "receipt" && item.type !== "invoice") ||
      (item.status !== "pending" && item.status !== "suggested")
    )
      return undoStale;
    await lockInboxTransactions(db, spaceId, [transactionId]);
    if (
      (await inboxLink(db, spaceId, inboxItemId, "any")) ||
      !(await inboxSourceWindow(db, spaceId, { transactionId })) ||
      (await latestUnmatchedAttachment(db, spaceId, inboxItemId, transactionId)) !== attachmentId
    )
      return undoStale;
    return { ok: true, prepared: { item, transactionId } };
  }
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
    (change.op === "confirm" &&
      (link?.transactionId !== change.transactionId || link.attachmentId !== change.attachmentId))
  )
    return undoStale;
  return locked;
}

export function matchUndo(op: Action) {
  return defineUndo({
    requiredScope: "inbox.write",
    schema: z
      .object({
        undo: inverseDecision,
        payload: receiptPayload,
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
        if (op === "decline" && "suggestion" in prepared) {
          await write
            .update(s)
            .set({ status: "open", decidedAt: null, evidence: sql`${s.evidence} - 'decisionId'` })
            .where(and(eq(s.spaceId, spaceId), eq(s.id, prepared.suggestion.id)));
          await setMatchStatus(write, spaceId, prepared.item.id);
          return { ok: true as const, events: [] };
        }
        if (!inboxWriters) return undoStale;
        const inverse =
          "transactionId" in prepared
            ? await restoreDirect(write, spaceId, prepared, inboxWriters)
            : await apply(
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
