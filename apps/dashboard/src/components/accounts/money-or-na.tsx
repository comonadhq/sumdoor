"use client";

import { Amount, formatAmount } from "@sumdoor/ui/components/amount";
import { buttonVariants } from "@sumdoor/ui/components/button";
import { Popover, PopoverContent, PopoverTrigger } from "@sumdoor/ui/components/popover";
import { StatusChip } from "@sumdoor/ui/components/status-chip";
import { cn, focusRing } from "@sumdoor/ui/lib/utils";
import { useTranslations } from "next-intl";

import type { Figure } from "./door-types";
import type { MoneyFormat } from "./use-money-format";

type ShownFigure = Extract<Figure, { state: "ready" }> | { readonly state: "not_available" };

export function balanceDigitsAfterUnits(figure: Figure, format: MoneyFormat): number {
  if (format.mask || figure.state !== "ready") return 0;
  const { amountMinor, currency } = figure.data;
  return formatAmount({ amountMinor, currency: format.currencyOf(currency), locale: format.locale })
    .trailingDigits;
}

export function MoneyOrNa({
  figure,
  reason,
  format,
  tone = "soft",
  trailingDigits,
  className,
}: {
  readonly figure: ShownFigure;
  readonly reason: string;
  readonly format: MoneyFormat;
  readonly tone?: "soft" | "quiet";
  readonly trailingDigits?: number;
  readonly className?: string;
}) {
  const t = useTranslations();

  if (figure.state === "ready") {
    const { amountMinor, currency } = figure.data;
    return (
      <Amount
        amountMinor={amountMinor}
        currency={format.currencyOf(currency)}
        locale={format.locale}
        {...(format.mask
          ? { mask: true, maskedLabel: t("reports.sankey.hidden") }
          : { mask: false })}
        sign="negative"
        signedLabel={(value) => t("ui.amount.signed", value)}
        trailingDigits={trailingDigits}
        className={cn("text-foreground", className)}
      />
    );
  }

  return (
    <Popover modal={false}>
      <PopoverTrigger className={cn(buttonVariants({ variant: "ghost", size: "chip" }), "p-0")}>
        <StatusChip word={t("status.notAvailable")} variant="neutral" tone={tone} />
      </PopoverTrigger>
      <PopoverContent
        aria-label={t("status.notAvailable")}
        collisionPadding={16}
        className={cn("max-w-(--available-width) text-sm", focusRing)}
      >
        {reason}
      </PopoverContent>
    </Popover>
  );
}
