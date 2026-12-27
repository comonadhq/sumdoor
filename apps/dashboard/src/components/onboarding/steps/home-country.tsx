"use client";

import { Amount } from "@sumdoor/ui/components/amount";
import { Button } from "@sumdoor/ui/components/button";
import { Input } from "@sumdoor/ui/components/input";
import { Label } from "@sumdoor/ui/components/label";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectGroupLabel,
  SelectItem,
  SelectLabel,
  SelectTrigger,
  SelectValue,
} from "@sumdoor/ui/components/select";
import { useMutation } from "@tanstack/react-query";
import { useLocale, useTranslations } from "next-intl";
import { useMemo, useState, useSyncExternalStore } from "react";

import {
  deriveLocaleAndTimezone,
  formatSampleNumber,
  type FormattedCountryOption,
  type FormattedCurrencyOption,
  pickSuggestedCountry,
  resolvePreviewLocale,
} from "../../../lib/onboarding/country-suggestions";
import { useTRPC } from "../../../trpc/client";

const SAMPLE_DATE = new Date("2026-10-15T12:00:00.000Z");
const SAMPLE_AMOUNT_MINOR = 123_450;
const SAMPLE_DECIMAL_NUMBER = 1_234.5;

type BrowserEnvSnapshot = {
  readonly locales: readonly string[];
  readonly timezone: string | null;
};

const EMPTY_BROWSER_ENV: BrowserEnvSnapshot = { locales: [], timezone: null };
let cachedBrowserEnv: BrowserEnvSnapshot | null = null;

const emptySubscribe = () => () => {};

function getBrowserEnvSnapshot(): BrowserEnvSnapshot {
  if (cachedBrowserEnv !== null) return cachedBrowserEnv;
  const locales =
    typeof navigator !== "undefined" && Array.isArray(navigator.languages)
      ? [...navigator.languages]
      : typeof navigator !== "undefined" && navigator.language
        ? [navigator.language]
        : [];
  let timezone: string | null = null;
  try {
    const resolved = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (typeof resolved === "string" && resolved.length > 0) {
      timezone = resolved;
    }
  } catch {
    timezone = null;
  }
  cachedBrowserEnv = { locales, timezone };
  return cachedBrowserEnv;
}

function formatSampleDate(locale: string, timezone: string): string {
  try {
    return new Intl.DateTimeFormat(locale, {
      dateStyle: "medium",
      timeZone: timezone,
    }).format(SAMPLE_DATE);
  } catch {
    return "2026-10-15";
  }
}

export interface HomeCountryCompletion {
  readonly countryCode: string;
  readonly locale: string | null;
  readonly timezone: string | null;
}

