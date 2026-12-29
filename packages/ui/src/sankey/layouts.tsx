"use client";

import { sankey, sankeyLeft, sankeyLinkHorizontal } from "@visx/sankey";
import { AnimatePresence, motion, useIsPresent } from "motion/react";
import { type KeyboardEventHandler, useMemo } from "react";
import { Sankey as Fallback } from "recharts";

import { CHART_FURNITURE } from "../charts/palette";
import { focusRing } from "../lib/utils";
import { type FlowDatum, layoutData } from "./view";

export const GRAPH_HEIGHT = 200;
const NODE_WIDTH = 12;
const CROSSFADE_SECONDS = 0.2;

interface LayoutProps {
  readonly rows: readonly FlowDatum[];
  readonly width: number;
  readonly animate: boolean;
  readonly stop: string | undefined;
  readonly adjacent: ReadonlySet<string> | undefined;
  readonly onKeyDown: KeyboardEventHandler<HTMLAnchorElement>;
  readonly onBlur: () => void;
  readonly onHover: (id: string | undefined) => void;
  readonly onFocus: (id: string) => void;
  readonly onSelect: (row: FlowDatum) => void;
}

interface Shape {
  readonly row: FlowDatum;
  readonly d: string;
  readonly thickness?: number;
  readonly label?: { x: number; y: number; end: boolean };
}

function rectangle(
  row: FlowDatum,
  x: number,
  y: number,
  w: number,
  h: number,
  width: number,
): Shape {
  const end = x > width / 2;
  return {
    row,
    d: `M${x},${y}h${w}v${Math.max(0, h)}h${-w}Z`,
    label: h < 16 ? undefined : { x: end ? x - 5 : x + w + 5, y: y + h / 2, end },
  };
}

function Mark({
  shape,
  view,
  present = true,
  primary = false,
}: {
  shape: Shape;
  view: LayoutProps;
  present?: boolean;
  primary?: boolean;
}) {
  const { row, d, thickness, label } = shape;
  const dimmed = view.adjacent && !view.adjacent.has(row.id);
  const paint =
    thickness === undefined
      ? { fill: row.color }
      : { fill: "none", stroke: row.color, strokeOpacity: 0.36 };
  const geometry = { d, strokeWidth: thickness };
  const path =
    primary && view.animate ? (
      <motion.path
        {...paint}
        initial={false}
        animate={geometry}
        transition={{ duration: CROSSFADE_SECONDS }}
      />
    ) : (
      <path {...paint} {...geometry} />
    );
  if (!present) return path;
  return (
    <a
      className={focusRing}
      href={row.href}
      data-flow-id={row.id}
      data-flow-kind={row.point.kind}
      tabIndex={row.id === view.stop ? 0 : -1}
      aria-label={row.label}
      style={{ opacity: dimmed ? 0.25 : 1 }}
      onMouseEnter={() => view.onHover(row.id)}
      onMouseLeave={() => view.onHover(undefined)}
      onFocus={() => view.onFocus(row.id)}
      onBlur={view.onBlur}
      onKeyDown={view.onKeyDown}
      onClick={(event) => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        view.onSelect(row);
      }}
    >
      {path}
      {label && (
        <text
          x={label.x}
          y={label.y}
          textAnchor={label.end ? "end" : "start"}
          dominantBaseline="central"
          className="text-xs font-medium"
          fill={CHART_FURNITURE.foreground}
          stroke={CHART_FURNITURE.card}
          strokeWidth={4}
          strokeLinejoin="round"
          paintOrder="stroke"
        >
          {row.name}
        </text>
      )}
    </a>
  );
}

function padding(count: number) {
  return Math.min(18, GRAPH_HEIGHT / (2 * count));
}

function PrimaryLayer({ view }: { view: LayoutProps }) {
  const present = useIsPresent();
  const graph = useMemo(() => {
    const data = layoutData(view.rows);
    return sankey<{ row: FlowDatum }, { row: FlowDatum }>()
      .size([view.width, GRAPH_HEIGHT])
      .nodeWidth(NODE_WIDTH)
      .nodePadding(padding(data.nodes.length))
      .nodeAlign(sankeyLeft)
      .nodeSort(null)(data);
  }, [view.rows, view.width]);
  const createPath = sankeyLinkHorizontal<{ row: FlowDatum }, { row: FlowDatum }>();
  return (
    <motion.g
      aria-hidden={present ? undefined : true}
      pointerEvents={present ? undefined : "none"}
      initial={view.animate ? { opacity: 0 } : false}
      animate={{ opacity: 1 }}
      exit={{ opacity: 0 }}
      transition={{ duration: view.animate ? CROSSFADE_SECONDS : 0 }}
    >
      {graph.links.map((link) => (
        <Mark
          primary
          key={link.row.id}
          view={view}
          present={present}
          shape={{
            row: link.row,
            d: createPath(link) ?? "",
            thickness: Math.max(0, link.width ?? 0),
          }}
        />
      ))}
      {graph.nodes.map(({ row, x0 = 0, y0 = 0, x1 = 0, y1 = 0 }) => (
        <Mark
          primary
          key={row.id}
          view={view}
          present={present}
          shape={rectangle(row, x0, y0, x1 - x0, y1 - y0, view.width)}
        />
      ))}
    </motion.g>
  );
}

export function topology(rows: readonly FlowDatum[]) {
  return JSON.stringify(rows.map((row) => row.id).sort());
}

export function PrimaryLayout(view: LayoutProps) {
  if (!view.width) return null;
  return (
    <svg width={view.width} height={GRAPH_HEIGHT}>
      {view.animate ? (
        <AnimatePresence initial={false}>
          <PrimaryLayer key={topology(view.rows)} view={view} />
        </AnimatePresence>
      ) : (
        <PrimaryLayer view={view} />
      )}
    </svg>
  );
}

export function FallbackLayout(view: LayoutProps) {
  const data = useMemo(() => layoutData(view.rows), [view.rows]);
  const width = view.width || 320;
  function mark(shape: Shape) {
    return <Mark view={view} shape={shape} />;
  }
  return (
    <Fallback
      width={width}
      height={GRAPH_HEIGHT}
      data={data}
      align="left"
      sort={false}
      nodeWidth={NODE_WIDTH}
      nodePadding={padding(data.nodes.length)}
      margin={{ left: 0, right: 0, top: 0, bottom: 0 }}
      accessibilityLayer={false}
      node={({ index, x, y, width: w, height: h }) => {
        const item = data.nodes[index];
        if (!item) throw new Error("Unknown Sankey node");
        return mark(rectangle(item.row, x, y, w, h, width));
      }}
      link={({
        index,
        sourceX,
        sourceY,
        targetX,
        targetY,
        sourceControlX,
        targetControlX,
        linkWidth,
      }) => {
        const item = data.links[index];
        if (!item) throw new Error("Unknown Sankey link");
        return mark({
          row: item.row,
          d: `M${sourceX},${sourceY}C${sourceControlX},${sourceY} ${targetControlX},${targetY} ${targetX},${targetY}`,
          thickness: Math.max(0, linkWidth),
        });
      }}
    />
  );
}
