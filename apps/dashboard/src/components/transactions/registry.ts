import type { MessageKey } from "@sumdoor/i18n";
import type { ComponentType } from "react";

import type { TransactionsQuery } from "../../lib/search-params/transactions";
import { REVIEW_VIEW } from "../../lib/search-params/transactions";
import { TransactionsEmptyView } from "../empty/empty-view";
import { ExportAction, ExportSelectionAction } from "../export/start-dialog";
/* lane: C */
import { MerchantLogo, MerchantSection } from "../merchants/merchant-section";
/* lane: A */
import { SimilarAction } from "../rules/similar-action";
import type { Transaction, TransactionDetail } from "./door-types";
import { ReviewQueue } from "./review-queue";
import { CategoryChip, type SetTransactionsParams, TransferChip } from "./search-filter";
import { SplitEditor } from "./split-editor";
import { TransactionFiles } from "./transaction-files";
import { TransferBulk, TransferSection, TransferSignal } from "./transfer-actions";

export const EMPTY_KEYS = {
  sentenceKey: "ledger.empty.transactions.sentence",
  actionKey: "ledger.empty.transactions.action",
} as const satisfies Record<string, MessageKey>;

type TransactionProps = { readonly transaction: Transaction };

export type FilterPlaceProps = {
  readonly query: TransactionsQuery;
  readonly searchText: string;
  readonly onUpdate: SetTransactionsParams;
};
export type ListActionProps = Pick<FilterPlaceProps, "query" | "searchText">;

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
    readonly props: ListActionProps;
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
  {
    id: "category_filter",
    block: "B15",
    place: "filter_chip",
    after: "flow_type",
    component: CategoryChip,
  },
  { id: "splits", block: "B09", place: "sheet_section", after: "category", component: SplitEditor },
  {
    id: "attachments",
    block: "B09",
    place: "sheet_section",
    after: "notes",
    component: TransactionFiles,
  },
  {
    id: "transfer",
    block: "B14",
    place: "row_signal",
    after: "synthetic_glyph",
    component: TransferSignal,
  },
  {
    id: "transfer_filter",
    block: "B14",
    place: "filter_chip",
    after: "synthetic",
    component: TransferChip,
  },
  {
    id: "transfer_link",
    block: "B14",
    place: "sheet_section",
    after: "amount",
    component: TransferSection,
  },
  {
    id: "similar",
    block: "B14",
    place: "sheet_section",
    after: "amount",
    component: SimilarAction,
  },
  {
    id: "transfer_actions",
    block: "B14",
    place: "bulk_action",
    after: "tags",
    component: TransferBulk,
  },
  /* lane: B */
  {
    id: REVIEW_VIEW,
    block: "B21",
    place: "view",
    after: "list",
    component: ReviewQueue,
    titleKey: "ledger.review.title",
  },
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
