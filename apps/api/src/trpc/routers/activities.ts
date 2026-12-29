import { afterMutation } from "../../api/after-mutation";
import { linkInboxAttachment, unlinkInboxAttachment } from "../../services/ledger/write-contracts";
import {
  spaceOfActivity,
  UNDO_INPUT,
  undoActivity,
  UNDONE,
} from "../../services/notifications/undo";
import { router, rowScoped } from "../init";

export const activitiesRouter = router({
  undo: rowScoped(UNDO_INPUT, spaceOfActivity)
    .meta({
      rest: { method: "POST", path: "/activities/{id}/undo", summary: "Undo an Activity" },
      mcp: {
        tool: "activities_undo",
        title: "Undo an Activity",
        description:
          "Reverse a supported Activity once. Requires the original write scope. Review the effect sentence and repeat with the confirmToken to apply the inverse. A stale or previously undone change returns a conflict. Returns the original Activity id and type.",
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        confirm: true,
      },
      scope: "notifications.write",
    })
    .output(UNDONE)
    .mutation(async ({ ctx, input }) => {
      const written = await undoActivity(
        ctx.db,
        ctx.principal,
        input.id,
        ctx.confirmation.confirm,
        { ...ctx, inboxWriters: { linkInboxAttachment, unlinkInboxAttachment } },
      );
      afterMutation(ctx, written.events);
      return written.result;
    }),
});
