"use client";

import { Checkbox } from "@sumdoor/ui/components/checkbox";
import { cn } from "@sumdoor/ui/lib/utils";
import type { ColumnDef, OnChangeFn, RowSelectionState } from "@tanstack/react-table";
import { useTranslations } from "next-intl";
import {
  type Dispatch,
  type ReactElement,
  type ReactNode,
  type RefObject,
  type SetStateAction,
  type UIEvent,
  useCallback,
  useMemo,
  useState,
} from "react";

import {
  sanitizeTableSettings,
  type TableColumnDefaults,
  type TableColumnSettings,
} from "../../lib/table-settings";
import type { MoneyFormat } from "../accounts/use-money-format";
import { DATA_TABLE_ROW_HEIGHT_PX, DataTable, type DataTableBulkAction } from "../tables/core";
import { type DetachedBulkAlert, MobileBulkBar, useTransactionsBulkBar } from "./bulk-bar";
import { CardList } from "./card-list";
import {
  AbsentWord,
  CategoryCell,
  type ColumnDigits,
  ColumnDigitsContext,
  DateText,
  digitsAfterUnits,
  NameCell,
  NameText,
  RowMoney,
  SignalsCell,
  SignedMoney,
} from "./cells";
import type { Transaction, TransactionFigure } from "./door-types";
import type { TransactionPlaceRow } from "./registry";
import {
  PREVIEW_TABLE_DEFAULTS,
  PREVIEW_TABLE_ID,
  TRANSACTIONS_TABLE_DEFAULTS,
  TRANSACTIONS_TABLE_ID,
} from "./transactions-table-config";

const VIEWPORT_HEIGHT_PX = 640;
const ROWS_BEFORE_END = 10;

export type PreviewRow = {
  readonly line: number;
  readonly bookedDate: string;
  readonly description: string;
  readonly counterparty: string | null;
  readonly amountMinor: number;
  readonly currency: string;
} & (
  | { readonly originalAmountMinor: number; readonly originalCurrency: string }
  | { readonly originalAmountMinor?: undefined; readonly originalCurrency?: undefined }
);

type ListProps = {
  readonly mode: "list";
  readonly rows: readonly Transaction[];
  readonly format: MoneyFormat | null;
  readonly loading: boolean;
  readonly initialSettings: TableColumnSettings;
  readonly places: readonly TransactionPlaceRow[];
  readonly onNearEnd: () => void;
  readonly selectionScope?: string;
  readonly selectionDisabled?: boolean;
  readonly initialSelection?: RowSelectionState;
  readonly selectionState?: ScopedSelectionState;
  readonly onSelectionStateChange?: Dispatch<SetStateAction<ScopedSelectionState>>;
  readonly onDetachedAlert: (alert: DetachedBulkAlert | null) => void;
  readonly fallbackFocusRef?: RefObject<HTMLElement | null>;
};

export type ScopedSelectionState = {
  readonly scope: string;
  readonly selection: RowSelectionState;
  readonly userSelectionGeneration: number;
};

export function reconcileSelectionState(
  state: ScopedSelectionState,
  nextScope: string,
): ScopedSelectionState {
  if (state.scope === nextScope) return state;
  return {
    scope: nextScope,
    selection: {},
    userSelectionGeneration: state.userSelectionGeneration + 1,
  };
}

type PreviewProps = {
  readonly mode: "preview";
  readonly rows: readonly PreviewRow[];
  readonly format: MoneyFormat;
};

export function TransactionsTable(props: ListProps | PreviewProps) {
  return props.mode === "list" ? <ListTable {...props} /> : <PreviewTable {...props} />;
}

