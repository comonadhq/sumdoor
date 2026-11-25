"use client";

import { Button } from "@nech/ui/components/button";
import { Label } from "@nech/ui/components/label";
import { cn, focusRing } from "@nech/ui/lib/utils";
import { useMutation } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useMemo, useState } from "react";
import type { FormattedCurrencyOption } from "../../../lib/onboarding/country-suggestions";
import { useTRPC } from "../../../trpc/client";

export function BaseCurrencyStep({
  currencies,
  defaultCurrency,
  onBack,
  onComplete,
}: {
  readonly currencies: readonly FormattedCurrencyOption[];
  readonly defaultCurrency: string | null;
  readonly onBack: () => void;
  readonly onComplete: () => void;
}) {
  const t = useTranslations("onboarding");
  const trpc = useTRPC();

  const availableCodes = useMemo(
    () => new Set(currencies.map((currency) => currency.code)),
    [currencies],
  );
  const prefilled =
    defaultCurrency !== null && availableCodes.has(defaultCurrency) ? defaultCurrency : "";

  const [selectedCurrency, setSelectedCurrency] = useState<string>(prefilled);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const updateProfile = useMutation(trpc.profile.update.mutationOptions());

  const handleSubmit = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (selectedCurrency === "") return;
    setErrorMessage(null);
    try {
      await updateProfile.mutateAsync({ baseCurrency: selectedCurrency });
      onComplete();
    } catch {
      setErrorMessage(t("error.saveFailed"));
    }
  };

  return (
    <form onSubmit={handleSubmit} className="space-y-6" data-slot="onboarding-base-currency">
      <div className="space-y-1">
        <h1 className="text-xl font-semibold tracking-tight">{t("baseCurrency.title")}</h1>
        <p className="text-sm text-muted-foreground">{t("baseCurrency.description")}</p>
      </div>

      <div className="space-y-2">
        <Label htmlFor="onboarding-base-currency">{t("baseCurrency.currencyLabel")}</Label>
        <select
          id="onboarding-base-currency"
          name="baseCurrency"
          value={selectedCurrency}
          onChange={(event) => {
            setSelectedCurrency(event.target.value);
            setErrorMessage(null);
          }}
          data-slot="base-currency-select"
          className={cn(
            "h-9 w-full rounded-md border border-input bg-background px-3 text-sm text-foreground",
            focusRing,
          )}
        >
          <option value="" disabled>
            {t("baseCurrency.currencyPlaceholder")}
          </option>
          {currencies.map((currency) => (
            <option key={currency.code} value={currency.code}>
              {currency.displayName} ({currency.code})
            </option>
          ))}
        </select>
        <p className="text-xs text-muted-foreground">{t("baseCurrency.lockNotice")}</p>
      </div>

      {errorMessage !== null ? (
        <p role="alert" className="text-sm text-destructive">
          {errorMessage}
        </p>
      ) : null}

      <div className="flex items-center justify-between gap-3">
        <Button type="button" variant="outline" onClick={onBack} disabled={updateProfile.isPending}>
          {t("baseCurrency.back")}
        </Button>
        <Button
          type="submit"
          disabled={selectedCurrency === "" || updateProfile.isPending}
          data-slot="onboarding-finish"
        >
          {updateProfile.isPending ? t("baseCurrency.saving") : t("baseCurrency.continue")}
        </Button>
      </div>
    </form>
  );
}
