import { describe, expect, test } from "bun:test";

import { resolveHomeWidgets, WIDGET_PLACEHOLDERS, type WidgetDefinition } from "./registry";

const NET_WORTH: WidgetDefinition = {
  id: "net_worth",
  titleKey: "shell.home.widgets.netWorth",
  block: "B08",
  door: "reports.netWorth",
  input: {},
  render: () => "net worth figure",
  defaultSpan: 4,
  height: 280,
  defaultOn: true,
};

function slotShape({ id, block, defaultSpan, height, render }: WidgetDefinition) {
  return { id, block, defaultSpan, height, isPlaceholder: render === null };
}

describe("resolveHomeWidgets", () => {
  test("gives the four placeholders in DZ-74 order when no lane registers a widget", () => {
    expect(resolveHomeWidgets([]).map(slotShape)).toEqual([
      { id: "safe_to_spend", block: "B22", defaultSpan: 4, height: 180, isPlaceholder: true },
      { id: "upcoming_bills", block: "B20", defaultSpan: 8, height: 180, isPlaceholder: true },
      { id: "money_flow", block: "B15", defaultSpan: 8, height: 280, isPlaceholder: true },
      { id: "net_worth", block: "B23", defaultSpan: 4, height: 280, isPlaceholder: true },
    ]);
  });

  test("puts one registered widget in its own slot and keeps the other three placeholders", () => {
    expect(resolveHomeWidgets([NET_WORTH])).toEqual([
      ...WIDGET_PLACEHOLDERS.slice(0, 3),
      NET_WORTH,
    ]);
  });

  test("keeps DZ-74 order when the lanes register in another order", () => {
    const safeToSpend: WidgetDefinition = { ...NET_WORTH, id: "safe_to_spend", block: "B22" };

    expect(resolveHomeWidgets([NET_WORTH, safeToSpend]).map(slotShape)).toEqual([
      { id: "safe_to_spend", block: "B22", defaultSpan: 4, height: 280, isPlaceholder: false },
      { id: "upcoming_bills", block: "B20", defaultSpan: 8, height: 180, isPlaceholder: true },
      { id: "money_flow", block: "B15", defaultSpan: 8, height: 280, isPlaceholder: true },
      { id: "net_worth", block: "B08", defaultSpan: 4, height: 280, isPlaceholder: false },
    ]);
  });

  test("refuses two registered widgets with one id and names the id", () => {
    expect(() => resolveHomeWidgets([NET_WORTH, { ...NET_WORTH, block: "B23" }])).toThrow(
      new Error('Duplicate home widget id "net_worth"'),
    );
  });
});

test("one registration per report keeps the four defaults and exposes three optional cards", () => {
  const all = resolveHomeWidgets();
  expect(all.filter((row) => row.defaultOn).map((row) => [row.id, row.defaultSpan])).toEqual([
    ["safe_to_spend", 4],
    ["upcoming_bills", 8],
    ["money_flow", 8],
    ["net_worth", 4],
  ]);
  expect(all.filter((row) => !row.defaultOn).map((row) => row.id)).toEqual([
    "cash_flow",
    "spending_by_category",
    "month_on_month",
  ]);
  for (const widget of all.filter((row) => row.block === "B15")) {
    expect(widget.height).toBe(280);
    expect(widget.render).toBeFunction();
    expect(widget.door).toMatch(/^reports\./);
  }
});

test("[control:S3-HOME] B08 owns the single live 1Y Net worth Widget in its saved slot", () => {
  const live = resolveHomeWidgets().filter((row) => row.id === "net_worth");
  expect(live).toHaveLength(1);
  expect(live[0]).toMatchObject({
    block: "B08",
    defaultSpan: 4,
    height: 280,
    defaultOn: true,
    door: "reports.netWorth",
    input: { range: "1Y" },
  });
  expect(live[0]?.render).toBeFunction();
  expect(WIDGET_PLACEHOLDERS.find((row) => row.id === "net_worth")?.render).toBeNull();
});
