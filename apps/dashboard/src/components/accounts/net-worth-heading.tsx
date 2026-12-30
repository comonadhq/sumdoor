"use client";

import NumberFlow from "@number-flow/react";
import { Amount, formatAmount } from "@sumdoor/ui/components/amount";
import { Button } from "@sumdoor/ui/components/button";
import { StatusChip } from "@sumdoor/ui/components/status-chip";
import { cn } from "@sumdoor/ui/lib/utils";
import { useQuery } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useQueryState } from "nuqs";

import { NET_WORTH_PARAMS, NET_WORTH_RANGES } from "../../lib/search-params/accounts";
import { useTRPC } from "../../trpc/client";
import type { NetWorth, NetWorthRead } from "./door-types";
import { groupName } from "./group-accounts";
import { MoneyOrNa } from "./money-or-na";
import { useHydrated } from "./net-worth-plot";
import type { MoneyFormat } from "./use-money-format";

const rangeKeys = {
  "1M": "reports.netWorth.range.month",
  "3M": "reports.netWorth.range.quarter",
  "1Y": "reports.netWorth.range.year",
  All: "reports.netWorth.range.all",
} as const;

export function RangePicker() {
  const t = useTranslations();
  const [range, setRange] = useQueryState("range", NET_WORTH_PARAMS.range);
  return (
    <div
      className="flex rounded-md border border-border p-0.5"
      aria-label={t("reports.flow.range")}
      role="group"
    >
      {NET_WORTH_RANGES.map((value) => (
        <Button
          type="button"
          size="chip"
          key={value}
          variant="ghost"
          aria-pressed={range === value}
          className="aria-pressed:bg-muted aria-pressed:underline"
          onClick={() => void setRange(value, { history: "push" })}
        >
          {t(rangeKeys[value])}
        </Button>
      ))}
    </div>
  );
}

export function MaskButton() {
  const t = useTranslations("reports.flow");
  const [mask, setMask] = useQueryState("mask", NET_WORTH_PARAMS.mask);
  return (
    <Button
      variant="ghost"
      size="chip"
      type="button"
      aria-pressed={mask}
      onClick={() => void setMask(!mask)}
    >
      {mask ? t("show") : t("hide")}
    </Button>
  );
}

export function SwitchStatus({ read }: { read: NetWorthRead }) {
  const t = useTranslations();
  const source = read.state === "ready" || read.state === "partial" ? read.data : read;
  const run = source.currencySwitch;
  if (!run) return null;
  const updating = run.status === "updating";
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs" role="status">
      <StatusChip
        word={updating ? t("status.updating") : t("reports.flow.failed")}
        variant={updating ? "info" : "danger"}
      />
      {"total" in source
        ? t(updating ? "reports.flow.switchCurrency" : "reports.flow.failedCurrency", {
            from: source.total.currency,
            to: run.to,
          })
        : t(updating ? "reports.netWorth.currencyUpdating" : "reports.netWorth.currencyFailed", {
            to: run.to,
          })}
    </div>
  );
}

export function Headline({
  data,
  format,
  compact,
}: {
  data: NetWorth;
  format: MoneyFormat;
  compact: boolean;
}) {
  const t = useTranslations();
  const hydrated = useHydrated();
  const { locale, mask } = format;
  const { amountMinor } = data.total;
  const currency = format.currencyOf(data.total.currency);
  const { exponent } = currency;
  const { text, trailingDigits } = formatAmount({
    amountMinor,
    currency,
    locale,
    sign: "negative",
  });
  const whole = Number(BigInt(Math.abs(amountMinor)) / 10n ** BigInt(exponent));
  const integer = new Intl.NumberFormat(locale).format(whole);
  const end = text.length - trailingDigits;
  const prefix = text.slice(0, end - integer.length);
  const suffix = text.slice(end);
  const animate = hydrated && !mask;
  return (
    <span
      data-slot="net-worth-headline"
      className={cn("font-mono font-medium tabular-nums", compact ? "text-xl" : "text-4xl")}
    >
      <Amount
        amountMinor={amountMinor}
        currency={currency}
        locale={locale}
        sign="negative"
        {...(mask ? { mask: true, maskedLabel: t("reports.sankey.hidden") } : { mask: false })}
        signedLabel={(value) => t("ui.amount.signed", value)}
        className={animate ? "sr-only" : "text-[inherit]"}
      />
      {animate && (
        <NumberFlow
          aria-hidden="true"
          value={whole}
          locales={locale}
          prefix={prefix}
          suffix={suffix}
          respectMotionPreference
        />
      )}
    </span>
  );
}

