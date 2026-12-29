import type { MessageKey } from "@sumdoor/i18n";
import type { ReactNode } from "react";

import type { HomePeriod } from "../../lib/home-layout";

export type ReportWidgetId = "money_flow" | "cash_flow" | "spending_by_category" | "month_on_month";
export type WidgetId = "safe_to_spend" | "upcoming_bills" | ReportWidgetId | "net_worth";

export type WidgetSpan = 4 | 8 | 12;

export interface WidgetDefinition {
  readonly id: WidgetId;
  readonly titleKey: MessageKey;
  readonly block: string;
  readonly door: string | null;
  readonly input: Readonly<Record<string, unknown>> | null;
  readonly render: ((period?: HomePeriod, hidden?: boolean) => ReactNode) | null;
  readonly defaultSpan: WidgetSpan;
  readonly height: number;
  readonly defaultOn: boolean;
}

// Source: B06 Chat-first home contract (DZ-74 order, spans 4/8/8/4).
export const WIDGET_PLACEHOLDERS: readonly WidgetDefinition[] = [
  {
    id: "safe_to_spend",
    titleKey: "shell.home.widgets.safeToSpend",
    block: "B22",
    door: null,
    input: null,
    render: null,
    defaultSpan: 4,
    height: 180,
    defaultOn: true,
  },
  {
    id: "upcoming_bills",
    titleKey: "shell.home.widgets.upcomingBills",
    block: "B20",
    door: null,
    input: null,
    render: null,
    defaultSpan: 8,
    height: 180,
    defaultOn: true,
  },
  {
    id: "money_flow",
    titleKey: "shell.home.widgets.moneyFlow",
    block: "B15",
    door: null,
    input: null,
    render: null,
    defaultSpan: 8,
    height: 280,
    defaultOn: true,
  },
  {
    id: "net_worth",
    titleKey: "shell.home.widgets.netWorth",
    block: "B23",
    door: null,
    input: null,
    render: null,
    defaultSpan: 4,
    height: 280,
    defaultOn: true,
  },
];

function reportWidget(id: ReportWidgetId, titleKey: MessageKey, door: string): WidgetDefinition {
  return {
    id,
    titleKey,
    block: "B15",
    door,
    input: {},
    render: (period, hidden) =>
      import("../home/render").then(({ renderReport }) => renderReport(id, period, hidden)),
    defaultSpan: id === "money_flow" ? 8 : 4,
    height: 280,
    defaultOn: id === "money_flow",
  };
}

// Source: DS-163 (append-only, a Spine section and one section per lane).
export const WIDGET_REGISTRY: readonly WidgetDefinition[] = [
  /* lane: spine */
  /* lane: A */
  reportWidget("money_flow", "shell.home.widgets.moneyFlow", "reports.sankey"),
  reportWidget("cash_flow", "reports.home.cashFlow", "reports.cashFlow"),
  reportWidget("spending_by_category", "reports.home.spending", "reports.spendingByCategory"),
  reportWidget("month_on_month", "reports.home.comparison", "reports.cashFlow"),
  {
    id: "net_worth",
    titleKey: "shell.home.widgets.netWorth",
    block: "B08",
    door: "reports.netWorth",
    input: { range: "1Y" },
    render: () =>
      import("../accounts/net-worth-widget").then(({ renderNetWorthWidget }) =>
        renderNetWorthWidget(),
      ),
    defaultSpan: 4,
    height: 280,
    defaultOn: true,
  },
  /* lane: B */
  /* lane: C */
];

// Conditional Widgets own their heading and disappear with their content (DZ-77).
export const CONDITIONAL_WIDGETS = [
  /* lane: C */
  {
    id: "get_started",
    titleKey: "onboarding.checklist.title",
    block: "B09",
    door: "onboarding.get",
    input: {},
    render: () => import("../get-started/render").then(({ renderChecklist }) => renderChecklist()),
    defaultSpan: 12,
    height: 180,
    defaultOn: true,
  },
] as const satisfies readonly (Omit<WidgetDefinition, "id"> & { readonly id: string })[];

export function resolveHomeWidgets(
  registered: readonly WidgetDefinition[] = WIDGET_REGISTRY,
): readonly WidgetDefinition[] {
  const registeredById = new Map<WidgetId, WidgetDefinition>();
  for (const widget of registered) {
    if (registeredById.has(widget.id)) {
      throw new Error(`Duplicate home widget id "${widget.id}"`);
    }
    registeredById.set(widget.id, widget);
  }
  const slots = WIDGET_PLACEHOLDERS.map(
    (placeholder) => registeredById.get(placeholder.id) ?? placeholder,
  );
  return [...slots, ...registered.filter((widget) => !slots.some((slot) => slot.id === widget.id))];
}
