import { AMOUNT_COLUMN_MIN_WIDTH_PX, type TableColumnDefaults } from "../../lib/table-settings";
import { ACCOUNT_PLACES, type AccountPlace, type AccountPlaceFiller, fillersOf } from "./registry";

export const ACCOUNTS_TABLE_ID = "accounts";

const ROW_PLACES = [
  "sparkline",
  "last_synced",
  "row_signal",
] as const satisfies readonly AccountPlace[];
export type RowPlace = (typeof ROW_PLACES)[number];

export const filledRowPlaces = (places: readonly AccountPlaceFiller[]): readonly RowPlace[] =>
  ROW_PLACES.filter((place) => fillersOf(place, places).length > 0);

export function accountsTableDefaults(places: readonly AccountPlaceFiller[]): TableColumnDefaults {
  const filled = filledRowPlaces(places);
  const widthsOf = (width: number) => Object.fromEntries(filled.map((place) => [place, width]));
  return {
    order: ["name", "amount", "kind", "classification", "status", ...filled],
    minWidths: {
      name: 160,
      amount: AMOUNT_COLUMN_MIN_WIDTH_PX,
      kind: 120,
      classification: 96,
      status: 104,
      ...widthsOf(96),
    },
    defaultWidths: {
      name: 188,
      amount: AMOUNT_COLUMN_MIN_WIDTH_PX,
      kind: 300,
      classification: 220,
      status: 226,
      ...widthsOf(132),
    },
    nonHideableIds: new Set(["name", "amount"]),
    stickyIds: new Set(["name"]),
  };
}

export const ACCOUNTS_TABLE_DEFAULTS = accountsTableDefaults(ACCOUNT_PLACES);
