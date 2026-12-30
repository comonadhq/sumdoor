import type { ComponentType } from "react";

import type { Account } from "./door-types";
import { AccountSparkline } from "./net-worth-sparkline";
import { NetWorthHero } from "./net-worth-summary";

type AccountProps = { readonly account: Account };

interface AccountPlaceProps {
  readonly header: Record<never, never>;
  readonly sparkline: AccountProps;
  readonly last_synced: AccountProps;
  readonly row_signal: AccountProps;
  readonly sheet_section: AccountProps;
}

export type AccountPlace = keyof AccountPlaceProps;
export type PlaceOfOneAccount = Exclude<AccountPlace, "header">;

type FillerOf<P extends AccountPlace> = {
  readonly place: P;
  readonly id: string;
  readonly block: string;
  readonly component: ComponentType<AccountPlaceProps[P]>;
};

export type AccountPlaceFiller = { [P in AccountPlace]: FillerOf<P> }[AccountPlace];

// Source: DS-163 (append-only, one section per lane; header, sparkline and last_synced take at most one row).
export const ACCOUNT_PLACES: readonly AccountPlaceFiller[] = [
  /* lane: spine */
  /* lane: A */
  /* lane: B */
  /* lane: C */
  { place: "header", id: "net-worth", block: "B23", component: NetWorthHero },
  { place: "sparkline", id: "account-history", block: "B23", component: AccountSparkline },
];

export const fillersOf = <P extends AccountPlace>(
  place: P,
  places: readonly AccountPlaceFiller[],
): readonly Extract<AccountPlaceFiller, { readonly place: P }>[] =>
  places.filter(
    (filler): filler is Extract<AccountPlaceFiller, { readonly place: P }> =>
      filler.place === place,
  );
