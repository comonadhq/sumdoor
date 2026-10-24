export type StatusVariant = "positive" | "warning" | "info" | "danger" | "neutral";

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

export function StatusChip({
  variant,
  word,
  quiet = false,
  dot = true,
  title,
}: {
  variant: StatusVariant;
  word: string;
  quiet?: boolean;
  dot?: boolean;
  title?: string;
}) {
  return (
    <span
      title={title}
      className={`inline-flex h-6 items-center gap-1.5 whitespace-nowrap rounded-md font-medium text-xs ${
        quiet ? `px-0 ${INK[variant]}` : `px-2 ${WASH[variant]}`
      }`}
    >
      {dot ? <span aria-hidden className={`size-1.5 rounded-full ${DOT[variant]}`} /> : null}
      {word}
    </span>
  );
}
