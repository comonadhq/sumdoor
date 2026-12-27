import { AMOUNT_COLUMN_MIN_WIDTH_PX, type TableColumnDefaults } from "../../lib/table-settings";

export const TRANSACTIONS_TABLE_ID = "transactions";

export const TRANSACTIONS_TABLE_DEFAULTS: TableColumnDefaults = {
  order: ["select", "date", "name", "amount", "base_amount", "account", "category", "status"],
  minWidths: {
    select: 44,
    date: 108,
    name: 180,
    amount: AMOUNT_COLUMN_MIN_WIDTH_PX,
    base_amount: AMOUNT_COLUMN_MIN_WIDTH_PX,
    account: 120,
    category: 148,
    status: 104,
  },
  defaultWidths: {
    select: 44,
    date: 116,
    name: 220,
    amount: AMOUNT_COLUMN_MIN_WIDTH_PX,
    base_amount: AMOUNT_COLUMN_MIN_WIDTH_PX,
    account: 136,
    category: 176,
    status: 112,
  },
  nonHideableIds: new Set(["select", "date", "name", "amount"]),
  stickyIds: new Set(["select", "date", "name"]),
};

export const PREVIEW_TABLE_ID = "transactions-preview";

export const PREVIEW_TABLE_DEFAULTS: TableColumnDefaults = {
  order: ["date", "name", "amount", "original_amount", "counterparty"],
  minWidths: {
    date: 108,
    name: 200,
    amount: AMOUNT_COLUMN_MIN_WIDTH_PX,
    original_amount: AMOUNT_COLUMN_MIN_WIDTH_PX,
    counterparty: 144,
  },
  defaultWidths: {
    date: 116,
    name: 300,
    amount: AMOUNT_COLUMN_MIN_WIDTH_PX,
    original_amount: 176,
    counterparty: 208,
  },
  nonHideableIds: new Set(["date", "name", "amount"]),
  stickyIds: new Set(["date", "name"]),
};
