import { afterMutation } from "../../api/after-mutation";
import { dismissChecklist, ONBOARDING, readOnboarding } from "../../services/access/onboarding";
import { router, spaceProcedure } from "../init";

export const onboardingRouter = router({
  get: spaceProcedure
    .meta({
      rest: { method: "GET", path: "/onboarding", summary: "Read onboarding progress" },
      mcp: {
        tool: "onboarding_get",
        title: "Read onboarding progress",
        description:
          "Lists required and optional setup steps, bank connection availability and checklist dismissal. Use before setup to see which steps remain.",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
      },
      scope: "profile.read",
    })
    .output(ONBOARDING)
    .query(({ ctx }) => readOnboarding(ctx.db, ctx.principal)),
  dismissChecklist: spaceProcedure.mutation(async ({ ctx }) => {
    await dismissChecklist(ctx.db, ctx.principal.userId);
    afterMutation(ctx, []);
  }),
});
