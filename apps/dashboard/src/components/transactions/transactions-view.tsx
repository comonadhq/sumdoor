"use client";

import { Button } from "@sumdoor/ui/components/button";
import { EmptyState } from "@sumdoor/ui/components/empty-state";
import { StatusChip } from "@sumdoor/ui/components/status-chip";
import type { RowSelectionState } from "@tanstack/react-table";
import { useLocale, useTranslations } from "next-intl";
import { useQueryStates } from "nuqs";
import {
  type Dispatch,
  type ReactNode,
  type RefObject,
  type SetStateAction,
  useCallback,
  useMemo,
  useRef,
  useState,
} from "react";

import { useSheet } from "../../hooks/use-sheet";
import {
  isFiltered,
  LIST_VIEW,
  NO_FILTERS,
  REVIEW_VIEW,
  searchTextOf,
  TRANSACTION_SHEET_PARAMS,
  TRANSACTIONS_PARAMS,
  type TransactionsParams,
  type TransactionsQuery,
  transactionsQuery,
} from "../../lib/search-params/transactions";
import type { TableColumnSettings } from "../../lib/table-settings";
import { calendarDate } from "../accounts/history-start";
import { LoadFailed } from "../accounts/load-failed";
import { useMoneyFormat } from "../accounts/use-money-format";
import {
  BulkErrorBanner,
  type BulkRequestOrigin,
  type BulkRequests,
  type DetachedBulkAlert,
  reconcileDetachedBulkAlert,
} from "./bulk-bar";
import type { TransactionsRead } from "./door-types";
import { EMPTY_KEYS, rowsAt, TRANSACTION_PLACES, type TransactionPlaceRow } from "./registry";
import { SearchFilter, type SetTransactionsParams } from "./search-filter";
import {
  type PeriodBounds,
  TableShortcutsFooter,
  useTransactionNavigation,
  useTransactionsShortcuts,
} from "./shortcuts";
import {
  clearedSelection,
  reconcileSelectionState,
  type ScopedSelectionState,
  TransactionsTable,
} from "./transactions-table";
import { useTransactions } from "./use-transactions";

type Partial = Extract<TransactionsRead, { state: "partial" }>;

export function PartialBanner({
  read,
  locale,
}: {
  readonly read: Partial;
  readonly locale: string;
}) {
  const t = useTranslations();
  const { openAddData } = useSheet();
  return (
    <div
      role="status"
      data-slot="partial-banner"
      className="flex flex-wrap items-center gap-2 text-sm text-warning-ink"
    >
      <StatusChip word={t("status.partial")} variant="warning" />
      <span>
        {read.completeFrom === undefined
          ? t("common.state.partial.historyUndated")
          : t("common.state.partial.history", { date: calendarDate(read.completeFrom, locale) })}
      </span>
      <Button
        type="button"
        variant="link"
        className="h-auto min-h-6 p-0 text-sm text-warning-ink underline"
        onClick={() => void openAddData()}
      >
        {t("common.state.partial.historyAction")}
      </Button>
    </div>
  );
}

export function NoTransactions({ places }: { readonly places: readonly TransactionPlaceRow[] }) {
  const t = useTranslations("common.empty.noData");
  const { openAddData } = useSheet();
  const [row] = rowsAt("empty", places);
  if (row !== undefined) {
    const Row = row.component;
    return <Row {...EMPTY_KEYS} />;
  }
  return (
    <EmptyState
      variant="no_data"
      headingLevel="h2"
      title={t("sentence")}
      action={
        <Button type="button" onClick={() => void openAddData()}>
          {t("action")}
        </Button>
      }
    />
  );
}

export function NoMatchTransactions({ onClearFilters }: { readonly onClearFilters: () => void }) {
  const t = useTranslations("common.empty.noMatch");
  return (
    <EmptyState
      variant="no_match"
      headingLevel="h2"
      title={t("sentence")}
      action={
        <Button
          type="button"
          variant="outline"
          data-clear-filters="true"
          onMouseDown={(event) => event.preventDefault()}
          onClick={onClearFilters}
        >
          {t("action")}
        </Button>
      }
    />
  );
}

