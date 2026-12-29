"use client";

import { useEffect, useMemo, useRef, useState } from "react";

import { ChartShell } from "../charts/chart-shell";
import { EmptyState } from "../components/empty-state";
import { StatusChip } from "../components/status-chip";
import { FallbackLayout, GRAPH_HEIGHT, PrimaryLayout } from "./layouts";
import { adjacentIds, canToggleMask, flowSeries, nextStop, type SankeyProps } from "./view";

export type { SankeyPoint, SankeyProps } from "./view";

function useMask(forced: boolean) {
  const [hidden, setHidden] = useState(false);
  useEffect(() => {
    function handle(event: KeyboardEvent) {
      if (
        !forced &&
        canToggleMask(event, event.target instanceof Element ? event.target : null, document)
      )
        setHidden((value) => !value);
    }
    window.addEventListener("keydown", handle);
    return () => window.removeEventListener("keydown", handle);
  }, [forced]);
  return forced || hidden;
}

function Chart({ report, layout: Layout }: { report: SankeyProps; layout: typeof PrimaryLayout }) {
  const { words, partial, coverage, unavailable, onSelect } = report;
  const masked = useMask(report.mask);
  const [width, setWidth] = useState(0);
  const [cursor, setCursor] = useState<string>();
  const [activeId, setActive] = useState<string>();
  const [hover, setHover] = useState<string>();
  const canvas = useRef<HTMLDivElement>(null);
  const empty = unavailable || report.nodes.length === 0;
  useEffect(() => {
    const element = canvas.current;
    if (!element) return;
    const resize = new ResizeObserver(() => {
      setWidth(element.clientWidth);
    });
    resize.observe(element);
    return () => resize.disconnect();
  }, [empty]);
  const series = useMemo(() => flowSeries(report, masked), [report, masked]);
  if (empty) {
    const title = unavailable ? words.unavailable : words.empty;
    return report.emptyAction ? (
      <EmptyState
        variant={unavailable ? "no_data" : "none_yet"}
        title={title}
        body={coverage}
        action={report.emptyAction}
      />
    ) : (
      <div className="space-y-2 rounded-md border border-border p-4">
        <p>{title}</p>
        {coverage && <p>{coverage}</p>}
      </div>
    );
  }
  const active = series.find((row) => row.id === (hover ?? activeId));
  const cursorIndex = series.findIndex((row) => row.id === cursor);
  const current = Math.max(cursorIndex, 0);
  return (
    <div className="space-y-3">
      {partial && (
        <div className="flex items-center gap-2 text-sm">
          <StatusChip variant="warning" word={words.partial} />
          {coverage}
        </div>
      )}
      <ChartShell
        series={series}
        heightPx={GRAPH_HEIGHT + 104}
        summary={masked ? words.maskedSummary : words.summary}
        locale={report.locale}
        signedLabel={({ amount }) => amount}
        sign="never"
        mask={masked}
        maskedLabel={words.masked}
        compactTwin
        twinHeading={words.table}
        twinColumns={words.columns}
      >
        {(rows, { isAnimationActive }) => (
          <div ref={canvas} className="space-y-3">
            <Layout
              onBlur={() => setActive(undefined)}
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  setActive(undefined);
                  setHover(undefined);
                  onSelect(null);
                  return;
                }
                const next = nextStop(event.key, current, rows.length);
                if (next === undefined) return;
                event.preventDefault();
                const id = rows[next]?.id;
                if (id !== undefined)
                  canvas.current
                    ?.querySelector<SVGAElement>(`a[data-flow-id="${CSS.escape(id)}"]`)
                    ?.focus();
              }}
              rows={rows}
              width={width}
              animate={isAnimationActive}
              stop={rows[current]?.id}
              adjacent={active ? adjacentIds(active, report.links) : undefined}
              onHover={setHover}
              onFocus={(id) => {
                setCursor(id);
                setActive(id);
                setHover(undefined);
              }}
              onSelect={(row) => {
                setActive(row.id);
                onSelect(row.point);
              }}
            />
            <div
              className="space-y-1 border-t border-border pt-2 text-xs"
              data-slot="sankey-tooltip"
            >
              {active ? (
                <>
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="truncate font-medium">{active.name}</span>
                    <span className="font-mono tabular-nums">{active.amount}</span>
                  </div>
                  {active.comparison && (
                    <div className="font-mono tabular-nums">{active.comparison}</div>
                  )}
                  <div className="text-muted-foreground">
                    {active.surplus} {active.action}
                  </div>
                </>
              ) : (
                <p className="text-muted-foreground">{words.instructions}</p>
              )}
            </div>
          </div>
        )}
      </ChartShell>
    </div>
  );
}

export function Sankey(props: SankeyProps) {
  return <Chart report={props} layout={PrimaryLayout} />;
}

export function RechartsSankey(props: SankeyProps) {
  return <Chart report={props} layout={FallbackLayout} />;
}
