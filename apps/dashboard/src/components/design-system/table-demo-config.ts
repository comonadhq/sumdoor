import { AMOUNT_COLUMN_MIN_WIDTH_PX, type TableColumnDefaults } from "../../lib/table-settings";

export const DESIGN_SYSTEM_TABLE_ID = "design-system-demo";
export const DEMO_ROW_COUNT = 10_000;

export const DEMO_TABLE_DEFAULTS: TableColumnDefaults = {
  order: [
    "select",
    "date",
    "description",
    "account",
    "category",
    "status",
    "amount",
    "notes",
    "actions",
  ],
  minWidths: {
    select: 44,
    date: 116,
    description: 180,
    account: 132,
    category: 132,
    status: 132,
    amount: AMOUNT_COLUMN_MIN_WIDTH_PX,
    notes: 180,
    actions: 88,
  },
  defaultWidths: {
    select: 44,
    date: 124,
    description: 220,
    account: 168,
    category: 160,
    status: 140,
    amount: AMOUNT_COLUMN_MIN_WIDTH_PX,
    notes: 240,
    actions: 96,
  },
  nonHideableIds: new Set(["select", "date", "description", "actions"]),
  stickyIds: new Set(["select", "date", "description"]),
};
