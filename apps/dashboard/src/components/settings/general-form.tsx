"use client";

import { Button } from "@sumdoor/ui/components/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@sumdoor/ui/components/dialog";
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
import { StatusChip } from "@sumdoor/ui/components/status-chip";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useMemo, useState } from "react";

import type {
  FormattedCountryOption,
  FormattedCurrencyOption,
} from "../../lib/onboarding/country-suggestions";
import { useTRPC } from "../../trpc/client";
import { generalProfileInput, profileRefusal } from "./general-profile";

type Feedback = ReturnType<typeof profileRefusal> | { kind: "saved" };

function SaveFeedback({ feedback, running }: { feedback: Feedback | null; running: boolean }) {
  const t = useTranslations("settings.general");
  if (feedback === null || feedback.kind === "confirm") return null;
  if (feedback.kind === "saved") {
    return (
      <p role="status" className="text-sm text-inflow">
        {t("saved")}
      </p>
    );
  }
  if (feedback.kind === "recomputeOpen" && !running) return null;
  const messages = {
    recomputeOpen: t("recomputeOpen"),
    saveError: t("saveError"),
    switchUnavailable: t("switchUnavailable"),
  };
  return (
    <p role="alert" className="text-sm text-destructive">
      {messages[feedback.kind]}
    </p>
  );
}

function useGeneralProfile() {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const { data: profile } = useQuery(trpc.profile.get.queryOptions());
  const current = profile?.space.baseCurrency ?? null;
  const run = profile?.space.baseCurrencyRun;
  const [selected, setSelected] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<Feedback | null>(null);
  const confirmation = feedback?.kind === "confirm" ? feedback : null;
  const [pending, setPending] = useState<{ to: string; previousId: string | undefined } | null>(
    null,
  );

  // Dispatch can return before the new run exists. A previous failure can still be visible then.
  if (pending && (run ? run.id !== pending.previousId : current === pending.to)) {
    setPending(null);
  }
  const updating = run?.status === "running" ? run.to : pending?.to;
  const failed = !updating && run?.status === "failed" ? run : null;
  const baseCurrency = updating ? current : (selected ?? current);
  if (updating && selected) setSelected(null);

  const updateProfile = useMutation(
    trpc.profile.update.mutationOptions({
      onMutate: () => setFeedback(null),
      onSuccess: (saved, input) => {
        if (input.baseCurrency) setSelected(null);
        if (saved.baseCurrencyRunId === null) {
          if (input.baseCurrency) setPending(null);
          setFeedback({ kind: "saved" });
        }
      },
      onError: ({ data }, input) => {
        if (input.baseCurrency) setPending(null);
        const refusal = profileRefusal(data, input);
        setFeedback(refusal);
        if (refusal.kind === "recomputeOpen") setSelected(null);
        if (refusal.kind === "recomputeOpen" || refusal.kind === "switchUnavailable") {
          void queryClient.invalidateQueries({ queryKey: trpc.profile.get.queryKey() });
        }
      },
    }),
  );

  const confirm = () => {
    if (!confirmation) return;
    setPending({ to: confirmation.to, previousId: run?.id });
    updateProfile.mutate(confirmation.replay);
  };

  const cancel = () => {
    setFeedback(null);
    setSelected(null);
  };

  return {
    profile,
    current,
    baseCurrency,
    setSelected,
    updateProfile,
    feedback,
    confirmation,
    confirm,
    cancel,
    updating,
    failed,
    confirming:
      updateProfile.isPending &&
      pending !== null &&
      updateProfile.variables.baseCurrency !== undefined,
  };
}

