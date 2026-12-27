import type { TRPCError } from "@trpc/server";

import { afterMutation } from "../../api/after-mutation";
import { doorError } from "../../api/errors";
import {
  prepareProfileSave,
  PROFILE,
  PROFILE_OPTIONS,
  PROFILE_REQUEST,
  type ProfileRefusal,
  readProfile,
  readProfileOptions,
  SAVED_PROFILE,
  switchEffect,
  updateProfile,
} from "../../services/access/profile";
import { router, spaceProcedure } from "../init";

function refusalOf(refusal: ProfileRefusal): TRPCError {
  switch (refusal) {
    case "unknown_country":
      return doorError({ code: "BAD_REQUEST", reason: "homeCountry: unknown country" });
    case "unknown_currency":
      return doorError({ code: "BAD_REQUEST", reason: "baseCurrency: unknown currency" });
    case "recompute_open":
      return doorError({ code: "CONFLICT", reason: "recompute_open" });
    default: {
      const unknownRefusal: never = refusal;
      return unknownRefusal;
    }
  }
}

export const profileRouter = router({
  get: spaceProcedure
    .meta({
      rest: { method: "GET", path: "/profile", summary: "Read the profile" },
      mcp: {
        tool: "profile_get",
        title: "Read the profile",
        description:
          "Reads the User's name, locale, time zone and formats, and the Space's home country, Base currency and any running or failed currency change.",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
      },
      scope: "profile.read",
    })
    .output(PROFILE)
    .query(({ ctx }) => readProfile(ctx.db, ctx.principal.userId)),
  update: spaceProcedure
    .meta({
      rest: { method: "PATCH", path: "/profile", summary: "Update the profile" },
      mcp: {
        tool: "profile_update",
        title: "Update the profile",
        description:
          "Updates the User's name, locale, time zone and formats, and the Space's home country and Base currency. With Accounts, a switch or a retry after failure asks for confirmation. Replay the same arguments with confirmToken to start the run.",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        confirm: "conditional",
      },
      scope: "profile.write",
      preOnboarding: true,
    })
    .input(PROFILE_REQUEST)
    .use(async ({ ctx, input: { dryRun, ...fields }, next }) => {
      const prepared = await prepareProfileSave(ctx.db, ctx.principal, fields);
      if (!prepared.ok) throw refusalOf(prepared.refusal);
      const { save } = prepared;
      const { recompute } = save;
      await ctx.confirmation.confirmWhen(
        recompute === null ? null : () => switchEffect(ctx.db, ctx.principal.spaceId, recompute),
      );
      return next({ ctx: { save, dryRun } });
    })
    .output(SAVED_PROFILE)
    .mutation(async ({ ctx }) => {
      if (ctx.dryRun) return { ...ctx.save.before, baseCurrencyRunId: null };
      const updated = await updateProfile(ctx.db, ctx.principal, ctx.save, ctx.triggerAfterCommit);
      afterMutation(ctx, updated.events, updated.switchDispatch);
      return updated.profile;
    }),
  options: spaceProcedure
    .meta({
      rest: { method: "GET", path: "/profile/options", summary: "List the profile options" },
      mcp: {
        tool: "profile_options",
        title: "List the profile options",
        description:
          "Lists the countries a home country can be and the currencies a Base currency can be.",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
      },
      scope: "profile.read",
    })
    .output(PROFILE_OPTIONS)
    .query(({ ctx }) => readProfileOptions(ctx.db)),
});
