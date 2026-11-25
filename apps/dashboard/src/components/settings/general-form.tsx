"use client";

import { Button } from "@nech/ui/components/button";
import { Input } from "@nech/ui/components/input";
import { Label } from "@nech/ui/components/label";
import { cn, focusRing } from "@nech/ui/lib/utils";
import { useMutation } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useState } from "react";
import type {
  FormattedCountryOption,
  FormattedCurrencyOption,
} from "../../lib/onboarding/country-suggestions";
import { useTRPC } from "../../trpc/client";

export function SettingsGeneralForm({
  initialFullName,
  initialCountry,
  initialLocale,
  initialTimezone,
  initialBaseCurrency,
  countries,
  currencies,
}: {
  readonly initialFullName: string | null;
  readonly initialCountry: string | null;
  readonly initialLocale: string | null;
  readonly initialTimezone: string | null;
  readonly initialBaseCurrency: string | null;
  readonly countries: readonly FormattedCountryOption[];
  readonly currencies: readonly FormattedCurrencyOption[];
}) {
  const t = useTranslations("settings.general");
  const tOnboarding = useTranslations("onboarding");
  const trpc = useTRPC();

  const [fullName, setFullName] = useState(initialFullName ?? "");
  const [homeCountry, setHomeCountry] = useState(initialCountry ?? "");
  const [locale, setLocale] = useState(initialLocale ?? "");
  const [timezone, setTimezone] = useState(initialTimezone ?? "");
  const [baseCurrency, setBaseCurrency] = useState(initialBaseCurrency ?? "");
  const [feedback, setFeedback] = useState<"saved" | "error" | null>(null);

  const updateProfile = useMutation(trpc.profile.update.mutationOptions());

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setFeedback(null);
    try {
      await updateProfile.mutateAsync({
        ...(fullName.trim() !== "" ? { fullName: fullName.trim() } : {}),
        ...(homeCountry !== "" ? { homeCountry } : {}),
        ...(locale.trim() !== "" ? { locale: locale.trim() } : {}),
        ...(timezone.trim() !== "" ? { timezone: timezone.trim() } : {}),
        ...(baseCurrency !== "" ? { baseCurrency } : {}),
      });
      setFeedback("saved");
    } catch {
      setFeedback("error");
    }
  };

  return (
    <form
      onSubmit={handleSubmit}
      className="max-w-xl space-y-6 rounded-md border border-border bg-card p-6"
      data-slot="settings-general-form"
    >
      <div className="space-y-1">
        <h2 className="text-base font-semibold tracking-tight">{t("heading")}</h2>
        <p className="text-sm text-muted-foreground">{t("body")}</p>
      </div>

      <div className="space-y-4">
        <div className="space-y-1.5">
          <Label htmlFor="settings-full-name">{t("fullNameLabel")}</Label>
          <Input
            id="settings-full-name"
            value={fullName}
            onChange={(event) => setFullName(event.target.value)}
          />
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="settings-home-country">{t("homeCountryLabel")}</Label>
          <select
            id="settings-home-country"
            value={homeCountry}
            onChange={(event) => setHomeCountry(event.target.value)}
            className={cn(
              "h-9 w-full rounded-md border border-input bg-background px-3 text-sm text-foreground",
              focusRing,
            )}
          >
            {homeCountry === "" ? (
              <option value="" disabled>
                {tOnboarding("homeCountry.countryPlaceholder")}
              </option>
            ) : null}
            {countries.map((country) => (
              <option key={country.code} value={country.code}>
                {country.displayName}
              </option>
            ))}
          </select>
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="settings-locale">{t("localeLabel")}</Label>
            <Input
              id="settings-locale"
              value={locale}
              onChange={(event) => setLocale(event.target.value)}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="settings-timezone">{t("timezoneLabel")}</Label>
            <Input
              id="settings-timezone"
              value={timezone}
              onChange={(event) => setTimezone(event.target.value)}
            />
          </div>
        </div>

        <div className="space-y-1.5">
          <Label htmlFor="settings-base-currency">{t("baseCurrencyLabel")}</Label>
          <select
            id="settings-base-currency"
            value={baseCurrency}
            onChange={(event) => setBaseCurrency(event.target.value)}
            className={cn(
              "h-9 w-full rounded-md border border-input bg-background px-3 text-sm text-foreground",
              focusRing,
            )}
          >
            {baseCurrency === "" ? (
              <option value="" disabled>
                {tOnboarding("baseCurrency.currencyPlaceholder")}
              </option>
            ) : null}
            {currencies.map((currency) => (
              <option key={currency.code} value={currency.code}>
                {currency.displayName} ({currency.code})
              </option>
            ))}
          </select>
          <p className="text-xs text-muted-foreground">{t("baseCurrencyLocked")}</p>
        </div>
      </div>

      {feedback === "saved" ? (
        <p role="status" className="text-sm text-inflow">
          {t("saved")}
        </p>
      ) : feedback === "error" ? (
        <p role="alert" className="text-sm text-destructive">
          {t("saveError")}
        </p>
      ) : null}

      <div className="flex justify-end">
        <Button type="submit" disabled={updateProfile.isPending}>
          {updateProfile.isPending ? t("saving") : t("save")}
        </Button>
      </div>
    </form>
  );
}