export function SettingsGeneralForm({
  countries,
  currencies,
}: {
  readonly countries: readonly FormattedCountryOption[];
  readonly currencies: readonly FormattedCurrencyOption[];
}) {
  const t = useTranslations("settings.general");
  const tOnboarding = useTranslations("onboarding");
  const { profile, current, updateProfile, feedback, ...currencyChange } = useGeneralProfile();
  const { baseCurrency, updating, failed, confirmation } = currencyChange;
  const [fullName, setFullName] = useState(profile?.fullName ?? "");
  const [homeCountry, setHomeCountry] = useState(profile?.space.homeCountry ?? "");
  const [locale, setLocale] = useState(profile?.locale ?? "");
  const [timezone, setTimezone] = useState(profile?.timezone ?? "");
  const currencyName = (code: string) =>
    currencies.find((option) => option.code === code)?.displayName ?? code;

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

  const handleSubmit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    updateProfile.mutate(
      generalProfileInput(
        {
          fullName,
          homeCountry,
          locale,
          timezone,
          baseCurrency: baseCurrency ?? "",
        },
        current,
      ),
    );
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
            value={baseCurrency}
            disabled={updating !== undefined || updateProfile.isPending}
            onValueChange={(next) => {
              if (next !== null) currencyChange.setSelected(next === current ? null : next);
            }}
            placeholder={tOnboarding("baseCurrency.currencyPlaceholder")}
          >
            <SelectLabel>{t("baseCurrencyLabel")}</SelectLabel>
            <SelectTrigger
              id="settings-base-currency"
              className="w-full disabled:opacity-100 data-disabled:opacity-100"
            >
              <SelectValue className={updating ? "text-muted-foreground" : ""} />
            </SelectTrigger>
            <SelectContent>
              {currencies.map((currency) => (
                <SelectItem key={currency.code} value={currency.code}>
                  {currency.displayName} ({currency.code})
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {updating ? (
            <div role="status" className="flex flex-wrap items-center gap-2 text-sm">
              <StatusChip variant="info" word={t("updating")} />
              <span>
                {currencyChange.confirming
                  ? t("confirming")
                  : t("updatingMessage", { currency: currencyName(updating) })}
              </span>
            </div>
          ) : failed && current ? (
            <div className="space-y-2">
              <div role="alert" className="flex flex-wrap items-center gap-2 text-sm">
                <StatusChip variant="danger" word={t("failed")} />
                <span>{t("failedMessage", { currency: currencyName(failed.to) })}</span>
              </div>
              <div className="flex flex-wrap gap-2">
                {failed.to !== current && (
                  <Button
                    type="button"
                    variant="outline"
                    className="h-auto min-h-9 max-w-full whitespace-normal"
                    disabled={updateProfile.isPending}
                    onClick={() => updateProfile.mutate({ baseCurrency: failed.to })}
                  >
                    {t("retryCurrency", { currency: currencyName(failed.to) })}
                  </Button>
                )}
                <Button
                  type="button"
                  variant="outline"
                  className="h-auto min-h-9 max-w-full whitespace-normal"
                  disabled={updateProfile.isPending}
                  onClick={() => updateProfile.mutate({ baseCurrency: current })}
                >
                  {t("keepCurrency", { currency: currencyName(current) })}
                </Button>
              </div>
            </div>
          ) : (
            <p className="text-xs text-muted-foreground">{t("baseCurrencyHelp")}</p>
          )}
        </div>
      </div>

      <SaveFeedback feedback={feedback} running={updating !== undefined} />

      <div className="flex justify-end">
        <Button type="submit" disabled={updateProfile.isPending}>
          {updateProfile.isPending ? t("saving") : t("save")}
        </Button>
      </div>
      <Dialog
        open={confirmation !== null}
        onOpenChange={(open) => {
          if (!open) currencyChange.cancel();
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle className="pr-6">{t("confirmTitle")}</DialogTitle>
            <DialogDescription>{confirmation?.effect}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={currencyChange.cancel}>
              {t("cancel")}
            </Button>
            <Button
              type="button"
              onClick={currencyChange.confirm}
              disabled={updateProfile.isPending}
            >
              {t("confirm")}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </form>
  );
}