function TableAndCards<TRow>({
  tableId,
  rows,
  columns,
  defaults,
  initialSettings,
  loading,
  getRowId,
  renderCard,
  digits,
  onNearEnd,
  enableRowSelection = false,
  selectionDisabled = false,
  rowSelection,
  onRowSelectionChange,
  bulkActions,
  isSelected,
}: {
  readonly tableId: string;
  readonly rows: readonly TRow[];
  readonly columns: readonly ColumnDef<TRow, unknown>[];
  readonly defaults: TableColumnDefaults;
  readonly initialSettings: TableColumnSettings;
  readonly loading: boolean;
  readonly getRowId: (row: TRow) => string;
  readonly renderCard: (row: TRow) => ReactNode;
  readonly digits?: ColumnDigits;
  readonly onNearEnd?: () => void;
  readonly enableRowSelection?: boolean;
  readonly selectionDisabled?: boolean;
  readonly rowSelection?: RowSelectionState;
  readonly onRowSelectionChange?: OnChangeFn<RowSelectionState>;
  readonly bulkActions?: readonly DataTableBulkAction<TRow>[];
  readonly isSelected?: (row: TRow) => boolean;
}) {
  const t = useTranslations("ledger.transactions");
  const onScroll = ({ target }: UIEvent) => {
    if (onNearEnd === undefined || !(target instanceof HTMLElement)) return;
    const left = target.scrollHeight - target.scrollTop - target.clientHeight;
    if (left < ROWS_BEFORE_END * DATA_TABLE_ROW_HEIGHT_PX) onNearEnd();
  };
  const noRow = { title: t("noRow"), action: NO_ACTION };
  const table = (
    <DataTable
      tableId={tableId}
      ariaLabel={t("tableAria")}
      data={rows}
      columns={columns}
      getRowId={getRowId}
      initialSettings={initialSettings}
      defaults={defaults}
      loading={loading}
      emptyNoneYet={noRow}
      emptyNoMatch={noRow}
      enableRowSelection={enableRowSelection}
      selectionDisabled={selectionDisabled}
      rowSelection={rowSelection}
      onRowSelectionChange={onRowSelectionChange}
      bulkActions={bulkActions}
      viewportHeightPx={VIEWPORT_HEIGHT_PX}
    />
  );
  return (
    <div onScrollCapture={onScroll}>
      <div className="hidden md:block">
        {digits === undefined ? (
          table
        ) : (
          <ColumnDigitsContext.Provider value={digits}>{table}</ColumnDigitsContext.Provider>
        )}
      </div>
      <CardList
        ariaLabel={t("tableAria")}
        loadingLabel={t("loading")}
        rows={rows}
        loading={loading}
        getRowId={getRowId}
        renderCard={renderCard}
        isSelected={isSelected}
      />
    </div>
  );
}

const NO_ACTION: ReactElement = <></>;

const Card = ({
  leading,
  name,
  amount,
  details,
  children,
}: {
  readonly leading?: ReactNode;
  readonly name: ReactNode;
  readonly amount: ReactNode;
  readonly details: ReactNode;
  readonly children?: ReactNode;
}) => (
  <div className="space-y-2">
    <div className="flex items-center justify-between gap-3">
      <div className="flex min-w-0 flex-1 items-center gap-2">
        {leading}
        <div className="min-w-0 flex-1">{name}</div>
      </div>
      <div className="shrink-0">{amount}</div>
    </div>
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-muted-foreground">
      {details}
    </div>
    {children}
  </div>
);

function Labelled({ label, children }: { readonly label: string; readonly children: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <span className="text-xs text-muted-foreground">{label}</span>
      {children}
    </div>
  );
}

