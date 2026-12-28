import type { MessageKey } from "@sumdoor/i18n";
import type { ComponentType } from "react";

import type { TransactionsQuery } from "../../lib/search-params/transactions";
import { TransactionsEmptyView } from "../empty/empty-view";
import { ExportAction, ExportSelectionAction } from "../export/start-dialog";
/* lane: C */
import { MerchantLogo, MerchantSection } from "../merchants/merchant-section";
import type { Transaction, TransactionDetail } from "./door-types";
/* lane: A */
import { SplitEditor } from "./split-editor";
import { TransactionFiles } from "./transaction-files";

export const EMPTY_KEYS = {
  sentenceKey: "ledger.empty.transactions.sentence",
  actionKey: "ledger.empty.transactions.action",
} as const satisfies Record<string, MessageKey>;

type TransactionProps = { readonly transaction: Transaction };

export type FilterPlaceProps = {
  readonly query: TransactionsQuery;
  readonly searchText: string;
};

export type BulkActionPlaceProps = {
  readonly rows: readonly Transaction[];
  readonly ids: readonly string[];
  readonly disabled: boolean;
  readonly overCeiling: boolean;
  readonly onClearSelection: () => void;
};

interface PlaceContracts {
  readonly view: {
    readonly after: "list";
    readonly props: { readonly query: TransactionsQuery };
  };
  readonly name_cell: {
    readonly after: "logo" | "nice_name";
    readonly props: TransactionProps;
  };
  readonly row_signal: {
    readonly after: "status_badge" | "synthetic_glyph";
    readonly props: TransactionProps;
  };
  readonly empty: {
    readonly after: "no_data";
    readonly props: typeof EMPTY_KEYS;
  };
  readonly filter_chip: {
    readonly after:
      | "account"
      | "currency"
      | "flow_type"
      | "kind"
      | "status"
      | "tag"
      | "synthetic"
      | "import_batch"
      | "period";
    readonly props: FilterPlaceProps;
  };
  readonly list_action: {
    readonly after: "filters";
    readonly props: FilterPlaceProps;
  };
  readonly sheet_section: {
    readonly after: "amount" | "category" | "flow_type" | "tags" | "notes";
    readonly props: { readonly transaction: TransactionDetail };
  };
  readonly bulk_action: {
    readonly after: "category" | "tags" | "exclude" | "delete";
    readonly props: BulkActionPlaceProps;
  };
}

export type TransactionPlace = keyof PlaceContracts;

type RowOf<P extends TransactionPlace> = {
  readonly id: string;
  readonly block: string;
  readonly place: P;
  readonly after: PlaceContracts[P]["after"];
  readonly component: ComponentType<PlaceContracts[P]["props"]>;
} & (P extends "view" ? { readonly titleKey: MessageKey } : unknown);

export type TransactionPlaceRow = { [P in TransactionPlace]: RowOf<P> }[TransactionPlace];

// Source: DS-163 (append-only, one section per lane; the id of a view row is its ?view= value).
export const TRANSACTION_PLACES: readonly TransactionPlaceRow[] = [
  /* lane: spine */
  /* lane: A */
  { id: "splits", block: "B09", place: "sheet_section", after: "category", component: SplitEditor },
  {
    id: "attachments",
    block: "B09",
    place: "sheet_section",
    after: "notes",
    component: TransactionFiles,
  },
  /* lane: B */
  /* lane: C */
  { id: "merchant_logo", block: "B18", place: "name_cell", after: "logo", component: MerchantLogo },
  {
    id: "merchant",
    block: "B18",
    place: "sheet_section",
    after: "amount",
    component: MerchantSection,
  },
  {
    id: "transactions_empty",
    block: "B09",
    place: "empty",
    after: "no_data",
    component: TransactionsEmptyView,
  },
  {
    id: "export",
    block: "B09",
    place: "list_action",
    after: "filters",
    component: ExportAction,
  },
  {
    id: "export_selection",
    block: "B09",
    place: "bulk_action",
    after: "delete",
    component: ExportSelectionAction,
  },
];

export const rowsAt = <P extends TransactionPlace>(
  place: P,
  places: readonly TransactionPlaceRow[],
): readonly Extract<TransactionPlaceRow, { readonly place: P }>[] =>
  places.filter(
    (row): row is Extract<TransactionPlaceRow, { readonly place: P }> => row.place === place,
  );
