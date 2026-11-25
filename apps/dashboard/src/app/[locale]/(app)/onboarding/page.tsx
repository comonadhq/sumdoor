import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { getLocale } from "next-intl/server";
import { Suspense } from "react";
import { OnboardingFlow } from "../../../../components/onboarding/onboarding-flow";
import {
  formatCountryOptions,
  formatCurrencyOptions,
} from "../../../../lib/onboarding/country-suggestions";
import {
  type OnboardingStep,
  sanitizeOnboardingNext,
} from "../../../../lib/search-params/onboarding";
import { fetchProfile, fetchProfileOptions, HydrateClient } from "../../../../trpc/server";

function firstParam(value: string | string[] | undefined): string | null {
  if (typeof value === "string") return value;
  if (Array.isArray(value)) return value[0] ?? null;
  return null;
}

export default async function OnboardingPage({ searchParams }: PageProps<"/[locale]/onboarding">) {
  const [resolvedParams, headerStore, copyLocale, profile, options] = await Promise.all([
    searchParams,
    headers(),
    getLocale(),
    fetchProfile(),
    fetchProfileOptions(),
  ]);

  const rawNext = firstParam(resolvedParams.next);
  const safeNext = sanitizeOnboardingNext(rawNext);

  if (profile.onboardedAt !== null) {
    redirect(safeNext ?? "/");
  }

  const rawStep = firstParam(resolvedParams.step);
  const initialStep: OnboardingStep =
    rawStep === "home_country" || rawStep === "base_currency"
      ? rawStep
      : profile.space.homeCountry !== null
        ? "base_currency"
        : "home_country";

  const ipCountryHeader = headerStore.get("x-vercel-ip-country");
  const formattedCountries = formatCountryOptions(options.countries, copyLocale);
  const formattedCurrencies = formatCurrencyOptions(options.currencies, copyLocale);

  return (
    <HydrateClient>
      <Suspense fallback={null}>
        <OnboardingFlow
          initialStep={initialStep}
          initialCountry={profile.space.homeCountry}
          initialCurrency={profile.space.baseCurrency}
          initialLocale={profile.locale}
          initialTimezone={profile.timezone}
          ipCountryHeader={ipCountryHeader}
          countries={formattedCountries}
          currencies={formattedCurrencies}
        />
      </Suspense>
    </HydrateClient>
  );
}