function withDetachedBanner(banner: ReactNode, content: ReactNode) {
  if (banner === null) return content;
  return (
    <div className="space-y-4">
      {banner}
      {content}
    </div>
  );
}

async function firstOnNextPage(list: ReturnType<typeof useTransactions>) {
  if (list.isPlaceholderData || !list.hasNextPage || !list.data) return;
  const index = list.data.pages.length;
  const next = await list.fetchNextPage({ cancelRefetch: false });
  if (next.isError) return;
  const page = next.data?.pages[index];
  return page?.state === "empty" ? undefined : page?.data.items[0];
}

function useListNavigation(list: ReturnType<typeof useTransactions>) {
  const pages = list.data?.pages ?? [];
  const rows = pages.flatMap((page) => (page.state === "empty" ? [] : page.data.items));
  const navigation = useTransactionNavigation(rows, () => firstOnNextPage(list));
  const onNearEnd = () => {
    if (!list.isFetching && !list.isFetchNextPageError) void firstOnNextPage(list);
  };
  return { rows, navigation, onNearEnd, partial: pages.find((page) => page.state === "partial") };
}

function TransactionsList({
  params,
  query,
  initialSettings,
  places,
  selectionState,
  onSelectionStateChange,
  detachedAlert,
  onDismissAlert,
  bulkRequests,
  fallbackFocusRef,
  onUpdate,
  onClearFilters,
}: {
  readonly params: TransactionsParams;
  readonly query: TransactionsQuery;
  readonly initialSettings: TableColumnSettings;
  readonly places: readonly TransactionPlaceRow[];
  readonly selectionState: ScopedSelectionState;
  readonly onSelectionStateChange: Dispatch<SetStateAction<ScopedSelectionState>>;
  readonly detachedAlert: DetachedBulkAlert | null;
  readonly onDismissAlert: () => void;
  readonly bulkRequests: BulkRequests;
  readonly fallbackFocusRef: RefObject<HTMLElement | null>;
  readonly onUpdate: SetTransactionsParams;
  readonly onClearFilters: () => void;
}) {
  const t = useTranslations();
  const copyLocale = useLocale();
  const clearSearchRef = useRef<(() => void) | null>(null);
  const searchText = searchTextOf(params);
  const list = useTransactions(query, searchText);
  const { format, queries: formatQueries } = useMoneyFormat();
  const queries = [list, ...formatQueries];

  const { rows, navigation, onNearEnd, partial } = useListNavigation(list);
  const newestRowDate = rows[0]?.effectiveDate ?? null;

  const detachedBanner =
    detachedAlert === null ? null : (
      <BulkErrorBanner message={detachedAlert.message} onDismiss={onDismissAlert} />
    );

  const onStepPeriod = useCallback(
    (next: PeriodBounds) => {
      onUpdate({ from: next.from, to: next.to });
    },
    [onUpdate],
  );

  const handleClearFilters = useCallback(() => {
    clearSearchRef.current?.();
    onClearFilters();
  }, [onClearFilters]);

  useTransactionsShortcuts({
    from: query.dateFrom ?? null,
    to: query.dateTo ?? null,
    newestRowDate,
    onStep: onStepPeriod,
  });

  if (queries.some(({ isLoadingError }) => isLoadingError)) {
    return withDetachedBanner(
      detachedBanner,
      <LoadFailed
        message={t("ledger.transactions.loadError")}
        queries={queries}
        onRetry={() => void Promise.all(queries.map(({ refetch }) => refetch()))}
      />,
    );
  }

  const isLoading = list.data === undefined || format === null;
  const isUpdating = list.isPlaceholderData && list.isFetching;

  if (!isLoading && rows.length === 0 && partial === undefined && !isFiltered(query, searchText)) {
    return withDetachedBanner(detachedBanner, <NoTransactions places={places} />);
  }
  return (
    <div ref={navigation.root} className="space-y-4">
      <SearchFilter
        params={params}
        query={query}
        locale={format?.locale ?? copyLocale}
        places={places}
        onUpdate={onUpdate}
        clearSearchRef={clearSearchRef}
      />
      {isUpdating ? (
        <div role="status" data-slot="updating-indicator" className="flex items-center gap-2">
          <StatusChip word={t("status.updating")} variant="info" />
        </div>
      ) : null}
      {partial === undefined || format === null ? null : (
        <PartialBanner read={partial} locale={format.locale} />
      )}
      {detachedBanner}
      {!isLoading && rows.length === 0 ? (
        <NoMatchTransactions onClearFilters={handleClearFilters} />
      ) : (
        <TransactionsTable
          mode="list"
          onOpen={navigation.open}
          rows={rows}
          format={format}
          loading={isLoading}
          initialSettings={initialSettings}
          places={places}
          selectionDisabled={list.isPlaceholderData}
          selectionState={selectionState}
          onSelectionStateChange={onSelectionStateChange}
          bulkRequests={bulkRequests}
          fallbackFocusRef={fallbackFocusRef}
          onNearEnd={onNearEnd}
        />
      )}
      {list.isFetchNextPageError ? (
        <LoadFailed
          message={t("ledger.transactions.loadMoreError")}
          queries={[list]}
          onRetry={() => void list.fetchNextPage()}
        />
      ) : null}
      <TableShortcutsFooter />
      <p role="status" className="sr-only">
        {list.isFetchingNextPage ? t("ledger.transactions.loading") : null}
      </p>
    </div>
  );
}

