import type { ReactNode } from "react";

import { cn } from "../lib/utils";

const variants = {
  positive: { ink: "text-positive-ink", soft: "bg-positive-soft" },
  warning: { ink: "text-warning-ink", soft: "bg-warning-soft" },
  info: { ink: "text-info-ink", soft: "bg-info-soft" },
  danger: { ink: "text-danger-ink", soft: "bg-danger-soft" },
  neutral: { ink: "text-neutral-ink", soft: "bg-neutral-soft" },
};

export interface StatusChipProps {
  word: string;
  variant: keyof typeof variants;
  tone?: "soft" | "quiet";
  dot?: boolean;
  size?: "sm" | "default";
  icon?: ReactNode;
}

export function StatusChip({
  word,
  variant,
  tone = "soft",
  dot = true,
  size = "default",
  icon,
}: StatusChipProps) {
  if (word.trim().length === 0) throw new Error("StatusChip requires a word");
  const quiet = tone === "quiet" && (variant === "positive" || variant === "neutral");
  return (
    <span
      data-slot="status-chip"
      className={cn(
        "inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md text-xs font-medium",
        size === "sm" ? "min-h-5" : "min-h-7",
        variants[variant].ink,
        !quiet && [variants[variant].soft, "px-2"],
      )}
    >
      {icon !== undefined ? (
        <span aria-hidden="true">{icon}</span>
      ) : (
        dot && <span aria-hidden="true" className="size-1.5 rounded-full bg-current" />
      )}
      {word}
    </span>
  );
}
