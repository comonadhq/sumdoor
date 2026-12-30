import { TASK_PAYLOADS } from "@sumdoor/jobs";
import { z } from "zod";

import { afterMutation } from "../../api/after-mutation";
import { doorError } from "../../api/errors";
import { holdsScope } from "../../api/scope";
import {
  CENTRE,
  listNotices,
  MARK_READ,
  MARKED,
  markRead,
} from "../../services/notifications/centre";
import { send } from "../../services/notifications/send";
import {
  getSettings,
  SETTINGS,
  SETTINGS_PATCH,
  updateSettings,
} from "../../services/notifications/settings";
import { emailConfig } from "../../services/notifications/transport";
import { explicitInternalProcedure, router, spaceProcedure } from "../init";

export const notificationsRouter = router({
  list: spaceProcedure
    .meta({
      rest: { method: "GET", path: "/notifications", summary: "List notifications" },
      mcp: {
        tool: "notifications_list",
        title: "List notifications",
        description:
          "List grouped notices and the unread count. Each notice needs its entity scope to show details.",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
      },
      scope: "notifications.read",
    })
    .input(z.strictObject({}))
    .output(CENTRE)
    .query(({ ctx }) =>
      listNotices(ctx.db, ctx.principal.spaceId, (scope) => holdsScope(ctx.principal, scope)),
    ),
  markRead: spaceProcedure
    .meta({
      rest: {
        method: "POST",
        path: "/notifications/mark-read",
        summary: "Mark notifications as read",
      },
      mcp: {
        tool: "notifications_mark_read",
        title: "Mark notifications as read",
        description:
          "Submit Activity IDs from the list. Returns only newly read IDs. An unknown ID leaves all notices unchanged.",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
      },
      scope: "notifications.write",
    })
    .input(MARK_READ)
    .output(MARKED)
    .mutation(async ({ ctx, input }) => {
      const spaceId = ctx.principal.spaceId;
      const activityIds = await markRead(ctx.db, spaceId, input.activityIds);
      if (!activityIds) throw doorError({ code: "FORBIDDEN" });
      afterMutation(
        ctx,
        activityIds.length
          ? [
              {
                event: "notification.marked_read",
                keyParts: [spaceId],
                payload: { activityIds },
                undo: null,
              },
            ]
          : [],
      );
      return { activityIds };
    }),
  settingsGet: spaceProcedure
    .meta({
      rest: {
        method: "GET",
        path: "/notifications/settings",
        summary: "Read notification settings",
      },
      mcp: {
        tool: "notifications_settings_get",
        title: "Read notification settings",
        description:
          "Show effective email and push choices, locks and local notification preferences.",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
      },
      scope: "notifications.read",
    })
    .input(z.strictObject({}))
    .output(SETTINGS)
    .query(async ({ ctx }) => {
      const settings = await getSettings(ctx.db, ctx.principal.spaceId);
      if (!settings) throw doorError({ code: "FORBIDDEN" });
      return settings;
    }),
  settingsUpdate: spaceProcedure
    .meta({
      rest: {
        method: "PATCH",
        path: "/notifications/settings",
        summary: "Update notification settings",
      },
      mcp: {
        tool: "notifications_settings_update",
        title: "Update notification settings",
        description:
          "Change cells or local preferences together. Use null to reset a choice. Locked channels refuse the entire request.",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
      },
      scope: "notifications.write",
    })
    .input(SETTINGS_PATCH)
    .output(z.object({ changed: z.boolean() }))
    .mutation(async ({ ctx, input }) => {
      const change = await updateSettings(ctx.db, ctx.principal.spaceId, input);
      if (!change.ok) throw doorError({ code: "BAD_REQUEST", reason: change.reason });
      afterMutation(ctx, change.events);
      return { changed: change.events.length > 0 };
    }),
  send: explicitInternalProcedure
    .input(TASK_PAYLOADS["notifications.deliver"])
    .mutation(async ({ ctx, input }) => {
      await send(
        input.deliveryId,
        ctx.withServiceTransaction,
        ctx.emailConfig ?? emailConfig(process.env),
      );
      return input;
    }),
});
