export type StatusVariant = "positive" | "warning" | "info" | "danger" | "neutral";
export type ChipTone = "soft" | "quiet";

const WASH: Record<StatusVariant, string> = {
  positive: "bg-positive-soft text-positive-ink",
  warning: "bg-warning-soft text-warning-ink",
  info: "bg-info-soft text-info-ink",
  danger: "bg-danger-soft text-danger-ink",
  neutral: "bg-neutral-soft text-neutral-ink",
};

const INK: Record<StatusVariant, string> = {
  positive: "text-positive-ink",
  warning: "text-warning-ink",
  info: "text-info-ink",
  danger: "text-danger-ink",
  neutral: "text-neutral-ink",
};

const DOT: Record<StatusVariant, string> = {
  positive: "bg-positive-ink",
  warning: "bg-warning-ink",
  info: "bg-info-ink",
  danger: "bg-danger-ink",
  neutral: "bg-neutral-ink",
};

export function tableTone(variant: StatusVariant): ChipTone {
  return variant === "positive" || variant === "neutral" ? "quiet" : "soft";
}

export function StatusChip({
  variant,
  word,
  tone = "soft",
  inTable = false,
}: {
  variant: StatusVariant;
  word: string;
  tone?: ChipTone;
  inTable?: boolean;
}) {
  const shape = tone === "quiet" ? `px-0 ${INK[variant]}` : `px-2 ${WASH[variant]}`;
  const align = inTable && tone === "soft" ? "-mx-2" : "";
  return (
    <span
      className={`inline-flex h-6 items-center gap-1.5 whitespace-nowrap rounded-md font-medium text-xs ${shape} ${align}`}
    >
      <span aria-hidden className={`size-1.5 rounded-full ${DOT[variant]}`} />
      {word}
    </span>
  );
}

export function TableStatusChip({ variant, word }: { variant: StatusVariant; word: string }) {
  return <StatusChip variant={variant} word={word} tone={tableTone(variant)} inTable />;
}
