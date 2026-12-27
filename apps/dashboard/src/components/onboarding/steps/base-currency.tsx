"use client";

import { Button } from "@sumdoor/ui/components/button";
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
  const currencySelectItems = useMemo(
    () =>
      currencies.map((currency) => ({
        value: currency.code,
        label: `${currency.displayName} (${currency.code})`,
      })),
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
        <Select
          name="baseCurrency"
          items={currencySelectItems}
          value={selectedCurrency === "" ? null : selectedCurrency}
          onValueChange={(next) => {
            if (next !== null) {
              setSelectedCurrency(next);
              setErrorMessage(null);
            }
          }}
          placeholder={t("baseCurrency.currencyPlaceholder")}
        >
          <SelectLabel>{t("baseCurrency.currencyLabel")}</SelectLabel>
          <SelectTrigger
            id="onboarding-base-currency"
            data-testid="base-currency-select"
            className="w-full"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {currencies.map((currency) => (
              <SelectItem
                key={currency.code}
                value={currency.code}
                data-currency-code={currency.code}
              >
                {currency.displayName} ({currency.code})
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <p className="text-xs text-muted-foreground">{t("baseCurrency.changeLater")}</p>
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
          data-testid="onboarding-finish"
        >
          {updateProfile.isPending ? t("baseCurrency.saving") : t("baseCurrency.continue")}
        </Button>
      </div>
    </form>
  );
}