export function Change({ data, format }: { data: NetWorth; format: MoneyFormat }) {
  const t = useTranslations();
  const { change } = data;
  return (
    <span
      data-slot="net-worth-change"
      className="inline-flex min-h-7 items-center gap-1 rounded-md bg-muted px-2 text-xs"
    >
      <span aria-hidden>{t("reports.netWorth.delta")}</span>
      <span className="sr-only">{t("reports.netWorth.deltaLabel")}</span>
      {change?.state === "ready" ? (
        <Amount
          amountMinor={change.deltaMinor}
          currency={format.currencyOf(change.currency)}
          locale={format.locale}
          {...(format.mask
            ? { mask: true, maskedLabel: t("reports.sankey.hidden") }
            : { mask: false })}
          signedLabel={(value) => t("ui.amount.signed", value)}
          className="text-foreground"
        />
      ) : (
        t("reports.netWorth.comparison")
      )}
    </span>
  );
}

const components = [
  ["flowsMinor", "reports.netWorth.flows"],
  ["marketMinor", "reports.netWorth.market"],
  ["fxMinor", "reports.netWorth.fx"],
  ["adjustmentsMinor", "reports.netWorth.adjustments"],
] as const;

export function Decomposition({ data, format }: { data: NetWorth; format: MoneyFormat }) {
  const t = useTranslations();
  const { change } = data;
  return (
    <dl
      data-slot="net-worth-components"
      className="grid grid-cols-2 gap-3 border-t border-border pt-3 sm:grid-cols-4"
    >
      {components.map(([part, key]) => (
        <div key={part}>
          <dt className="text-xs text-muted-foreground">{t(key)}</dt>
          <dd className="text-sm">
            {change?.state === "ready" ? (
              <Amount
                amountMinor={change[part]}
                locale={format.locale}
                currency={format.currencyOf(change.currency)}
                {...(format.mask
                  ? { mask: true, maskedLabel: t("reports.sankey.hidden") }
                  : { mask: false })}
                signedLabel={(value) => t("ui.amount.signed", value)}
              />
            ) : (
              t("status.notAvailable")
            )}
          </dd>
        </div>
      ))}
    </dl>
  );
}

const accessKeys = {
  instant: "reports.netWorth.access.instant",
  notice: "reports.netWorth.access.notice",
  locked: "reports.netWorth.access.locked",
  unknown: "reports.netWorth.access.unknown",
} as const;

export function AccessBalances({ data, format }: { data: NetWorth; format: MoneyFormat }) {
  const t = useTranslations();
  const trpc = useTRPC();
  const kinds = useQuery(trpc.accounts.kinds.queryOptions()).data?.data;
  if (!data.groups?.length) return null;
  const groups = [...data.groups].sort(
    (left, right) =>
      left.group.localeCompare(right.group, format.locale) ||
      (left.liquidity ?? "").localeCompare(right.liquidity ?? "", format.locale),
  );
  return (
    <dl className="flex flex-wrap gap-x-6 gap-y-2 border-t border-border pt-3">
      {groups.map(({ group, liquidity, netWorthMinor }) => (
        <div key={JSON.stringify([group, liquidity])} data-slot="access-balance">
          <dt className="text-xs text-muted-foreground">
            {groupName(group, kinds ?? [], t)}
            {" · "}
            {t(accessKeys[liquidity ?? "unknown"])}
          </dt>
          <dd>
            <MoneyOrNa
              format={format}
              reason=""
              figure={{
                state: "ready",
                data: { amountMinor: netWorthMinor, currency: data.total.currency },
              }}
            />
          </dd>
        </div>
      ))}
    </dl>
  );
}
