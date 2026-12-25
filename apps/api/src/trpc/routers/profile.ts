import type { TRPCError } from "@trpc/server";

import { afterMutation } from "../../api/after-mutation";
import { doorError } from "../../api/errors";
import {
  type LedgerReads,
  PROFILE,
  PROFILE_OPTIONS,
  PROFILE_UPDATE,
  type ProfileRefusal,
  readProfile,
  readProfileOptions,
  updateProfile,
} from "../../services/access/profile";
import { router, spaceProcedure } from "../init";

function refusalOf(refusal: ProfileRefusal): TRPCError {
  switch (refusal) {
    case "unknown_country":
      return doorError({ code: "BAD_REQUEST", reason: "homeCountry: unknown country" });
    case "unknown_currency":
      return doorError({ code: "BAD_REQUEST", reason: "baseCurrency: unknown currency" });
    case "base_currency_locked":
      return doorError({ code: "CONFLICT", reason: "base_currency_locked" });
    default: {
      const unknownRefusal: never = refusal;
      return unknownRefusal;
    }
  }
}

export function profileRouter(ledger: LedgerReads) {
  return router({
    get: spaceProcedure
      .meta({
        rest: { method: "GET", path: "/profile", summary: "Read the profile" },
        mcp: {
          tool: "profile_get",
          title: "Read the profile",
          description:
            "Reads the User's name, locale, time zone and formats, and the Space's Base currency and home country.",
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
            "Updates the User's name, locale, time zone and formats, and the Space's home country and Base currency. The Base currency changes only while the Space has no Account.",
          readOnlyHint: false,
          destructiveHint: false,
          idempotentHint: true,
        },
        scope: "profile.write",
        preOnboarding: true,
      })
      .input(PROFILE_UPDATE)
      .output(PROFILE)
      .mutation(async ({ ctx, input }) => {
        const updated = await updateProfile(ctx.db, ctx.principal, input, ledger);
        if (!updated.ok) throw refusalOf(updated.refusal);
        afterMutation(ctx, updated.events);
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
}
