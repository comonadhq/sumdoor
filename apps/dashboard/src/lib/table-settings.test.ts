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

  test("bounds a single oversized 65-column table under MAX_COOKIE_BYTES and keeps MRU tables on update", () => {
    const visibility: Record<string, boolean> = {};
    const sizing: Record<string, number> = {};
    const order: string[] = [];
    for (let i = 0; i < 65; i += 1) {
      const col = `column-${i}`;
      visibility[col] = i % 2 === 0;
      sizing[col] = 180 + i;
      order.push(col);
    }
    const oversized = updateTableSettingsStore({}, "wide-table", { visibility, sizing, order });
    const serializedWide = serializeTableSettingsCookie(oversized);
    expect(serializedWide.length).toBeLessThanOrEqual(MAX_COOKIE_BYTES);

    let lruStore = {};
    for (let i = 0; i < 40; i += 1) {
      lruStore = updateTableSettingsStore(lruStore, `table-${i}`, {
        visibility: { account: false },
        sizing: { account: 210, amount: 200 },
        order: [...DEFAULTS.order],
      });
    }
    lruStore = updateTableSettingsStore(lruStore, "table-0", {
      visibility: { category: false },
      sizing: { account: 280, amount: 220 },
      order: [...DEFAULTS.order],
    });
    const lruSerialized = serializeTableSettingsCookie(lruStore);
    expect(lruSerialized.length).toBeLessThanOrEqual(MAX_COOKIE_BYTES);
    const lruParsed = parseTableSettingsCookie(lruSerialized);
    expect(lruParsed["table-0"]?.sizing.account).toBe(280);
  });

  test("parses already-decoded JSON cookies with percent characters and enforces 168px amount floor by default", () => {
    const rawDecoded = JSON.stringify({
      "table%1": { visibility: { notes: false }, sizing: { amount: 90 }, order: [] },
    });
    const restored = readTableSettings(rawDecoded, "table%1", {
      order: ["amount", "notes"],
      minWidths: {},
      defaultWidths: { amount: 120, notes: 180 },
    });
    expect(restored.sizing.amount).toBe(AMOUNT_COLUMN_MIN_WIDTH_PX);
    expect(restored.visibility.notes).toBe(false);
    expect(readTableSettings(rawDecoded, "toString", DEFAULTS).sizing.amount).toBe(
      AMOUNT_COLUMN_MIN_WIDTH_PX,
    );
  });
});
