import type { Account } from "./door-types";
import { type AccountPlaceFiller, fillersOf, type PlaceOfOneAccount } from "./registry";

export function PlaceSlot({
  place,
  places,
  account,
}: {
  readonly place: PlaceOfOneAccount;
  readonly places: readonly AccountPlaceFiller[];
  readonly account: Account;
}) {
  return fillersOf(place, places).map(({ id, component: Filler }) => (
    <Filler key={id} account={account} />
  ));
}
