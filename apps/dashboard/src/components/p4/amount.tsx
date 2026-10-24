"use client";

import { useId } from "react";
import { focusRing } from "./button";
import { useMask } from "./mask";
import { StatusChip } from "./status-chip";

export type Currency = "GBP" | "EUR" | "USD" | "JPY";

const EXPONENT: Record<Currency, number> = { GBP: 2, EUR: 2, USD: 2, JPY: 0 };

export type Tone = "flow" | "transfer" | "pending";

export function formatAmount(amountMinor: number, currency: Currency): string {
  const exponent = EXPONENT[currency];
  return new Intl.NumberFormat("en-GB", {
    style: "currency",
    currency,
    minimumFractionDigits: exponent,
    maximumFractionDigits: exponent,
    signDisplay: "exceptZero",
  }).format(amountMinor / 10 ** exponent);
}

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
  mask,
  className = "",
}: {
  amountMinor: number;
  currency: Currency;
  tone?: Tone;
  mask?: boolean;
  className?: string;
}) {
  const { masked } = useMask();
  const hidden = mask ?? masked;
  const base = `tabular whitespace-nowrap font-mono ${className}`;
  if (hidden) {
    return (
      <span role="img" aria-label="Amount hidden" className={`${base} text-muted-foreground`}>
        ••••
      </span>
    );
  }
  return (
    <span className={`${base} ${toneClass(amountMinor, tone)}`}>
      {formatAmount(amountMinor, currency)}
    </span>
  );
}

export type MoneyRead =
  | { state: "ready"; amountMinor: number; currency: Currency }
  | { state: "not_available"; reason: string };

function NotAvailable({ reason, quiet }: { reason: string; quiet: boolean }) {
  const id = useId();
  return (
    <button
      type="button"
      aria-describedby={id}
      className={`group relative inline-flex rounded-md ${focusRing}`}
    >
      <StatusChip variant="neutral" word="Not available" quiet={quiet} />
      <span
        id={id}
        role="tooltip"
        className="pointer-events-none absolute top-full right-0 z-20 mt-1 hidden w-max max-w-60 rounded-md border border-border bg-popover px-2 py-1 text-left text-popover-foreground text-xs shadow-sheet group-hover:block group-focus-visible:block"
      >
        {reason}
      </span>
    </button>
  );
}

export function MoneyOrNa({
  read,
  quiet = false,
  className,
}: {
  read: MoneyRead;
  quiet?: boolean;
  className?: string;
}) {
  switch (read.state) {
    case "ready":
      return (
        <Amount amountMinor={read.amountMinor} currency={read.currency} className={className} />
      );
    case "not_available":
      return <NotAvailable reason={read.reason} quiet={quiet} />;
    default: {
      const unreachable: never = read;
      return unreachable;
    }
  }
}
