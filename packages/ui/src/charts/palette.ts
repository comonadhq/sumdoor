import type { Band } from "../styles/pairs";

// Source: ADR 0007 D1 and D4; docs/product/design-system.md §2.3 and §5.
export const CHART_BAND_VARS = {
  "band-income": "var(--band-income)",
  "band-essential": "var(--band-essential)",
  "band-discretionary": "var(--band-discretionary)",
  "band-fees": "var(--band-fees)",
  "band-savings": "var(--band-savings)",
  "band-debt": "var(--band-debt)",
  "band-kept": "var(--band-kept)",
  "band-refunds": "var(--band-refunds)",
} as const satisfies Record<Band, string>;

export const CHART_SERIES_VARS = [
  "var(--chart-1)",
  "var(--chart-2)",
  "var(--chart-3)",
  "var(--chart-4)",
  "var(--chart-5)",
  "var(--chart-6)",
  "var(--chart-7)",
  "var(--chart-8)",
] as const;

export const CHART_OVERFLOW_VAR = "var(--band-kept)" as const;

export const CHART_FURNITURE = {
  data: "var(--data)",
  grid: "var(--chart-grid)",
  axis: "var(--chart-axis)",
  cursor: "var(--chart-cursor)",
  background: "var(--background)",
  card: "var(--card)",
  foreground: "var(--foreground)",
  border: "var(--border)",
  mutedForeground: "var(--muted-foreground)",
} as const;

export const ALLOWED_CHART_PAINTS: ReadonlySet<string> = new Set([
  ...Object.values(CHART_BAND_VARS),
  ...CHART_SERIES_VARS,
  CHART_OVERFLOW_VAR,
  ...Object.values(CHART_FURNITURE),
]);

export function seriesColor(index: number): string {
  if (!Number.isInteger(index) || index < 0) {
    throw new RangeError("Chart series index must be a non-negative integer");
  }
  return CHART_SERIES_VARS[index] ?? CHART_OVERFLOW_VAR;
}