export function useBulkRequests(
  setSelectionState: Dispatch<SetStateAction<ScopedSelectionState>>,
  setDetachedAlert: Dispatch<SetStateAction<DetachedBulkAlert | null>>,
): {
  readonly bulkRequests: BulkRequests;
  readonly dismissBulkAlert: () => void;
  readonly changeSelection: Dispatch<SetStateAction<ScopedSelectionState>>;
} {
  const latestBulkRequestIdRef = useRef(0);

  const beginBulkRequest = useCallback((): number => {
    latestBulkRequestIdRef.current += 1;
    setDetachedAlert(null);
    return latestBulkRequestIdRef.current;
  }, [setDetachedAlert]);

  const isLatestBulkRequest = useCallback(
    (requestId: number): boolean => requestId === latestBulkRequestIdRef.current,
    [],
  );

  const settleBulkSuccess = useCallback(
    (requestId: number, { scopeKey, userSelectionGeneration }: BulkRequestOrigin) => {
      if (!isLatestBulkRequest(requestId)) return;
      setSelectionState((current) =>
        current.scope === scopeKey && current.userSelectionGeneration === userSelectionGeneration
          ? clearedSelection(current)
          : current,
      );
    },
    [isLatestBulkRequest, setSelectionState],
  );

  const settleBulkWarning = useCallback(
    (requestId: number, alert: DetachedBulkAlert) => {
      if (isLatestBulkRequest(requestId)) setDetachedAlert(alert);
    },
    [isLatestBulkRequest, setDetachedAlert],
  );

  const dismissBulkAlert = useCallback(() => {
    latestBulkRequestIdRef.current += 1;
    setDetachedAlert(null);
  }, [setDetachedAlert]);

  const changeSelection = useCallback(
    (next: SetStateAction<ScopedSelectionState>) => {
      dismissBulkAlert();
      setSelectionState(next);
    },
    [dismissBulkAlert, setSelectionState],
  );

  const bulkRequests = useMemo<BulkRequests>(
    () => ({ beginBulkRequest, isLatestBulkRequest, settleBulkSuccess, settleBulkWarning }),
    [beginBulkRequest, isLatestBulkRequest, settleBulkSuccess, settleBulkWarning],
  );
  return { bulkRequests, dismissBulkAlert, changeSelection };
}

