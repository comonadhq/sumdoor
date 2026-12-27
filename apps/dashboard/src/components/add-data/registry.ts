import { createElement, type ReactNode } from "react";

import { AddByHandOption } from "../accounts/add-by-hand-option";
import { CsvOption } from "../get-started/csv-option";

export interface AddDataOption {
  readonly id: string;
  readonly block: string;
  readonly title: string;
  readonly render: () => ReactNode;
}

// Source: B06 Settings + onboarding contract (append-only, one section per lane, no placeholders).
export const ADD_DATA_OPTIONS: readonly AddDataOption[] = [
  /* lane: A */
  {
    id: "account_by_hand",
    block: "B08",
    title: "ledger.addData.byHandAction",
    render: () => createElement(AddByHandOption),
  },
  /* lane: B */
  /* lane: C */
  {
    id: "csv_availability",
    block: "B09",
    title: "ledger.empty.transactions.action",
    render: () => (CSV_IMPORT_AVAILABLE ? null : createElement(CsvOption)),
  },
  /* lane: spine */
];

export const CSV_IMPORT_AVAILABLE = ADD_DATA_OPTIONS.some((option) => option.block === "B11");
