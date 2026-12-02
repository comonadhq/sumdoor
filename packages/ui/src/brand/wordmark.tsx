import type { HTMLAttributes } from "react";

import { cn } from "../lib/utils";
import { Mark } from "./mark";
import { BRAND_RULES, WORDMARK_TEXT } from "./spec";

export type WordmarkProps = Omit<HTMLAttributes<HTMLSpanElement>, "color" | "children"> & {
  readonly decorative?: boolean;
};

export function Wordmark({ decorative = false, className, ...props }: WordmarkProps) {
  if (decorative) {
    return (
      <span
        aria-hidden={true}
        data-slot="brand-wordmark"
        className={cn(
          "inline-block font-sans text-[22px] leading-6 font-semibold tracking-[-0.04em] text-foreground select-none",
          className,
        )}
        {...props}
      >
        {WORDMARK_TEXT}
      </span>
    );
  }
  return (
    <span
      role="img"
      aria-label="Sumdoor"
      data-slot="brand-wordmark"
      className={cn(
        "inline-block font-sans text-[22px] leading-6 font-semibold tracking-[-0.04em] text-foreground select-none",
        className,
      )}
      {...props}
    >
      {WORDMARK_TEXT}
    </span>
  );
}

export type LockupProps = Omit<HTMLAttributes<HTMLSpanElement>, "color" | "children">;

export function Lockup({ className, ...props }: LockupProps) {
  return (
    <span
      data-slot="brand-lockup"
      className={cn("inline-flex h-6 items-center gap-2 text-foreground select-none", className)}
      {...props}
    >
      <Mark size={BRAND_RULES.lockupMarkPx} decorative />
      <span className="font-sans text-[22px] leading-6 font-semibold tracking-[-0.04em]">
        {WORDMARK_TEXT}
      </span>
    </span>
  );
}
