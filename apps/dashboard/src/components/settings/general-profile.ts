import type { AppRouter } from "@sumdoor/api/trpc";
import type { TRPCClientErrorLike } from "@trpc/client";
import type { inferRouterInputs } from "@trpc/server";

type ProfileUpdate = inferRouterInputs<AppRouter>["profile"]["update"];
type ErrorData = NonNullable<TRPCClientErrorLike<AppRouter>["data"]>;

export function generalProfileInput(
  fields: ProfileUpdate,
  currentCurrency: string | null,
): ProfileUpdate {
  const { baseCurrency, fullName, homeCountry, locale, timezone } = fields;
  return {
    ...(fullName?.trim() ? { fullName: fullName.trim() } : {}),
    ...(homeCountry ? { homeCountry } : {}),
    ...(locale?.trim() ? { locale: locale.trim() } : {}),
    ...(timezone?.trim() ? { timezone: timezone.trim() } : {}),
    ...(baseCurrency && baseCurrency !== currentCurrency ? { baseCurrency } : {}),
  };
}

export function profileRefusal(
  data: Pick<ErrorData, "code" | "reason" | "confirmToken"> | null | undefined,
  input: ProfileUpdate,
) {
  if (data?.code === "CONFIRM_REQUIRED" && data.reason && data.confirmToken && input.baseCurrency) {
    return {
      kind: "confirm",
      effect: data.reason,
      to: input.baseCurrency,
      replay: { ...input, confirmToken: data.confirmToken },
    } as const;
  }
  if (data?.code === "CONFLICT" && data.reason === "recompute_open") {
    return { kind: "recomputeOpen" } as const;
  }
  if (data?.code === "SERVICE_UNAVAILABLE" && input.baseCurrency) {
    return { kind: "switchUnavailable" } as const;
  }
  return { kind: "saveError" } as const;
}
