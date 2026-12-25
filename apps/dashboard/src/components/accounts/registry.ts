import type { ComponentType } from "react";

import type { Account } from "./door-types";

export type AccountPlace = "sparkline" | "last_synced" | "row_signal" | "sheet_section";

export interface AccountPlaceFiller {
  readonly place: AccountPlace;
  readonly id: string;
  readonly block: string;
  readonly component: ComponentType<{ readonly account: Account }>;
}

// Source: DS-163 (append-only, one section per lane; sparkline and last_synced take at most one row).
export const ACCOUNT_PLACES: readonly AccountPlaceFiller[] = [
  /* lane: spine */
  /* lane: A */
  /* lane: B */
  /* lane: C */
];

export const fillersOf = (
  place: AccountPlace,
  places: readonly AccountPlaceFiller[],
): readonly AccountPlaceFiller[] => places.filter((filler) => filler.place === place);
