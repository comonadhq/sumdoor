import type { Transaction } from "./door-types";
import { rowsAt, type TransactionPlaceRow } from "./registry";

type CellPlace = Extract<TransactionPlaceRow, { readonly place: "name_cell" | "row_signal" }>;

export function PlaceSlot<P extends CellPlace["place"]>({
  place,
  after,
  places,
  transaction,
}: {
  readonly place: P;
  readonly after: Extract<CellPlace, { readonly place: P }>["after"];
  readonly places: readonly TransactionPlaceRow[];
  readonly transaction: Transaction;
}) {
  return rowsAt<CellPlace["place"]>(place, places)
    .filter((row) => row.after === after)
    .map(({ id, component: Row }) => <Row key={id} transaction={transaction} />);
}
