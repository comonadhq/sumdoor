"use client";

import { CHART_BAND_VARS, CHART_FURNITURE } from "@sumdoor/ui/charts/palette";
import { Skeleton } from "@sumdoor/ui/components/skeleton";
import { useId, useSyncExternalStore } from "react";
import { Area, CartesianGrid, ComposedChart, Line, XAxis, YAxis } from "recharts";

import type { PlotPoint } from "./net-worth-series";

const subscribe = () => () => {};
export const useHydrated = () =>
  useSyncExternalStore(
    subscribe,
    () => true,
    () => false,
  );
const margin = { top: 4, bottom: 4, left: 0, right: 0 };
const assets = CHART_BAND_VARS["band-savings"];
const debt = CHART_BAND_VARS["band-debt"];

export function NetWorthPlot({
  points,
  from,
  asOf,
  height,
  hatch,
  compact,
}: {
  readonly points: PlotPoint[];
  readonly from: string;
  readonly asOf: string;
  readonly height: number;
  readonly hatch: number;
  readonly compact: boolean;
}) {
  const hydrated = useHydrated();
  const pattern = useId();
  const present = points.filter((point) => point.net !== null);
  const single = present.length === 1;
  return (
    <div aria-hidden="true" className="relative w-full" style={{ height }}>
      {!hydrated ? (
        <Skeleton aria-hidden="true" className="absolute inset-0" />
      ) : (
        <>
          {hatch > 0 && (
            <div
              data-slot="net-worth-hatch"
              className="absolute inset-y-0 left-0"
              style={{ width: hatch * 100 + "%", backgroundImage: "var(--hatch)" }}
            />
          )}
          {present.length > 0 && (
            <ComposedChart
              responsive
              width="100%"
              height={height}
              margin={margin}
              data={points}
              accessibilityLayer={false}
            >
              <XAxis
                hide
                type="number"
                dataKey="time"
                domain={[Date.parse(from), Date.parse(asOf)]}
              />
              <YAxis hide domain={compact ? ["dataMin", "dataMax"] : ["auto", "auto"]} />
              {!compact && <CartesianGrid vertical={false} stroke={CHART_FURNITURE.grid} />}
              {!compact && (
                <defs>
                  <pattern
                    id={pattern}
                    width="8"
                    height="8"
                    patternUnits="userSpaceOnUse"
                    patternTransform="rotate(45)"
                  >
                    <rect width="8" height="8" fill={debt} fillOpacity={0.35} />
                    <rect width="4" height="8" fill={CHART_FURNITURE.grid} />
                  </pattern>
                </defs>
              )}
              {!compact && (
                <Area
                  dataKey="assets"
                  baseValue={0}
                  stroke={assets}
                  fill={assets}
                  fillOpacity={0.28}
                  isAnimationActive={false}
                  dot={single}
                />
              )}
              {!compact && (
                <Area
                  dataKey="debt"
                  baseValue={0}
                  stroke={debt}
                  fill={`url(#${pattern})`}
                  fillOpacity={1}
                  isAnimationActive={false}
                  dot={single}
                />
              )}
              <Line
                dataKey="net"
                stroke={CHART_FURNITURE.foreground}
                strokeWidth={2}
                dot={single}
                isAnimationActive={false}
              />
            </ComposedChart>
          )}
        </>
      )}
    </div>
  );
}
