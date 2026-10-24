"use client";

import { type CSSProperties, useId } from "react";
import { focusRing } from "./button";
import { useMask } from "./mask";
import { type Currency, formatAmount, spokenAmount, USERS_LOCALE } from "./money";
import { type ChipTone, StatusChip } from "./status-chip";

export type Tone = "flow" | "transfer" | "pending";

function toneClass(amountMinor: number, tone: Tone): string {
  switch (tone) {
    case "transfer":
      return "text-transfer";
    case "pending":
      return "text-pending";
    case "flow":
      return amountMinor > 0 ? "text-inflow" : "text-foreground";
    default: {
      const unreachable: never = tone;
      return unreachable;
    }
  }
}

export function Amount({
  amountMinor,
  currency,
  tone = "flow",
  locale = USERS_LOCALE,
  pad = 0,
  mask,
  className = "",
}: {
  amountMinor: number;
  currency: Currency;
  tone?: Tone;
  locale?: string;
  pad?: number;
  mask?: boolean;
  className?: string;
}) {
  const { masked } = useMask();
  const hidden = mask ?? masked;
  const base = `tabular whitespace-nowrap font-mono ${className}`;
  const style: CSSProperties | undefined = pad > 0 ? { paddingRight: `${pad}ch` } : undefined;
  if (hidden) {
    return (
      <span
        role="img"
        aria-label="Amount hidden"
        style={style}
        className={`${base} text-muted-foreground`}
      >
        ••••
      </span>
    );
  }
  return (
    <span style={style} className={`${base} ${toneClass(amountMinor, tone)}`}>
      <span aria-hidden>{formatAmount(amountMinor, currency, locale)}</span>
      <span className="sr-only select-none">{spokenAmount(amountMinor, currency, locale)}</span>
    </span>
  );
}

export type MoneyRead =
  | { state: "ready"; amountMinor: number; currency: Currency }
  | { state: "not_available"; reason: string };

function NotAvailable({ reason, tone }: { reason: string; tone: ChipTone }) {
  const id = useId();
  return (
    <button
      type="button"
      aria-describedby={id}
      className={`group relative inline-flex rounded-md ${focusRing}`}
    >
      <StatusChip variant="neutral" word="Not available" tone={tone} />
      <span
        id={id}
        role="tooltip"
        className="pointer-events-none absolute top-full right-0 z-20 mt-1 hidden w-max max-w-60 rounded-md border border-border bg-popover px-2 py-1 text-left text-popover-foreground text-xs shadow-sheet group-hover:block group-focus:block"
      >
        {reason}
      </span>
    </button>
  );
}

export function MoneyOrNa({
  read,
  tone = "soft",
  className,
}: {
  read: MoneyRead;
  tone?: ChipTone;
  className?: string;
}) {
  switch (read.state) {
    case "ready":
      return (
        <Amount amountMinor={read.amountMinor} currency={read.currency} className={className} />
      );
    case "not_available":
      return <NotAvailable reason={read.reason} tone={tone} />;
    default: {
      const unreachable: never = read;
      return unreachable;
    }
  }
}
