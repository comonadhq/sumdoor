import { cn } from "../lib/utils";

export interface MoneyFormat {
  amountMinor: number;
  currency: { code: string; exponent: number };
  locale: string;
  unicodeMinus?: boolean;
  sign?: "exceptZero" | "negative" | "never";
}

type ShownSign = "minus" | "plus" | "unsigned";

function shownSign({
  amountMinor,
  sign = "exceptZero",
}: Pick<MoneyFormat, "amountMinor" | "sign">): ShownSign {
  if (amountMinor === 0 || sign === "never") return "unsigned";
  if (amountMinor < 0) return "minus";
  return sign === "negative" ? "unsigned" : "plus";
}

export function formatAmount({ amountMinor, currency, locale, sign, unicodeMinus }: MoneyFormat) {
  if (!Number.isSafeInteger(amountMinor)) throw new RangeError("Amount must be a safe integer");
  if (!Number.isInteger(currency.exponent) || currency.exponent < 0 || currency.exponent > 18) {
    throw new RangeError("Currency exponent must be an integer from 0 to 18");
  }
  const minor = BigInt(amountMinor);
  const divisor = 10n ** BigInt(currency.exponent);
  const whole = minor / divisor;
  const remainder = minor < 0n ? -(minor % divisor) : minor % divisor;
  const formatter = new Intl.NumberFormat(locale, {
    style: "currency",
    currency: currency.code,
    currencyDisplay: "symbol",
    minimumFractionDigits: currency.exponent,
    maximumFractionDigits: currency.exponent,
    signDisplay: shownSign({ amountMinor, sign }) === "unsigned" ? "never" : "always",
  });
  const fraction = new Intl.NumberFormat(locale, {
    useGrouping: false,
    minimumIntegerDigits: Math.max(1, currency.exponent),
  }).format(remainder);
  const parts = formatter.formatToParts(whole === 0n && minor < 0n ? -0 : whole).map((part) => {
    if (part.type === "fraction") return { ...part, value: fraction };
    if (unicodeMinus && part.type === "minusSign") return { ...part, value: "−" };
    return part;
  });
  return {
    text: parts.map((part) => part.value).join(""),
    unsigned: parts
      .filter((part) => part.type !== "plusSign" && part.type !== "minusSign")
      .map((part) => part.value)
      .join(""),
    trailingDigits: parts
      .slice(parts.map((part) => part.type).lastIndexOf("integer") + 1)
      .map((part) => part.value)
      .join("").length,
  };
}

type Mask = { mask: true; maskedLabel: string } | { mask?: false; maskedLabel?: never };
export type AmountProps = MoneyFormat &
  Mask & {
    signedLabel: (value: { amount: string; sign: ShownSign }) => string;
    className?: string;
    trailingDigits?: number;
  };

export function Amount(props: AmountProps) {
  const formatted = props.mask ? undefined : formatAmount(props);
  const sign = shownSign(props);
  const label = props.mask
    ? props.maskedLabel
    : props.signedLabel({ amount: formatted?.unsigned ?? "", sign });
  return (
    <span
      data-slot="amount"
      className={cn(
        "inline-block whitespace-nowrap text-right font-mono text-[13px] tabular-nums",
        sign === "plus" && !props.mask && "text-inflow",
        props.className,
      )}
      style={{
        paddingInlineEnd: `${Math.max(0, (props.trailingDigits ?? formatted?.trailingDigits ?? 0) - (formatted?.trailingDigits ?? 0))}ch`,
      }}
    >
      <span aria-hidden="true">{props.mask ? "••••" : formatted?.text}</span>
      <span className="sr-only select-none">{label}</span>
    </span>
  );
}