function ListTable({
  rows,
  format,
  loading,
  initialSettings,
  places,
  onNearEnd,
  selectionScope = "",
  selectionDisabled = false,
  initialSelection = {},
  selectionState: controlledSelectionState,
  onSelectionStateChange,
  onDetachedAlert,
  fallbackFocusRef,
}: Omit<ListProps, "mode">) {
  const t = useTranslations("ledger.transactions");
  const tUi = useTranslations("ui");

  const [localSelectionState, setLocalSelectionState] = useState<ScopedSelectionState>(() => ({
    scope: selectionScope,
    selection: initialSelection,
    userSelectionGeneration: 0,
  }));

  const currentSelectionState = controlledSelectionState ?? localSelectionState;
  const updateSelectionState = onSelectionStateChange ?? setLocalSelectionState;

  const syncedSelection = reconcileSelectionState(currentSelectionState, selectionScope);
  if (controlledSelectionState === undefined && syncedSelection !== localSelectionState) {
    setLocalSelectionState(syncedSelection);
  }
  const { userSelectionGeneration } = syncedSelection;

  const rowSelection = useMemo<RowSelectionState>(() => {
    if (selectionDisabled) return {};
    const loadedIds = new Set(rows.map((row) => row.id));
    const pruned: RowSelectionState = {};
    for (const [id, selected] of Object.entries(syncedSelection.selection)) {
      if (selected && loadedIds.has(id)) pruned[id] = true;
    }
    return pruned;
  }, [rows, selectionDisabled, syncedSelection.selection]);

  const handleRowSelectionChange = useCallback<OnChangeFn<RowSelectionState>>(
    (updater) => {
      if (selectionDisabled) return;
      updateSelectionState((prev) => {
        const reconciled = reconcileSelectionState(prev, selectionScope);
        const next = typeof updater === "function" ? updater(reconciled.selection) : updater;
        return {
          scope: selectionScope,
          selection: next,
          userSelectionGeneration: reconciled.userSelectionGeneration + 1,
        };
      });
    },
    [selectionDisabled, selectionScope, updateSelectionState],
  );

  const clearSelection = useCallback(() => {
    updateSelectionState((prev) => ({
      scope: selectionScope,
      selection: {},
      userSelectionGeneration: prev.userSelectionGeneration + 1,
    }));
  }, [selectionScope, updateSelectionState]);

  const selectedRows = useMemo(
    () => rows.filter((row) => rowSelection[row.id] === true),
    [rowSelection, rows],
  );
  const selectedIds = useMemo(() => selectedRows.map((row) => row.id), [selectedRows]);

  const { bulkActions, deleteDialog, clearError } = useTransactionsBulkBar({
    places,
    userSelectionGeneration,
    scopeKey: selectionScope,
    selectedIds,
    actionsDisabled: selectionDisabled,
    onClearSelection: clearSelection,
    onDetachedAlert,
    fallbackFocusRef,
  });

  const handleClearSelection = useCallback(() => {
    clearError();
    clearSelection();
  }, [clearError, clearSelection]);

  const toggleCardSelection = useCallback(
    (id: string, checked: boolean) => {
      if (selectionDisabled) return;
      handleRowSelectionChange((prev) => {
        const next = { ...prev };
        if (checked) {
          next[id] = true;
        } else {
          delete next[id];
        }
        return next;
      });
    },
    [handleRowSelectionChange, selectionDisabled],
  );

  const digits = useMemo<ColumnDigits>(
    () =>
      format === null
        ? { amountMinor: 0, baseAmountMinor: 0 }
        : {
            amountMinor: digitsAfterUnits(
              rows.map(({ amountMinor }) => amountMinor),
              format,
            ),
            baseAmountMinor: digitsAfterUnits(
              rows.map(({ baseAmountMinor }) => baseAmountMinor),
              format,
            ),
          },
    [format, rows],
  );

  const columns = useMemo<ColumnDef<Transaction, unknown>[]>(() => {
    const column = (
      id: string,
      label: string,
      render: (transaction: Transaction, shown: MoneyFormat) => ReactNode,
      meta: { readonly numeric?: boolean; readonly sticky?: boolean } = {},
    ): ColumnDef<Transaction, unknown> => ({
      id,
      header: label,
      meta: {
        ...meta,
        label,
        canHide: TRANSACTIONS_TABLE_DEFAULTS.nonHideableIds?.has(id) !== true,
      },
      cell: ({ row }) => (format === null ? null : render(row.original, format)),
    });
    const money =
      (amount: "amountMinor" | "baseAmountMinor") =>
      (transaction: Transaction, shown: MoneyFormat) => (
        <RowMoney transaction={transaction} amount={amount} format={shown} />
      );
    return [
      column(
        "date",
        t("column.date"),
        ({ effectiveDate }, { locale }) => <DateText date={effectiveDate} locale={locale} />,
        { sticky: true },
      ),
      column(
        "name",
        t("column.name"),
        (transaction) => <NameCell transaction={transaction} places={places} />,
        { sticky: true },
      ),
      column("amount", t("column.amount"), money("amountMinor"), { numeric: true }),
      column("base_amount", t("column.baseAmount"), money("baseAmountMinor"), { numeric: true }),
      column("account", t("column.account"), ({ accountName, status }) => (
        <span className={cn(status === "pending" && "text-muted-foreground")}>{accountName}</span>
      )),
      column("category", t("column.category"), (transaction) => (
        <CategoryCell transaction={transaction} />
      )),
      column("status", t("column.status"), (transaction) => (
        <SignalsCell transaction={transaction} places={places} />
      )),
    ];
  }, [format, places, t]);

  return (
    <>
      <TableAndCards
        tableId={TRANSACTIONS_TABLE_ID}
        rows={rows}
        columns={columns}
        defaults={TRANSACTIONS_TABLE_DEFAULTS}
        initialSettings={initialSettings}
        loading={loading || format === null}
        getRowId={({ id }) => id}
        digits={digits}
        onNearEnd={onNearEnd}
        enableRowSelection
        selectionDisabled={selectionDisabled}
        rowSelection={rowSelection}
        onRowSelectionChange={handleRowSelectionChange}
        bulkActions={bulkActions}
        isSelected={({ id }) => rowSelection[id] === true}
        renderCard={(transaction) =>
          format === null ? null : (
            <Card
              leading={
                <Checkbox
                  disabled={selectionDisabled}
                  checked={rowSelection[transaction.id] === true}
                  onCheckedChange={(checked) =>
                    toggleCardSelection(transaction.id, checked === true)
                  }
                  aria-label={tUi("table.selectRowAria", { row: transaction.id })}
                />
              }
              name={<NameCell transaction={transaction} places={places} />}
              amount={<RowMoney transaction={transaction} amount="amountMinor" format={format} />}
              details={
                <>
                  <DateText date={transaction.effectiveDate} locale={format.locale} />
                  <span className="min-w-0 truncate">{transaction.accountName}</span>
                  <SignalsCell transaction={transaction} places={places} />
                </>
              }
            >
              <Labelled label={t("column.baseAmount")}>
                <RowMoney transaction={transaction} amount="baseAmountMinor" format={format} />
              </Labelled>
              <CategoryCell transaction={transaction} />
            </Card>
          )
        }
      />
      <MobileBulkBar
        selectedRows={selectedRows}
        bulkActions={bulkActions}
        onClearSelection={handleClearSelection}
      />
      {deleteDialog}
    </>
  );
}

