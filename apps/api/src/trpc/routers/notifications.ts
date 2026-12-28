import { TASK_PAYLOADS } from "@sumdoor/jobs";

import { send } from "../../services/notifications/send";
import { emailConfig } from "../../services/notifications/transport";
import { explicitInternalProcedure, router } from "../init";

export const notificationsRouter = router({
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
