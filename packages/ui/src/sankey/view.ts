import type { ReactElement } from "react";

import type { ChartDatum, DataTableTwinColumns } from "../charts/data-table-twin";
import { CHART_BAND_VARS } from "../charts/palette";
import { formatAmount } from "../components/amount";

interface FlowNode {
  readonly id: string;
  readonly column: "source" | "band" | "category" | "merchant";
  readonly amountMinor: number;
}

interface FlowLink {
  readonly source: string;
  readonly target: string;
  readonly transactionIds: readonly string[];
  readonly amountMinor: number;
}

export type SankeyPoint =
  | { readonly kind: "node"; readonly node: FlowNode }
  | { readonly kind: "link"; readonly link: FlowLink };

interface Description {
  readonly name: string;
  readonly band: keyof typeof CHART_BAND_VARS;
  readonly href: string;
  readonly share: string;
  readonly change: string;
}

export interface SankeyProps {
  readonly nodes: readonly FlowNode[];
  readonly links: readonly FlowLink[];
  readonly period: { readonly from: string; readonly to: string };
  readonly basis: "accrual" | "cash";
  readonly baseCurrency: ChartDatum["currency"];
  readonly locale: string;
  readonly mask: boolean;
  readonly partial: boolean;
  readonly coverage?: string;
  readonly unavailable?: boolean;
  readonly emptyAction?: ReactElement;
  readonly describe: (point: SankeyPoint) => Description;
  readonly onSelect: (point: SankeyPoint | null) => void;
  readonly words: {
    readonly summary: string;
    readonly maskedSummary: string;
    readonly masked: string;
    readonly basis: string;
    readonly source: string;
    readonly table: string;
    readonly columns: DataTableTwinColumns;
    readonly empty: string;
    readonly unavailable: string;
    readonly partial: string;
    readonly surplus: string;
    readonly drill: string;
    readonly drawer: string;
    readonly instructions: string;
  };
}

export function flowSeries(props: SankeyProps, masked: boolean) {
  const { nodes, links, period, baseCurrency: currency, locale, words } = props;
  function datum(point: SankeyPoint, id: string, amountMinor: number) {
    const { name, href, band, share, change } = props.describe(point);
    const amount = masked
      ? words.masked
      : formatAmount({ amountMinor, currency, locale, sign: "never" }).text;
    const action = point.kind === "node" ? words.drill : words.drawer;
    const surplus =
      (point.kind === "node" ? point.node.id : point.link.target) === "band:kept_in_accounts"
        ? words.surplus
        : "";
    const comparison = masked ? "" : [share, change].filter(Boolean).join(" · ");
    return {
      id,
      point,
      name,
      href,
      amountMinor,
      currency,
      date: period.to,
      source: words.source,
      basis: words.basis,
      color: CHART_BAND_VARS[band],
      amount,
      comparison,
      action,
      surplus,
      label: [name, amount, comparison, surplus, action].filter(Boolean).join(" · "),
    };
  }
  return [
    ...nodes.map((node) => datum({ kind: "node", node }, node.id, node.amountMinor)),
    ...links.map((link) =>
      datum({ kind: "link", link }, JSON.stringify([link.source, link.target]), link.amountMinor),
    ),
  ];
}

export type FlowDatum = ReturnType<typeof flowSeries>[number];

export function layoutData(series: readonly FlowDatum[]) {
  const nodes = series.filter((row) => row.point.kind === "node");
  const ids = new Map(nodes.map((node, index) => [node.id, index]));
  function indexOf(id: string) {
    const index = ids.get(id);
    if (index === undefined) throw new Error("Unknown Sankey node");
    return index;
  }
  const links = series.flatMap((row) => {
    if (row.point.kind !== "link") return [];
    const { source, target } = row.point.link;
    return [{ source: indexOf(source), target: indexOf(target), value: row.amountMinor, row }];
  });
  return { nodes: nodes.map((row) => ({ row })), links };
}

export function adjacentIds(active: FlowDatum, links: readonly FlowLink[]) {
  const { point } = active;
  const ids = new Set([active.id]);
  for (const link of point.kind === "link" ? [point.link] : links) {
    if (point.kind === "node" && link.source !== active.id && link.target !== active.id) continue;
    ids.add(link.source);
    ids.add(link.target);
    ids.add(JSON.stringify([link.source, link.target]));
  }
  return ids;
}

export function nextStop(key: string, current: number, count: number) {
  if (key === "ArrowRight" || key === "ArrowDown") return (current + 1) % count;
  if (key === "ArrowLeft" || key === "ArrowUp") return (current + count - 1) % count;
  return undefined;
}

export function canToggleMask(
  event: Pick<
    KeyboardEvent,
    "key" | "altKey" | "ctrlKey" | "metaKey" | "repeat" | "defaultPrevented" | "isComposing"
  >,
  target: Pick<Element, "closest"> | null,
  doc: Pick<Document, "querySelector">,
) {
  return (
    event.key === "m" &&
    !event.altKey &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.repeat &&
    !event.defaultPrevented &&
    !event.isComposing &&
    !target?.closest(
      'input,textarea,select,[contenteditable]:not([contenteditable="false"]),[role="textbox"],[role="searchbox"],[role="combobox"],dialog,[role="dialog"],[role="alertdialog"]',
    ) &&
    !doc.querySelector(
      'dialog[open],[role="dialog"]:not([hidden],[aria-hidden="true"]),[role="alertdialog"]:not([hidden],[aria-hidden="true"])',
    )
  );
}
