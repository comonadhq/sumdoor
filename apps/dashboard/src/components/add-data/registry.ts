import { createElement, type ReactNode } from "react";

import { AddByHandOption } from "../accounts/add-by-hand-option";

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
  {
    id: "import_csv",
    block: "B11",
    title: "imports.title",
    render: (() => {
      let option: ReactNode;
      return () =>
        (option ??= import("../import/import-option").then(({ ImportOption }) =>
          createElement(ImportOption),
        ));
    })(),
  },
  /* lane: C */
  {
    id: "csv_availability",
    block: "B09",
    title: "ledger.empty.transactions.action",
    render: (() => {
      let option: ReactNode;
      return () =>
        (option ??= import("../get-started/csv-option").then(({ CsvOption }) =>
          createElement(CsvOption),
        ));
    })(),
  },
  /* lane: spine */
];
