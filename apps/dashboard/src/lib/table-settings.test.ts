import { describe, expect, test } from "bun:test";
import {
  AMOUNT_COLUMN_MIN_WIDTH_PX,
  clampColumnWidth,
  MAX_COOKIE_BYTES,
  parseTableSettingsCookie,
  readTableSettings,
  sanitizeColumnOrder,
  serializeTableSettingsCookie,
  type TableColumnDefaults,
  updateTableSettingsStore,
} from "./table-settings";

const DEFAULTS: TableColumnDefaults = {
  order: ["select", "date", "description", "account", "category", "status", "amount", "actions"],
  minWidths: {
    select: 44,
    date: 112,
    description: 180,
    account: 120,
    category: 120,
    status: 120,
    amount: AMOUNT_COLUMN_MIN_WIDTH_PX,
    actions: 72,
  },
  defaultWidths: {
    select: 44,
    date: 120,
    description: 240,
    account: 160,
    category: 150,
    status: 136,
    amount: AMOUNT_COLUMN_MIN_WIDTH_PX,
    actions: 80,
  },
  nonHideableIds: new Set(["select", "date", "description", "actions"]),
  stickyIds: new Set(["select", "date", "description"]),
};

describe("table-settings persistence [control:table-settings]", () => {
  test("clamps column widths to each column minimum including the 168px amount floor", () => {
    expect(clampColumnWidth(90, AMOUNT_COLUMN_MIN_WIDTH_PX)).toBe(168);
    expect(clampColumnWidth(240, AMOUNT_COLUMN_MIN_WIDTH_PX)).toBe(240);
    expect(clampColumnWidth(9999, AMOUNT_COLUMN_MIN_WIDTH_PX)).toBe(720);
    expect(clampColumnWidth(Number.NaN, AMOUNT_COLUMN_MIN_WIDTH_PX)).toBe(168);
  });

  test("preserves sticky prefix order, drops unknown ids, and appends newly added columns", () => {
    const order = sanitizeColumnOrder(
      ["amount", "unknown", "date", "category", "account"],
      DEFAULTS.order,
      DEFAULTS.stickyIds,
    );
    expect(order).toEqual([
      "select",
      "date",
      "description",
      "amount",
      "category",
      "account",
      "status",
      "actions",
    ]);
  });

  test("round-trips visibility, clamped sizing, and order per tableId through the cookie", () => {
    const updated = updateTableSettingsStore({}, "demo-table", {
      visibility: { category: false, select: false },
      sizing: { amount: 120, account: 260 },
      order: [
        "select",
        "date",
        "description",
        "status",
        "account",
        "category",
        "amount",
        "actions",
      ],
    });
    const raw = serializeTableSettingsCookie(updated);
    expect(raw.length).toBeLessThanOrEqual(MAX_COOKIE_BYTES);

    const restored = readTableSettings(raw, "demo-table", DEFAULTS);
    expect(restored.visibility).toEqual({ category: false, select: true });
    expect(restored.sizing.amount).toBe(168);
    expect(restored.sizing.account).toBe(260);
    expect(restored.order).toEqual([
      "select",
      "date",
      "description",
      "status",
      "account",
      "category",
      "amount",
      "actions",
    ]);
  });

  test("ignores malformed cookies and bounds oversized stores under MAX_COOKIE_BYTES", () => {
    expect(parseTableSettingsCookie("not-valid-json%")).toEqual({});
    let store = {};
    for (let i = 0; i < 60; i += 1) {
      store = updateTableSettingsStore(store, `table-${i}`, {
        visibility: { account: false, category: false, status: true },
        sizing: { account: 220, category: 180, amount: 210 },
        order: [...DEFAULTS.order],
      });
    }
    const serialized = serializeTableSettingsCookie(store);
    expect(serialized.length).toBeLessThanOrEqual(MAX_COOKIE_BYTES);
    const parsed = parseTableSettingsCookie(serialized);
    expect(parsed["table-59"]).toBeDefined();
  });
});
