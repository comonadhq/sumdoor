import type { Account } from "./door-types";
import { type AccountPlace, type AccountPlaceFiller, fillersOf } from "./registry";

export function PlaceSlot({
  place,
  places,
  account,
}: {
  readonly place: AccountPlace;
  readonly places: readonly AccountPlaceFiller[];
  readonly account: Account;
}) {
  return fillersOf(place, places).map(({ id, component: Filler }) => (
    <Filler key={id} account={account} />
  ));
}