const ready = (amountMinor: number, currency: string): TransactionFigure => ({
  state: "ready",
  data: { amountMinor, currency },
});

const originalOf = (row: PreviewRow): TransactionFigure | null =>
  row.originalAmountMinor === undefined
    ? null
    : ready(row.originalAmountMinor, row.originalCurrency);

function PreviewTable({ rows, format }: Omit<PreviewProps, "mode">) {
  const t = useTranslations("ledger.transactions");
  const hasOriginal = rows.some((row) => originalOf(row) !== null);
  const hasCounterparty = rows.some(({ counterparty }) => counterparty !== null);

  const columns = useMemo<ColumnDef<PreviewRow, unknown>[]>(() => {
    const column = (
      id: string,
      label: string,
      render: (row: PreviewRow) => ReactNode,
      meta: { readonly numeric?: boolean; readonly sticky?: boolean } = {},
    ): ColumnDef<PreviewRow, unknown> => ({
      id,
      header: label,
      meta: {
        ...meta,
        label,
        canHide: PREVIEW_TABLE_DEFAULTS.nonHideableIds?.has(id) !== true,
      },
      cell: ({ row }) => render(row.original),
    });
    return [
      column(
        "date",
        t("column.date"),
        ({ bookedDate }) => <DateText date={bookedDate} locale={format.locale} />,
        { sticky: true },
      ),
      column("name", t("column.name"), ({ description }) => <NameText name={description} />, {
        sticky: true,
      }),
      column(
        "amount",
        t("column.amount"),
        ({ amountMinor, currency }) => (
          <SignedMoney figure={ready(amountMinor, currency)} format={format} />
        ),
        { numeric: true },
      ),
      ...(hasOriginal
        ? [
            column(
              "original_amount",
              t("column.originalAmount"),
              (row) => {
                const original = originalOf(row);
                return original === null ? (
                  <AbsentWord />
                ) : (
                  <SignedMoney figure={original} format={format} />
                );
              },
              { numeric: true },
            ),
          ]
        : []),
      ...(hasCounterparty
        ? [
            column("counterparty", t("column.counterparty"), ({ counterparty }) =>
              counterparty === null ? <AbsentWord /> : counterparty,
            ),
          ]
        : []),
    ];
  }, [format, hasCounterparty, hasOriginal, t]);

  return (
    <TableAndCards
      tableId={PREVIEW_TABLE_ID}
      rows={rows}
      columns={columns}
      defaults={PREVIEW_TABLE_DEFAULTS}
      initialSettings={sanitizeTableSettings(undefined, PREVIEW_TABLE_DEFAULTS)}
      loading={false}
      getRowId={({ line }) => String(line)}
      renderCard={(row) => {
        const original = originalOf(row);
        return (
          <Card
            name={<NameText name={row.description} />}
            amount={<SignedMoney figure={ready(row.amountMinor, row.currency)} format={format} />}
            details={<DateText date={row.bookedDate} locale={format.locale} />}
          >
            {original === null ? null : (
              <Labelled label={t("column.originalAmount")}>
                <SignedMoney figure={original} format={format} />
              </Labelled>
            )}
            {hasCounterparty ? (
              <Labelled label={t("column.counterparty")}>
                {row.counterparty === null ? <AbsentWord /> : row.counterparty}
              </Labelled>
            ) : null}
          </Card>
        );
      }}
    />
  );
}
