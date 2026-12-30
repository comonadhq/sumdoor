import { z } from "zod";

import { afterMutation } from "../../api/after-mutation";
import { doorError } from "../../api/errors";
import { holdsScope } from "../../api/scope";
import { confirmMerge, dismissDuplicate, previewMerge } from "../../services/ledger/duplicates";
import { FIND, findReview, REVIEW } from "../../services/ledger/review";
import { router, spaceProcedure } from "../init";

const candidate = z.strictObject({ candidateId: z.guid().toLowerCase() });
const decision = z.object({ candidateId: z.guid(), activityId: z.guid() });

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
  merge: spaceProcedure
    .meta({
      rest: { method: "POST", path: "/duplicates/merge", summary: "Merge a Duplicate candidate" },
      mcp: {
        tool: "duplicates_merge",
        title: "Merge a Duplicate candidate",
        description:
          "Supply candidateId and the preferred Transaction id as choice. Inspect the JSON effect for survivor values and conflicts. Repeat with the confirmToken to merge. Use activityId for activities_undo.",
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        confirm: true,
      },
      scope: "transactions.write",
    })
    .input(candidate.extend({ choice: z.guid().toLowerCase() }))
    .output(decision.extend({ canonicalId: z.guid(), loserId: z.guid() }))
    .mutation(async ({ ctx, input }) => {
      const { spaceId } = ctx.principal;
      const preview = await previewMerge(ctx.db, spaceId, input);
      if (!preview.ok) throw doorError(preview.refusal);
      const { effect, ...plan } = preview.result;
      ctx.confirmation.confirm(JSON.stringify(plan), effect);
      const written = await confirmMerge(ctx.db, spaceId, { ...input, effect }, ctx);
      if (!written.ok) throw doorError(written.refusal);
      const activityId = crypto.randomUUID();
      afterMutation(
        ctx,
        written.events.map((event) =>
          event.event === "duplicate.merged" ? { ...event, auditId: activityId } : event,
        ),
      );
      return { ...written.result, activityId };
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
          "Keep both Transactions and remember the decision for this pair. Returns the audit Activity id.",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
      },
      scope: "transactions.write",
    })
    .input(candidate)
    .output(decision.extend({ aId: z.guid(), bId: z.guid() }))
    .mutation(async ({ ctx, input }) => {
      const written = await dismissDuplicate(ctx.db, ctx.principal.spaceId, input.candidateId);
      if (!written.ok) throw doorError(written.refusal);
      const activityId = crypto.randomUUID();
      afterMutation(
        ctx,
        written.events.map((event) => ({ ...event, auditId: activityId })),
      );
      return { ...written.result, activityId };
    }),
});
