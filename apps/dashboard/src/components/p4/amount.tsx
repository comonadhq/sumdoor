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
  if (tone === "transfer" || tone === "pending") return "text-transfer";
  return amountMinor > 0 ? "text-inflow" : "text-foreground";
}

export function Amount({
  amountMinor,
  currency,
  tone = "flow",
  className = "",
}: {
  amountMinor: number;
  currency: Currency;
  tone?: Tone;
  className?: string;
}) {
  return (
    <span
      className={`tabular whitespace-nowrap font-mono ${toneClass(amountMinor, tone)} ${className}`}
    >
      {formatAmount(amountMinor, currency)}
    </span>
  );
}

export type MoneyRead =
  | { state: "ready"; amountMinor: number; currency: Currency }
  | { state: "not_available"; reason: string };

export function MoneyOrNa({ read, className }: { read: MoneyRead; className?: string }) {
  switch (read.state) {
    case "ready":
      return (
        <Amount amountMinor={read.amountMinor} currency={read.currency} className={className} />
      );
    case "not_available":
      return <StatusChip variant="neutral" word="Not available" title={read.reason} />;
    default: {
      const unreachable: never = read;
      return unreachable;
    }
  }
}
