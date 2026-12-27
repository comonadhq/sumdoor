"use client";

import { Lockup } from "@sumdoor/ui/brand";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";

import { useOnboardingStep } from "../../hooks/use-onboarding-step";
import type {
  FormattedCountryOption,
  FormattedCurrencyOption,
} from "../../lib/onboarding/country-suggestions";
import type { OnboardingStep } from "../../lib/search-params/onboarding";
import { useRouterRefresh } from "../../trpc/client";
import { BaseCurrencyStep } from "./steps/base-currency";
import { HomeCountryStep } from "./steps/home-country";

export function OnboardingFlow({
  initialStep,
  initialCountry,
  initialCurrency,
  initialLocale,
  initialTimezone,
  ipCountryHeader,
  countries,
  currencies,
}: {
  readonly initialStep: OnboardingStep;
  readonly initialCountry: string | null;
  readonly initialCurrency: string | null;
  readonly initialLocale: string | null;
  readonly initialTimezone: string | null;
  readonly ipCountryHeader: string | null;
  readonly countries: readonly FormattedCountryOption[];
  readonly currencies: readonly FormattedCurrencyOption[];
}) {
  const t = useTranslations("onboarding");
  const router = useRouter();
  const refresh = useRouterRefresh();
  const { step, setStep, safeNext } = useOnboardingStep(initialStep);
  const [chosenCountry, setChosenCountry] = useState<string | null>(initialCountry);
  const [chosenLocale, setChosenLocale] = useState<string | null>(initialLocale);
  const [chosenTimezone, setChosenTimezone] = useState<string | null>(initialTimezone);

  const defaultCurrency = useMemo(() => {
    if (initialCurrency !== null) return initialCurrency;
    if (chosenCountry === null) return null;
    return countries.find((country) => country.code === chosenCountry)?.currencyDefault ?? null;
  }, [chosenCountry, countries, initialCurrency]);

  const activeStep: OnboardingStep = chosenCountry === null ? "home_country" : step;
  const currentNumber = activeStep === "home_country" ? 1 : 2;

  return (
    <main className="mx-auto flex min-h-screen w-full max-w-lg flex-col justify-center px-4 py-10">
      <div className="space-y-8 rounded-md border border-border bg-card p-6 sm:p-8">
        <div className="flex items-center justify-between gap-4">
          <Lockup />
          <span className="text-xs font-medium text-muted-foreground" data-slot="onboarding-step">
            {t("stepCounter", { current: currentNumber, total: 2 })}
          </span>
        </div>

        {activeStep === "home_country" ? (
          <HomeCountryStep
            countries={countries}
            currencies={currencies}
            ipCountryHeader={ipCountryHeader}
            initialCountry={chosenCountry}
            initialLocale={chosenLocale}
            initialTimezone={chosenTimezone}
            onComplete={({ countryCode, locale, timezone }) => {
              setChosenCountry(countryCode);
              setChosenLocale(locale);
              setChosenTimezone(timezone);
              void setStep("base_currency");
            }}
          />
        ) : (
          <BaseCurrencyStep
            key={defaultCurrency ?? "none"}
            currencies={currencies}
            defaultCurrency={defaultCurrency}
            onBack={() => void setStep("home_country")}
            onComplete={() => {
              router.replace(safeNext ?? "/");
              refresh.request();
            }}
          />
        )}
      </div>
    </main>
  );
}
