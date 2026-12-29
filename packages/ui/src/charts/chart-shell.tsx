"use client";

import { type ReactNode, useEffect, useState, useSyncExternalStore } from "react";
import { Bar, BarChart, CartesianGrid, Cell, Tooltip, XAxis, YAxis } from "recharts";

import { type AmountProps, formatAmount } from "../components/amount";
import { Skeleton } from "../components/skeleton";
import { cn } from "../lib/utils";
import { type ChartDatum, DataTableTwin, type DataTableTwinColumns } from "./data-table-twin";
import { CHART_FURNITURE, seriesColor } from "./palette";

export interface ChartMotionState {
  readonly isFirstPaint: boolean;
  readonly prefersReducedMotion: boolean;
}

export function shouldAnimateChart({
  isFirstPaint,
  prefersReducedMotion,
}: ChartMotionState): boolean {
  return !isFirstPaint && !prefersReducedMotion;
}

const emptySubscribe = () => () => {};

function useChartClientState(): {
  readonly hydrated: boolean;
  readonly isAnimationActive: boolean;
} {
  const hydrated = useSyncExternalStore(
    emptySubscribe,
    () => true,
    () => false,
  );
  const [state, setState] = useState<ChartMotionState>({
    isFirstPaint: true,
    prefersReducedMotion: true,
  });

  useEffect(() => {
    const query =
      typeof window !== "undefined" && typeof window.matchMedia === "function"
        ? window.matchMedia("(prefers-reduced-motion: reduce)")
        : null;
    const sync = () => {
      setState({
        isFirstPaint: false,
        prefersReducedMotion: query?.matches ?? false,
      });
    };
    const frame = window.requestAnimationFrame(sync);
    query?.addEventListener("change", sync);
    return () => {
      window.cancelAnimationFrame(frame);
      query?.removeEventListener("change", sync);
    };
  }, []);

  return { hydrated, isAnimationActive: shouldAnimateChart(state) };
}

export interface ChartShellProps<T extends ChartDatum = ChartDatum> {
  readonly series: readonly T[];
  readonly summary: string;
  readonly locale: string;
  readonly signedLabel: AmountProps["signedLabel"];
  readonly sign?: AmountProps["sign"];
  readonly mask?: boolean;
  readonly maskedLabel?: string;
  readonly heightPx?: number;
  readonly defaultTwinOpen?: boolean;
  readonly compactTwin?: boolean;
  readonly twinHeading?: string;
  readonly twinColumns?: DataTableTwinColumns;
  readonly className?: string;
  readonly children: (
    series: readonly T[],
    options: { readonly isAnimationActive: boolean; readonly heightPx: number },
  ) => ReactNode;
}

export function ChartShell<T extends ChartDatum = ChartDatum>({
  series,
  summary,
  locale,
  signedLabel,
  sign,
  mask,
  maskedLabel,
  heightPx = 240,
  defaultTwinOpen = false,
  compactTwin,
  twinHeading,
  twinColumns,
  className,
  children,
}: ChartShellProps<T>) {
  if (summary.trim().length === 0) {
    throw new Error("ChartShell requires a non-empty summary");
  }
  const { hydrated, isAnimationActive } = useChartClientState();

  return (
    <section data-slot="chart-shell" aria-label={summary} className={cn("space-y-3", className)}>
      <div
        data-slot="chart-canvas"
        className="relative w-full overflow-hidden rounded-md border border-border bg-card p-4"
        style={{ height: heightPx + 32 }}
      >
        {!hydrated && (
          <Skeleton
            data-slot="chart-skeleton"
            aria-hidden="true"
            className="pointer-events-none absolute inset-4"
          />
        )}
        {children(series, { isAnimationActive, heightPx })}
      </div>
      <DataTableTwin
        series={series}
        locale={locale}
        summary={summary}
        signedLabel={signedLabel}
        sign={sign}
        mask={mask}
        maskedLabel={maskedLabel}
        defaultOpen={defaultTwinOpen}
        compact={compactTwin}
        heading={twinHeading}
        columns={twinColumns}
      />
    </section>
  );
}

export interface BandBarChartProps {
  readonly series: readonly ChartDatum[];
  readonly summary: string;
  readonly locale: string;
  readonly signedLabel: AmountProps["signedLabel"];
  readonly heightPx?: number;
  readonly defaultTwinOpen?: boolean;
  readonly className?: string;
}

function isChartDatum(value: unknown): value is ChartDatum {
  if (typeof value !== "object" || value === null) return false;
  return (
    "amountMinor" in value &&
    typeof value.amountMinor === "number" &&
    "name" in value &&
    typeof value.name === "string" &&
    "currency" in value &&
    typeof value.currency === "object" &&
    value.currency !== null &&
    "code" in value.currency &&
    typeof value.currency.code === "string" &&
    "exponent" in value.currency &&
    typeof value.currency.exponent === "number"
  );
}

export function BandBarChart({
  series,
  summary,
  locale,
  signedLabel,
  heightPx = 240,
  defaultTwinOpen = false,
  className,
}: BandBarChartProps) {
  return (
    <ChartShell
      series={series}
      summary={summary}
      locale={locale}
      signedLabel={signedLabel}
      heightPx={heightPx}
      defaultTwinOpen={defaultTwinOpen}
      className={className}
    >
      {(rows, { isAnimationActive, heightPx: canvasHeight }) => {
        const chartRows = rows.map((row, index) => ({
          ...row,
          majorValue: row.amountMinor / 10 ** row.currency.exponent,
          fill: seriesColor(index),
        }));
        const compactTick = new Intl.NumberFormat(locale, {
          notation: "compact",
          maximumFractionDigits: 1,
        });

        return (
          <BarChart
            responsive
            data={chartRows}
            margin={{ top: 8, right: 12, bottom: 8, left: 4 }}
            style={{ width: "100%", height: canvasHeight }}
          >
            <CartesianGrid stroke={CHART_FURNITURE.grid} strokeDasharray="4 4" vertical={false} />
            <XAxis
              dataKey="name"
              tick={{ fill: CHART_FURNITURE.axis, fontSize: 12 }}
              axisLine={{ stroke: CHART_FURNITURE.border }}
              tickLine={false}
            />
            <YAxis
              tick={{ fill: CHART_FURNITURE.axis, fontSize: 12 }}
              axisLine={false}
              tickLine={false}
              tickFormatter={(value: number) => compactTick.format(value)}
            />
            <Tooltip
              cursor={{ fill: CHART_FURNITURE.background, fillOpacity: 0.4 }}
              contentStyle={{
                backgroundColor: CHART_FURNITURE.card,
                borderColor: CHART_FURNITURE.border,
                color: CHART_FURNITURE.foreground,
                borderRadius: "var(--radius)",
                fontSize: "12px",
              }}
              formatter={(_value, _name, item) => {
                const payload: unknown = item?.payload;
                if (!isChartDatum(payload)) return ["", ""];
                return [
                  formatAmount({
                    amountMinor: payload.amountMinor,
                    currency: payload.currency,
                    locale,
                  }).text,
                  payload.name,
                ];
              }}
            />
            <Bar
              dataKey="majorValue"
              radius={[4, 4, 0, 0]}
              isAnimationActive={isAnimationActive}
              maxBarSize={48}
              unit={rows[0]?.currency.code}
            >
              {chartRows.map((entry, index) => (
                <Cell key={entry.id} fill={seriesColor(index)} />
              ))}
            </Bar>
          </BarChart>
        );
      }}
    </ChartShell>
  );
}