export function TransactionsView({
  initialSettings,
  places = TRANSACTION_PLACES,
  initialSelection,
  initialBulkAlert,
}: {
  readonly initialSettings: TableColumnSettings;
  readonly places?: readonly TransactionPlaceRow[];
  readonly initialSelection?: RowSelectionState;
  readonly initialBulkAlert?: string;
}) {
  const t = useTranslations();
  const headingRef = useRef<HTMLHeadingElement | null>(null);
  const [, setSheet] = useQueryStates(TRANSACTION_SHEET_PARAMS);
  const [params, setParams] = useQueryStates(TRANSACTIONS_PARAMS);
  const query = transactionsQuery(params);
  const searchText = searchTextOf(params);
  const views = rowsAt("view", places);
  const chosen = views.find(({ id }) => id === params.view);
  const View = chosen?.component;
  const scopeKey = JSON.stringify([query, searchText, chosen?.id ?? LIST_VIEW]);

  const [selectionState, setSelectionState] = useState<ScopedSelectionState>(() => ({
    scope: scopeKey,
    selection: initialSelection ?? {},
    userSelectionGeneration: 0,
  }));
  const activeSelection = reconcileSelectionState(selectionState, scopeKey);
  if (activeSelection !== selectionState) {
    setSelectionState(activeSelection);
  }

  const [detachedAlert, setDetachedAlert] = useState<DetachedBulkAlert | null>(() =>
    initialBulkAlert === undefined
      ? null
      : { scopeKey, userSelectionGeneration: 0, message: initialBulkAlert },
  );
  const activeDetachedAlert = reconcileDetachedBulkAlert(
    detachedAlert,
    scopeKey,
    activeSelection.userSelectionGeneration,
  );
  if (activeDetachedAlert !== detachedAlert) {
    setDetachedAlert(activeDetachedAlert);
  }
  const { bulkRequests, dismissBulkAlert, changeSelection } = useBulkRequests(
    setSelectionState,
    setDetachedAlert,
  );

  const onUpdate = useCallback<SetTransactionsParams>(
    (patch, options) => {
      void setParams(patch, { history: options?.history ?? "push" });
    },
    [setParams],
  );
  const onClearFilters = useCallback(() => {
    void setParams(NO_FILTERS, { history: "push" });
  }, [setParams]);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1
          ref={headingRef}
          tabIndex={-1}
          data-slot="transactions-heading"
          className="text-xl font-semibold tracking-tight outline-none focus-visible:rounded-xs focus-visible:ring-2 focus-visible:ring-ring"
        >
          {t("shell.nav.transactions")}
        </h1>
        <Button
          type="button"
          size="sm"
          variant={params.view === REVIEW_VIEW ? "outline" : "default"}
          onClick={() =>
            void setSheet({ sheet: "transaction-create", id: null }, { history: "push" })
          }
        >
          {t("ledger.transactions.create.title")}
        </Button>
      </div>
      {views.length === 0 ? null : (
        <nav aria-label={t("ledger.transactions.views")} className="flex flex-wrap gap-2">
          {[{ id: LIST_VIEW, titleKey: "shell.nav.transactions" as const }, ...views].map(
            ({ id, titleKey }) => (
              <Button
                key={id}
                type="button"
                size="sm"
                variant={id === (chosen?.id ?? LIST_VIEW) ? "outline" : "ghost"}
                aria-current={id === (chosen?.id ?? LIST_VIEW) ? "page" : undefined}
                onClick={() => void setParams({ view: id }, { history: "push" })}
              >
                {t(titleKey)}
              </Button>
            ),
          )}
        </nav>
      )}
      {View === undefined ? (
        <TransactionsList
          params={params}
          query={query}
          initialSettings={initialSettings}
          places={places}
          selectionState={activeSelection}
          onSelectionStateChange={changeSelection}
          detachedAlert={activeDetachedAlert}
          onDismissAlert={dismissBulkAlert}
          bulkRequests={bulkRequests}
          fallbackFocusRef={headingRef}
          onUpdate={onUpdate}
          onClearFilters={onClearFilters}
        />
      ) : (
        <View query={query} />
      )}
    </div>
  );
}