export function HomeCountryStep({
  countries,
  currencies,
  ipCountryHeader,
  initialCountry,
  initialLocale,
  initialTimezone,
  onComplete,
}: {
  readonly countries: readonly FormattedCountryOption[];
  readonly currencies: readonly FormattedCurrencyOption[];
  readonly ipCountryHeader: string | null;
  readonly initialCountry: string | null;
  readonly initialLocale: string | null;
  readonly initialTimezone: string | null;
  readonly onComplete: (result: HomeCountryCompletion) => void;
}) {
  const t = useTranslations("onboarding");
  const copyLocale = useLocale();
  const trpc = useTRPC();

  const { locales: browserLocales, timezone: browserTimezone } = useSyncExternalStore(
    emptySubscribe,
    getBrowserEnvSnapshot,
    () => EMPTY_BROWSER_ENV,
  );
  const [selectedCountry, setSelectedCountry] = useState<string>(initialCountry ?? "");
  const [locale, setLocale] = useState<string>(initialLocale ?? "");
  const [timezone, setTimezone] = useState<string>(initialTimezone ?? "");
  const [editingFormats, setEditingFormats] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const availableCodes = useMemo(
    () => new Set(countries.map((country) => country.code)),
    [countries],
  );
  const countryByCode = useMemo(
    () => new Map(countries.map((country) => [country.code, country])),
    [countries],
  );
  const currencyByCode = useMemo(
    () => new Map(currencies.map((currency) => [currency.code, currency])),
    [currencies],
  );

  const suggestedCode = useMemo(
    () =>
      pickSuggestedCountry({
        ipCountryHeader,
        browserLocales,
        availableCodes,
      }),
    [availableCodes, browserLocales, ipCountryHeader],
  );

  const suggestedCountry = suggestedCode !== null ? countryByCode.get(suggestedCode) : undefined;
  const remainingCountries = useMemo(
    () =>
      suggestedCode === null
        ? countries
        : countries.filter((country) => country.code !== suggestedCode),
    [countries, suggestedCode],
  );
  const countrySelectItems = useMemo(() => {
    const ordered =
      suggestedCountry !== undefined
        ? [suggestedCountry, ...remainingCountries]
        : remainingCountries;
    return ordered.map((country) => ({
      value: country.code,
      label: country.displayName,
    }));
  }, [remainingCountries, suggestedCountry]);

  const selectedOption = selectedCountry !== "" ? countryByCode.get(selectedCountry) : undefined;

  const handleCountryChange = (code: string) => {
    setSelectedCountry(code);
    setErrorMessage(null);
    const chosen = countryByCode.get(code);
    const derived = deriveLocaleAndTimezone({
      countryCode: code,
      localeDefault: chosen?.localeDefault ?? null,
      timezoneDefault: chosen?.timezoneDefault ?? null,
      browserLocales,
      browserTimezone,
    });
    setLocale(derived.locale);
    setTimezone(derived.timezone);
  };

  const updateProfile = useMutation(trpc.profile.update.mutationOptions());

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (selectedCountry === "") return;
    setErrorMessage(null);
    const trimmedLocale = locale.trim();
    const trimmedTimezone = timezone.trim();
    try {
      await updateProfile.mutateAsync({
        homeCountry: selectedCountry,
        ...(trimmedLocale !== "" ? { locale: trimmedLocale } : {}),
        ...(trimmedTimezone !== "" ? { timezone: trimmedTimezone } : {}),
      });
      onComplete({
        countryCode: selectedCountry,
        locale: trimmedLocale !== "" ? trimmedLocale : null,
        timezone: trimmedTimezone !== "" ? trimmedTimezone : null,
      });
    } catch {
      setErrorMessage(t("error.saveFailed"));
    }
  };

  const previewLocale = resolvePreviewLocale(locale, copyLocale);
  const effectiveTimezone = timezone.trim() !== "" ? timezone.trim() : "UTC";
  const sampleCurrency =
    selectedOption?.currencyDefault !== null && selectedOption?.currencyDefault !== undefined
      ? currencyByCode.get(selectedOption.currencyDefault)
      : undefined;

  return (
    <form onSubmit={handleSubmit} className="space-y-6" data-slot="onboarding-home-country">
      <div className="space-y-1">
        <h1 className="text-xl font-semibold tracking-tight">{t("homeCountry.title")}</h1>
        <p className="text-sm text-muted-foreground">{t("homeCountry.description")}</p>
      </div>

      <div className="space-y-2">
        <Select
          name="homeCountry"
          items={countrySelectItems}
          value={selectedCountry === "" ? null : selectedCountry}
          onValueChange={(next) => {
            if (next !== null) handleCountryChange(next);
          }}
          placeholder={t("homeCountry.countryPlaceholder")}
        >
          <SelectLabel>{t("homeCountry.countryLabel")}</SelectLabel>
          <SelectTrigger
            id="onboarding-home-country"
            data-testid="home-country-select"
            className="w-full"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {suggestedCountry !== undefined ? (
              <SelectGroup data-testid="suggested-country-group">
                <SelectGroupLabel>{t("homeCountry.suggestedGroup")}</SelectGroupLabel>
                <SelectItem value={suggestedCountry.code} data-country-code={suggestedCountry.code}>
                  {suggestedCountry.displayName}
                </SelectItem>
              </SelectGroup>
            ) : null}
            <SelectGroup>
              <SelectGroupLabel>{t("homeCountry.allCountriesGroup")}</SelectGroupLabel>
              {remainingCountries.map((country) => (
                <SelectItem
                  key={country.code}
                  value={country.code}
                  data-country-code={country.code}
                >
                  {country.displayName}
                </SelectItem>
              ))}
            </SelectGroup>
          </SelectContent>
        </Select>
      </div>

      {selectedCountry !== "" ? (
        <div
          className="space-y-3 rounded-md border border-border bg-card p-4"
          data-slot="onboarding-format-summary"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-medium text-muted-foreground">
              {t("homeCountry.formatsHeading")}
            </span>
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setEditingFormats((prev) => !prev)}
            >
              {editingFormats ? t("homeCountry.hideFormats") : t("homeCountry.editFormats")}
            </Button>
          </div>

          <div className="grid grid-cols-2 gap-3 text-sm">
            <div>
              <p className="text-xs text-muted-foreground">{t("homeCountry.sampleDateLabel")}</p>
              <p className="font-medium">{formatSampleDate(previewLocale, effectiveTimezone)}</p>
            </div>
            <div>
              <p className="text-xs text-muted-foreground">{t("homeCountry.sampleAmountLabel")}</p>
              <p className="font-medium" data-slot="onboarding-sample-number">
                {sampleCurrency !== undefined ? (
                  <Amount
                    amountMinor={SAMPLE_AMOUNT_MINOR}
                    currency={{ code: sampleCurrency.code, exponent: sampleCurrency.exponent }}
                    locale={previewLocale}
                    sign="never"
                    className="text-inflow"
                    signedLabel={({ amount }) => amount}
                  />
                ) : (
                  <span className="tabular-nums">
                    {formatSampleNumber(previewLocale, SAMPLE_DECIMAL_NUMBER)}
                  </span>
                )}
              </p>
            </div>
          </div>

          {editingFormats ? (
            <div className="grid gap-3 pt-2 sm:grid-cols-2">
              <div className="space-y-1.5">
                <Label htmlFor="onboarding-locale">{t("homeCountry.localeLabel")}</Label>
                <Input
                  id="onboarding-locale"
                  value={locale}
                  onChange={(event) => setLocale(event.target.value)}
                />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="onboarding-timezone">{t("homeCountry.timezoneLabel")}</Label>
                <Input
                  id="onboarding-timezone"
                  value={timezone}
                  onChange={(event) => setTimezone(event.target.value)}
                />
              </div>
            </div>
          ) : null}
        </div>
      ) : null}

      {errorMessage !== null ? (
        <p role="alert" className="text-sm text-destructive">
          {errorMessage}
        </p>
      ) : null}

      <div className="flex justify-end">
        <Button
          type="submit"
          disabled={selectedCountry === "" || updateProfile.isPending}
          data-testid="onboarding-continue"
        >
          {updateProfile.isPending ? t("homeCountry.saving") : t("homeCountry.continue")}
        </Button>
      </div>
    </form>
  );
}
