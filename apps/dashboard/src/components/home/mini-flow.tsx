"use client";

import { CHART_BAND_VARS } from "@sumdoor/ui/charts/palette";
import { Skeleton } from "@sumdoor/ui/components/skeleton";

import type { Graph } from "../../lib/search-params/flow";
import { bands } from "../reports/flow-nodes";

export function flowColour(id: string) {
  return CHART_BAND_VARS[bands[id.split(":")[1] ?? ""] ?? "band-income"];
}

type Node = Graph["nodes"][number];

function chartLayout(graph: Graph, total: number) {
  const left = graph.nodes.filter((node) => node.column === "source");
  const right = graph.nodes.filter((node) => node.column === "band");
  const gaps = Math.max(left.length, right.length) - 1;
  const gap = Math.min(10, 40 / Math.max(gaps, 1));
  const scale = (100 - gap * gaps) / total;
  function column(nodes: Node[]) {
    let y = ((gaps + 1 - nodes.length) * gap) / 2;
    return nodes.map((node) => {
      const position = { ...node, y, height: node.amountMinor * scale };
      y += position.height + gap;
      return position;
    });
  }
  const sources = column(left);
  const sinks = column(right);
  const offsets = new Map([...sources, ...sinks].map((node) => [node.id, node.y]));
  const links = graph.links.flatMap(({ source, target, amountMinor }) => {
    const start = offsets.get(source),
      end = offsets.get(target);
    if (start === undefined || end === undefined) return [];
    const height = amountMinor * scale;
    offsets.set(source, start + height);
    offsets.set(target, end + height);
    return [{ source, target, start, end, height }];
  });
  return { sources, sinks, links };
}

export function MiniFlow({ graph, hydrated }: { graph: Graph; hydrated: boolean }) {
  const total = graph.summary?.sourcesMinor;
  if (!total) return null;
  if (!hydrated) return <Skeleton aria-hidden className="h-6 w-full md:h-24" />;
  const { sources, sinks, links } = chartLayout(graph, total);
  return (
    <>
      <svg
        data-slot="mini-flow"
        className="hidden h-24 w-full md:block"
        aria-hidden
        viewBox="0 0 240 100"
        preserveAspectRatio="none"
      >
        {links.map(({ source, target, start, end, height }) => (
          <path
            key={source + target}
            fill={flowColour(target)}
            fillOpacity={0.35}
            d={`M8 ${start} C120 ${start} 120 ${end} 232 ${end} v${height} C120 ${end + height} 120 ${start + height} 8 ${start + height} Z`}
          />
        ))}
        {[...sources, ...sinks].map((node) => (
          <rect
            key={node.id}
            data-node={node.id}
            data-minor={node.amountMinor}
            fill={flowColour(node.id)}
            x={node.column === "source" ? 0 : 232}
            y={node.y}
            width={8}
            height={node.height}
          />
        ))}
      </svg>
      <div data-slot="band-bar" aria-hidden className="flex h-6 gap-[2px] bg-card md:hidden">
        {sinks.map((node) => (
          <span
            key={node.id}
            data-node={node.id}
            data-minor={node.amountMinor}
            style={{ flex: node.amountMinor, backgroundColor: flowColour(node.id) }}
          />
        ))}
      </div>
    </>
  );
}
