import { TRANSACTIONS_LIST_MAX_LIMIT } from "@sumdoor/db/queries/transactions";
import { z } from "zod";

import { afterMutation } from "../../api/after-mutation";
import { doorError } from "../../api/errors";
import { holdsScope } from "../../api/scope";
import type { DomainEvent } from "../../services/emission";
import {
  confirmMerge,
  dismissDuplicate,
  dismissSelection,
  mergeSelection,
  previewMerge,
} from "../../services/ledger/duplicates";
import { FIND, findReview, readReviewSummary, REVIEW, SUMMARY } from "../../services/ledger/review";
import { router, spaceProcedure } from "../init";

const id = z.guid().toLowerCase();
const selected = z.strictObject({ candidateId: id, version: z.hash("sha256") });
const mergeInput = z
  .strictObject({
    candidateId: id.optional(),
    choice: id.optional(),
    selection: z
      .array(selected.extend({ choice: id }))
      .min(1)
      .max(TRANSACTIONS_LIST_MAX_LIMIT)
      .optional(),
  })
  .transform(({ candidateId, choice, selection }, ctx) => {
    if (selection && !candidateId && !choice) return { selection };
    if (!selection && candidateId && choice) return { candidateId, choice };
    ctx.addIssue({ code: "custom", message: "Supply either candidateId and choice or selection" });
    return z.NEVER;
  });
const dismissInput = z
  .strictObject({
    candidateId: id.optional(),
    selection: z.array(selected).min(1).max(TRANSACTIONS_LIST_MAX_LIMIT).optional(),
  })
  .transform(({ candidateId, selection }, ctx) => {
    if (selection && !candidateId) return { selection };
    if (!selection && candidateId) return { candidateId };
    ctx.addIssue({ code: "custom", message: "Supply either candidateId or selection" });
    return z.NEVER;
  });
const decision = z.object({ candidateId: z.guid(), activityId: z.guid() });
const merged = decision.extend({ canonicalId: z.guid(), loserId: z.guid() });
const dismissed = decision.extend({ aId: z.guid(), bId: z.guid() });

function audit<T>({ result, events }: { result: T; events: readonly DomainEvent[] }) {
  const activityId = crypto.randomUUID();
  return {
    decision: { ...result, activityId },
    events: events.map((event) =>
      event.event === "duplicate.merged" || event.event === "duplicate.dismissed"
        ? { ...event, auditId: activityId }
        : event,
    ),
  };
}

export const duplicatesRouter = router({
  find: spaceProcedure
    .meta({
      rest: { method: "GET", path: "/duplicates", summary: "Review open suggestions" },
      mcp: {
        tool: "duplicates_find",
        title: "Review open suggestions",
        description:
          "Read open cards and counts before pagination. Use nextOffset as offset. Transfer and receipt details require transfers.read and inbox.read.",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
      },
      scope: "transactions.read",
    })
    .input(FIND)
    .output(REVIEW)
    .query(({ ctx, input }) =>
      findReview(
        ctx.db,
        ctx.principal.spaceId,
        {
          transfers: holdsScope(ctx.principal, "transfers.read"),
          inbox: holdsScope(ctx.principal, "inbox.read"),
          connections: holdsScope(ctx.principal, "connections.read"),
        },
        input,
      ),
    ),
  summary: spaceProcedure
    .meta({
      rest: { method: "GET", path: "/duplicates/summary", summary: "Count open review cards" },
      mcp: {
        tool: "duplicates_summary",
        title: "Count open review cards",
        description:
          "Read counts by kind and the oldest open card time before pagination. Receipt and Recurring suggestions do not affect figures.",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
      },
      scope: "transactions.read",
    })
    .input(z.strictObject({}).default({}))
    .output(SUMMARY)
    .query(({ ctx }) => readReviewSummary(ctx.db, ctx.principal.spaceId)),
  merge: spaceProcedure
    .meta({
      rest: { method: "POST", path: "/duplicates/merge", summary: "Merge a Duplicate candidate" },
      mcp: {
        tool: "duplicates_merge",
        title: "Merge a Duplicate candidate",
        description:
          "Supply candidateId and choice, or selection with candidateId, version from duplicates_find and preferred Transaction id as choice per pair. Check each survivor and conflict. Repeat the same input with confirmToken. Use each activityId for activities_undo.",
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        confirm: true,
      },
      scope: "transactions.write",
    })
    .input(mergeInput)
    .output(z.union([merged, z.object({ decisions: z.array(merged) })]))
    .mutation(async ({ ctx, input }) => {
      const { spaceId } = ctx.principal;
      const decide = async () => {
        if (input.selection)
          return mergeSelection(ctx.db, spaceId, input.selection, ctx.confirmation.confirm, ctx);
        const preview = await previewMerge(ctx.db, spaceId, input);
        if (!preview.ok) return preview;
        const { effect, ...plan } = preview.result;
        ctx.confirmation.confirm(JSON.stringify(plan), effect);
        const change = await confirmMerge(ctx.db, spaceId, { ...input, effect }, ctx);
        return change.ok ? ({ ok: true, changes: [change] } as const) : change;
      };
      const written = await decide();
      if (!written.ok) throw doorError(written.refusal);
      const changes = written.changes.map((change) => audit(change));
      afterMutation(
        ctx,
        changes.flatMap(({ events }) => events),
      );
      const decisions = changes.map(({ decision }) => decision);
      const [first] = decisions;
      if (!first) throw new Error("Missing merge decision");
      return input.selection ? { decisions } : first;
    }),
  dismiss: spaceProcedure
    .meta({
      rest: {
        method: "POST",
        path: "/duplicates/dismiss",
        summary: "Dismiss a Duplicate candidate",
      },
      mcp: {
        tool: "duplicates_dismiss",
        title: "Dismiss a Duplicate candidate",
        description:
          "Supply candidateId or selection with candidateId and version from duplicates_find per pair. Keep both Transactions. Returns each audit Activity id.",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
      },
      scope: "transactions.write",
    })
    .input(dismissInput)
    .output(z.union([dismissed, z.object({ decisions: z.array(dismissed) })]))
    .mutation(async ({ ctx, input }) => {
      const { spaceId } = ctx.principal;
      const written = input.selection
        ? await dismissSelection(ctx.db, spaceId, input.selection)
        : await dismissDuplicate(ctx.db, spaceId, input.candidateId);
      if (!written.ok) throw doorError(written.refusal);
      const changes = ("changes" in written ? written.changes : [written]).map(audit);
      afterMutation(
        ctx,
        changes.flatMap(({ events }) => events),
      );
      const decisions = changes.map(({ decision }) => decision);
      const [first] = decisions;
      if (!first) throw new Error("Missing dismissal");
      return input.selection ? { decisions } : first;
    }),
});
