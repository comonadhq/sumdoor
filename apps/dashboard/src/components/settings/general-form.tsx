"use client";

import { Button } from "@sumdoor/ui/components/button";
import { Input } from "@sumdoor/ui/components/input";
import { Label } from "@sumdoor/ui/components/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@sumdoor/ui/components/select";
import { useMutation } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useMemo, useState } from "react";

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

  const countryItems = useMemo(
    () => countries.map((country) => ({ value: country.code, label: country.displayName })),
    [countries],
  );
  const currencyItems = useMemo(
    () =>
      currencies.map((currency) => ({
        value: currency.code,
        label: `${currency.displayName} (${currency.code})`,
      })),
    [currencies],
  );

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
          <Select
            items={countryItems}
            value={homeCountry === "" ? null : homeCountry}
            onValueChange={(next) => {
              if (next !== null) setHomeCountry(next);
            }}
            placeholder={tOnboarding("homeCountry.countryPlaceholder")}
          >
            <SelectLabel>{t("homeCountryLabel")}</SelectLabel>
            <SelectTrigger id="settings-home-country" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {countries.map((country) => (
                <SelectItem key={country.code} value={country.code}>
                  {country.displayName}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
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
          <Select
            items={currencyItems}
            value={baseCurrency === "" ? null : baseCurrency}
            onValueChange={(next) => {
              if (next !== null) setBaseCurrency(next);
            }}
            placeholder={tOnboarding("baseCurrency.currencyPlaceholder")}
          >
            <SelectLabel>{t("baseCurrencyLabel")}</SelectLabel>
            <SelectTrigger id="settings-base-currency" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {currencies.map((currency) => (
                <SelectItem key={currency.code} value={currency.code}>
                  {currency.displayName} ({currency.code})
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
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
