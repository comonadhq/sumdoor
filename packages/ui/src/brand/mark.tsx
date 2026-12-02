import type { SVGProps } from "react";

import { cn } from "../lib/utils";
import { BRAND_RULES, MARK_SVG_PATH } from "./spec";

export type MarkProps = Omit<
  SVGProps<SVGSVGElement>,
  "color" | "fill" | "stroke" | "width" | "height" | "viewBox" | "children"
> & {
  readonly size?: number;
  readonly decorative?: boolean;
};

export function Mark({
  size = BRAND_RULES.markUnits,
  decorative = false,
  className,
  ...props
}: MarkProps) {
  const clamped = Math.max(size, BRAND_RULES.minMarkPx);
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={clamped}
      height={clamped}
      viewBox="0 0 24 24"
      fill="none"
      role={decorative ? undefined : "img"}
      aria-label={decorative ? undefined : "Sumdoor"}
      aria-hidden={decorative ? true : undefined}
      data-slot="brand-mark"
      className={cn("inline-block shrink-0", className)}
      {...props}
    >
      <rect width="24" height="24" rx={BRAND_RULES.cornerRadiusUnits} className="fill-foreground" />
      <path
        d={MARK_SVG_PATH}
        className="stroke-background"
        strokeWidth={BRAND_RULES.archStrokeWidth}
        strokeLinecap="square"
        strokeLinejoin="miter"
        fill="none"
      />
    </svg>
  );
}
