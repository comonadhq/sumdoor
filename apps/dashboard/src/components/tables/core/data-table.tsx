"use client";

import { Button, buttonVariants } from "@sumdoor/ui/components/button";
import { Checkbox } from "@sumdoor/ui/components/checkbox";
import { EmptyState } from "@sumdoor/ui/components/empty-state";
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  Columns3Icon,
  GripVerticalIcon,
  XIcon,
} from "@sumdoor/ui/components/icons";
import { Label } from "@sumdoor/ui/components/label";
import { Popover, PopoverContent, PopoverTrigger } from "@sumdoor/ui/components/popover";
import { Skeleton } from "@sumdoor/ui/components/skeleton";
import { cn, focusRing, focusRingInset } from "@sumdoor/ui/lib/utils";
import {
  type ColumnDef,
  flexRender,
  getCoreRowModel,
  type OnChangeFn,
  type RowSelectionState,
  useReactTable,
} from "@tanstack/react-table";
import { useVirtualizer } from "@tanstack/react-virtual";
import { useTranslations } from "next-intl";
import type * as React from "react";
import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";

import { useStickyColumns } from "../../../hooks/use-sticky-columns";
import { useTableDnd } from "../../../hooks/use-table-dnd";
import { useTableScroll } from "../../../hooks/use-table-scroll";
import { useTableSettings } from "../../../hooks/use-table-settings";
import {
  AMOUNT_COLUMN_MIN_WIDTH_PX,
  clampColumnWidth,
  DEFAULT_COLUMN_MIN_WIDTH_PX,
  type TableColumnDefaults,
  type TableColumnSettings,
} from "../../../lib/table-settings";
import { type DataTableBulkAction, type DataTableEmptyConfig, extractColumnMeta } from "./types";

export const DATA_TABLE_ROW_HEIGHT_PX = 45;
const DEFAULT_VIEWPORT_HEIGHT_PX = 540;
const EMPTY_ROW_SELECTION: RowSelectionState = {};
const SKELETON_ROW_KEYS = [
  "skeleton-1",
  "skeleton-2",
  "skeleton-3",
  "skeleton-4",
  "skeleton-5",
  "skeleton-6",
  "skeleton-7",
  "skeleton-8",
] as const;

export interface DataTableProps<TData> {
  readonly tableId: string;
  readonly ariaLabel: string;
  readonly data: readonly TData[];
  readonly columns: readonly ColumnDef<TData, unknown>[];
  readonly getRowId: (row: TData) => string;
  readonly initialSettings: TableColumnSettings;
  readonly defaults: TableColumnDefaults;
  readonly loading?: boolean;
  readonly hasActiveFilters?: boolean;
  readonly emptyNoneYet: DataTableEmptyConfig;
  readonly emptyNoMatch: DataTableEmptyConfig;
  readonly onRowClick?: (row: TData) => void;
  readonly bulkActions?: readonly DataTableBulkAction<TData>[];
  readonly viewportHeightPx?: number;
  readonly enableRowSelection?: boolean;
  readonly selectionDisabled?: boolean;
  readonly rowSelection?: RowSelectionState;
  readonly onRowSelectionChange?: OnChangeFn<RowSelectionState>;
}

export function DataTable<TData>({
  tableId,
  ariaLabel,
  data,
  columns,
  getRowId,
  initialSettings,
  defaults,
  loading = false,
  hasActiveFilters = false,
  emptyNoneYet,
  emptyNoMatch,
  onRowClick,
  bulkActions = [],
  viewportHeightPx = DEFAULT_VIEWPORT_HEIGHT_PX,
  enableRowSelection = true,
  selectionDisabled = false,
  rowSelection,
  onRowSelectionChange,
}: DataTableProps<TData>) {
  const t = useTranslations("ui");
  const tableRootRef = useRef<HTMLDivElement | null>(null);
  const scrollContainerRef = useRef<HTMLElement | null>(null);
  const [scrollContainerEl, setScrollContainerEl] = useState<HTMLElement | null>(null);
  const setScrollContainer = useCallback((node: HTMLElement | null) => {
    scrollContainerRef.current = node;
    setScrollContainerEl(node);
  }, []);
  const resizingRef = useRef(false);
  const resizeCleanupRef = useRef<(() => void) | null>(null);
  const resizeResetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [internalRowSelection, setInternalRowSelection] = useState<RowSelectionState>({});
  const [stickyActive, setStickyActive] = useState(true);

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const media = window.matchMedia("(min-width: 768px)");
    const syncSticky = () => setStickyActive(media.matches);
    syncSticky();
    media.addEventListener("change", syncSticky);
    return () => {
      media.removeEventListener("change", syncSticky);
    };
  }, []);

  useEffect(() => {
    return () => {
      resizeCleanupRef.current?.();
      resizeCleanupRef.current = null;
      if (resizeResetTimerRef.current !== null) clearTimeout(resizeResetTimerRef.current);
    };
  }, []);

  const {
    columnVisibility,
    columnSizing,
    columnOrder,
    setColumnVisibility,
    setColumnSizing,
    setColumnOrder,
    resetSettings,
    flushSettings,
  } = useTableSettings({
    tableId,
    initialSettings,
    defaults,
  });

  const resolvedColumns = useMemo<ColumnDef<TData, unknown>[]>(() => {
    if (!enableRowSelection) return [...columns];
    const selectColumn: ColumnDef<TData, unknown> = {
      id: "select",
      size: defaults.defaultWidths.select ?? 44,
      minSize: defaults.minWidths.select ?? 44,
      enableHiding: false,
      enableResizing: false,
      meta: {
        sticky: true,
        interactive: true,
        canHide: false,
        minWidth: defaults.minWidths.select ?? 44,
        defaultWidth: defaults.defaultWidths.select ?? 44,
      },
      header: ({ table }) => (
        <div className="flex items-center justify-center">
          <Checkbox
            disabled={selectionDisabled}
            checked={
              table.getIsAllRowsSelected()
                ? true
                : table.getIsSomeRowsSelected()
                  ? "indeterminate"
                  : false
            }
            onCheckedChange={(checked) => table.toggleAllRowsSelected(checked === true)}
            aria-label={t("table.selectAllAria")}
          />
        </div>
      ),
      cell: ({ row }) => (
        <div className="flex items-center justify-center">
          <Checkbox
            disabled={selectionDisabled}
            checked={row.getIsSelected()}
            onCheckedChange={(checked) => row.toggleSelected(checked === true)}
            aria-label={t("table.selectRowAria", { row: row.id })}
          />
        </div>
      ),
    };
    return [selectColumn, ...columns];
  }, [
    columns,
    defaults.defaultWidths.select,
    defaults.minWidths.select,
    enableRowSelection,
    selectionDisabled,
    t,
  ]);

  const tableData = useMemo(() => [...data], [data]);
  const selectionActive = enableRowSelection && !selectionDisabled;
  const visibleRowIds = useMemo(() => new Set(tableData.map(getRowId)), [tableData, getRowId]);
  const rawSelection = rowSelection ?? internalRowSelection;
  const effectiveRowSelection = useMemo(() => {
    const selected = Object.entries(rawSelection).filter(
      ([id, checked]) => checked === true && visibleRowIds.has(id),
    );
    return selected.length === 0 ? EMPTY_ROW_SELECTION : Object.fromEntries(selected);
  }, [rawSelection, visibleRowIds]);

  const table = useReactTable({
    data: tableData,
    columns: resolvedColumns,
    getRowId,
    state: {
      columnVisibility,
      columnSizing,
      columnOrder,
      rowSelection: selectionActive ? effectiveRowSelection : EMPTY_ROW_SELECTION,
    },
    onColumnVisibilityChange: setColumnVisibility,
    onColumnSizingChange: setColumnSizing,
    onColumnOrderChange: setColumnOrder,
    onRowSelectionChange: (update) => {
      if (!selectionActive) return;
      if (rowSelection === undefined) setInternalRowSelection(update);
      onRowSelectionChange?.(update);
    },
    enableRowSelection: selectionActive,
    getCoreRowModel: getCoreRowModel(),
  });

  const visibleColumns = table.getVisibleLeafColumns();
  const stickyInputs = useMemo(
    () =>
      visibleColumns.map((col) => {
        const meta = extractColumnMeta(col.columnDef.meta);
        const width = columnSizing[col.id] ?? meta.defaultWidth ?? col.getSize();
        return { id: col.id, width, sticky: meta.sticky === true };
      }),
    [columnSizing, visibleColumns],
  );

  const stickyLayout = useStickyColumns(stickyInputs);

  const lockedDragIds = useMemo(() => {
    const locked = new Set<string>(defaults.stickyIds);
    for (const col of resolvedColumns) {
      const id = col.id;
      if (id === undefined) continue;
      const meta = extractColumnMeta(col.meta);
      if (meta.sticky === true || meta.interactive === true) {
        locked.add(id);
      }
    }
    return locked;
  }, [defaults.stickyIds, resolvedColumns]);

  const visibleColumnIds = useMemo(() => visibleColumns.map((col) => col.id), [visibleColumns]);
  const rowTriggerColumnId = useMemo(() => {
    if (onRowClick === undefined) return null;
    for (const col of visibleColumns) {
      const meta = extractColumnMeta(col.columnDef.meta);
      if (meta.rowTrigger === true && meta.interactive !== true) return col.id;
    }
    for (const col of visibleColumns) {
      const meta = extractColumnMeta(col.columnDef.meta);
      if (meta.interactive !== true) return col.id;
    }
    return null;
  }, [onRowClick, visibleColumns]);

  const dnd = useTableDnd({
    columnOrder,
    visibleColumnIds,
    lockedIds: lockedDragIds,
    tableRootRef,
    onOrderChange: (next) => setColumnOrder(next),
  });

  const scrollableWidths = useMemo(
    () =>
      stickyActive
        ? stickyInputs.filter((col) => !col.sticky).map((col) => col.width)
        : stickyInputs.map((col) => col.width),
    [stickyActive, stickyInputs],
  );

  const totalWidth = useMemo(
    () => stickyInputs.reduce((sum, col) => sum + col.width, 0),
    [stickyInputs],
  );

  const horizontalScroll = useTableScroll({
    containerEl: scrollContainerEl,
    scrollableColumnWidths: scrollableWidths,
    contentWidth: totalWidth,
  });

  const startResize = useCallback(
    (
      columnId: string,
      currentWidth: number,
      minWidth: number,
      event: React.PointerEvent<HTMLElement>,
    ) => {
      event.stopPropagation();
      event.preventDefault();
      resizeCleanupRef.current?.();
      const startX = event.clientX;
      const startWidth = currentWidth;
      resizingRef.current = true;

      const onMove = (moveEvent: PointerEvent) => {
        const nextWidth = clampColumnWidth(startWidth + (moveEvent.clientX - startX), minWidth);
        setColumnSizing((prev) => ({ ...prev, [columnId]: nextWidth }));
      };

      const teardown = () => {
        window.removeEventListener("pointermove", onMove);
        window.removeEventListener("pointerup", onUp);
        window.removeEventListener("pointercancel", onUp);
        if (resizeCleanupRef.current === teardown) {
          resizeCleanupRef.current = null;
        }
      };

      const onUp = () => {
        teardown();
        flushSettings();
        if (resizeResetTimerRef.current !== null) clearTimeout(resizeResetTimerRef.current);
        resizeResetTimerRef.current = setTimeout(() => {
          resizingRef.current = false;
          resizeResetTimerRef.current = null;
        }, 0);
      };

      resizeCleanupRef.current = teardown;
      window.addEventListener("pointermove", onMove);
      window.addEventListener("pointerup", onUp);
      window.addEventListener("pointercancel", onUp);
    },
    [flushSettings, setColumnSizing],
  );

  const rows = table.getRowModel().rows;
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollContainerRef.current,
    estimateSize: () => DATA_TABLE_ROW_HEIGHT_PX,
    overscan: 6,
    initialRect: { width: 1200, height: viewportHeightPx },
  });

  const virtualRows = virtualizer.getVirtualItems();
  const totalHeight = virtualizer.getTotalSize();
  const topPad = virtualRows[0]?.start ?? 0;
  const lastVirtual = virtualRows[virtualRows.length - 1];
  const bottomPad = lastVirtual !== undefined ? Math.max(0, totalHeight - lastVirtual.end) : 0;

  const selectedRows = table.getSelectedRowModel().rows.map((row) => row.original);
  const hideableColumns = table.getAllLeafColumns().filter((col) => {
    const meta = extractColumnMeta(col.columnDef.meta);
    return meta.canHide !== false && meta.sticky !== true && col.getCanHide();
  });

  const showEmpty = !loading && rows.length === 0;
  const emptyConfig = hasActiveFilters ? emptyNoMatch : emptyNoneYet;

  return (
    <div
      ref={tableRootRef}
      data-slot="data-table-root"
      data-table-id={tableId}
      className="space-y-3"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={horizontalScroll.scrollLeft}
            disabled={!horizontalScroll.canScrollLeft}
            aria-label={t("table.scrollLeftAria")}
            data-testid="table-scroll-left"
          >
            <ChevronLeftIcon aria-hidden="true" />
          </Button>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={horizontalScroll.scrollRight}
            disabled={!horizontalScroll.canScrollRight}
            aria-label={t("table.scrollRightAria")}
            data-testid="table-scroll-right"
          >
            <ChevronRightIcon aria-hidden="true" />
          </Button>
        </div>

        <Popover>
          <PopoverTrigger
            data-testid="table-columns-trigger"
            aria-label={t("table.columnsAria")}
            className={buttonVariants({ variant: "outline", size: "sm" })}
          >
            <Columns3Icon aria-hidden="true" />
            <span>{t("table.columns")}</span>
          </PopoverTrigger>
          <PopoverContent align="end" className="w-56 space-y-3 p-3">
            <div className="space-y-2">
              {hideableColumns.map((col) => {
                const meta = extractColumnMeta(col.columnDef.meta);
                const label = meta.label ?? col.id;
                const checkboxId = `${tableId}-col-${col.id}`;
                return (
                  <Label
                    key={col.id}
                    htmlFor={checkboxId}
                    className="flex cursor-pointer items-center gap-2 font-normal text-sm text-foreground"
                  >
                    <Checkbox
                      id={checkboxId}
                      checked={col.getIsVisible()}
                      onCheckedChange={(checked) => col.toggleVisibility(checked === true)}
                    />
                    <span>{label}</span>
                  </Label>
                );
              })}
            </div>
            <div className="border-t border-border pt-2">
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="w-full justify-start"
                onClick={resetSettings}
                data-testid="table-reset-columns"
              >
                {t("table.resetColumns")}
              </Button>
            </div>
          </PopoverContent>
        </Popover>
      </div>

      {showEmpty ? (
        <EmptyState
          variant={hasActiveFilters ? "no_match" : "none_yet"}
          headingLevel="h3"
          title={emptyConfig.title}
          body={emptyConfig.body}
          action={emptyConfig.action}
        />
      ) : (
        <section
          ref={setScrollContainer}
          aria-label={ariaLabel}
          style={{ height: viewportHeightPx }}
          data-slot="data-table-scroll"
          className={cn(
            "relative w-full overflow-auto rounded-table border border-border bg-card",
            focusRingInset,
          )}
        >
          <table
            data-slot="data-table"
            aria-rowcount={loading ? SKELETON_ROW_KEYS.length + 1 : rows.length + 1}
            style={{ width: totalWidth }}
            className="table-fixed border-collapse rounded-table text-sm"
          >
            <thead className="sticky top-0 z-20 bg-muted text-xs text-muted-foreground">
              {table.getHeaderGroups().map((headerGroup) => (
                <tr key={headerGroup.id} className="border-b border-border">
                  {headerGroup.headers.map((header) => {
                    const colId = header.column.id;
                    const meta = extractColumnMeta(header.column.columnDef.meta);
                    const width =
                      columnSizing[colId] ?? meta.defaultWidth ?? header.column.getSize();
                    const minWidth = Math.max(
                      defaults.minWidths[colId] ?? meta.minWidth ?? DEFAULT_COLUMN_MIN_WIDTH_PX,
                      colId === "amount" ? AMOUNT_COLUMN_MIN_WIDTH_PX : DEFAULT_COLUMN_MIN_WIDTH_PX,
                    );
                    const stickyLeft = stickyLayout.leftOffsets[colId];
                    const isSticky = stickyLeft !== undefined;
                    const isLastSticky = stickyLayout.lastStickyId === colId;
                    const isMovable = !lockedDragIds.has(colId);
                    const isResizable = header.column.getCanResize() && meta.interactive !== true;
                    const colLabel = meta.label ?? colId;

                    return (
                      <th
                        key={header.id}
                        scope="col"
                        data-column-id={colId}
                        data-sticky={isSticky ? "true" : undefined}
                        data-dragging={dnd.draggingId === colId ? "true" : undefined}
                        data-drop-target={
                          dnd.overId === colId && dnd.draggingId !== colId ? "true" : undefined
                        }
                        style={{
                          width,
                          minWidth: width,
                          maxWidth: width,
                          ...(isSticky ? { left: stickyLeft } : {}),
                        }}
                        className={cn(
                          "h-9 select-none p-0 text-left align-middle font-medium whitespace-nowrap",
                          meta.numeric ? "text-right" : "text-left",
                          isSticky ? "bg-muted md:sticky md:z-30" : "bg-muted",
                          isLastSticky && "md:border-r md:border-border",
                          dnd.draggingId === colId && "opacity-60",
                          dnd.overId === colId &&
                            dnd.draggingId !== colId &&
                            "ring-2 ring-inset ring-ring",
                        )}
                      >
                        <div
                          className={cn(
                            "relative flex h-9 items-center gap-1.5 overflow-hidden px-3",
                            meta.numeric && "justify-end",
                            meta.interactive && "justify-center",
                          )}
                        >
                          {isMovable ? (
                            <Button
                              type="button"
                              unstyled
                              aria-label={t("table.reorderColumnAria", { column: colLabel })}
                              data-testid="column-drag-handle"
                              data-column-drag={colId}
                              onPointerDown={(event) => dnd.startDrag(colId, event)}
                              onKeyDown={(event) => dnd.onHeaderKeyDown(colId, event)}
                              className={cn(
                                "inline-flex shrink-0 cursor-grab touch-none items-center rounded-md text-muted-foreground hover:text-foreground active:cursor-grabbing",
                                focusRing,
                              )}
                            >
                              <GripVerticalIcon aria-hidden="true" />
                            </Button>
                          ) : null}
                          <span className={cn("truncate", meta.interactive && "w-full")}>
                            {header.isPlaceholder
                              ? null
                              : flexRender(header.column.columnDef.header, header.getContext())}
                          </span>

                          {isResizable ? (
                            <Button
                              type="button"
                              unstyled
                              aria-label={t("table.resizeColumnAria", { column: colLabel })}
                              data-testid="column-resize-handle"
                              data-column-resize={colId}
                              onPointerDown={(event) => startResize(colId, width, minWidth, event)}
                              onKeyDown={(event) => {
                                if (
                                  event.altKey ||
                                  event.ctrlKey ||
                                  event.metaKey ||
                                  event.shiftKey ||
                                  (event.key !== "ArrowLeft" && event.key !== "ArrowRight")
                                ) {
                                  return;
                                }
                                event.preventDefault();
                                const step = event.key === "ArrowRight" ? 16 : -16;
                                const nextWidth = clampColumnWidth(width + step, minWidth);
                                setColumnSizing((prev) => ({ ...prev, [colId]: nextWidth }));
                                flushSettings();
                              }}
                              className={cn(
                                "absolute top-0 right-0 h-full w-2 cursor-col-resize touch-none bg-transparent hover:bg-ring/40",
                                focusRingInset,
                              )}
                            />
                          ) : null}
                        </div>
                      </th>
                    );
                  })}
                </tr>
              ))}
            </thead>

            <tbody aria-label={loading ? t("table.loadingRowsAria") : undefined}>
              {loading ? (
                SKELETON_ROW_KEYS.map((skeletonKey) => (
                  <tr
                    key={skeletonKey}
                    data-slot="data-table-skeleton-row"
                    className="h-row border-b border-border bg-card"
                  >
                    {visibleColumns.map((col) => {
                      const meta = extractColumnMeta(col.columnDef.meta);
                      const stickyLeft = stickyLayout.leftOffsets[col.id];
                      const isSticky = stickyLeft !== undefined;
                      const isLastSticky = stickyLayout.lastStickyId === col.id;
                      const width = columnSizing[col.id] ?? meta.defaultWidth ?? col.getSize();
                      return (
                        <td
                          key={col.id}
                          style={{
                            width,
                            minWidth: width,
                            maxWidth: width,
                            ...(isSticky ? { left: stickyLeft } : {}),
                          }}
                          className={cn(
                            "h-row px-3 align-middle",
                            isSticky ? "bg-card md:sticky md:z-10" : "bg-card",
                            isLastSticky && "md:border-r md:border-border",
                          )}
                        >
                          <Skeleton className="h-4 w-3/4" />
                        </td>
                      );
                    })}
                  </tr>
                ))
              ) : (
                <>
                  {topPad > 0 ? (
                    <tr data-slot="data-table-spacer" aria-hidden="true">
                      <td
                        aria-hidden="true"
                        colSpan={visibleColumns.length}
                        style={{ height: topPad, padding: 0, border: 0 }}
                      />
                    </tr>
                  ) : null}
                  {virtualRows.map((virtualRow) => {
                    const row = rows[virtualRow.index];
                    if (row === undefined) return null;
                    const isSelected = row.getIsSelected();
                    return (
                      <tr
                        key={row.id}
                        aria-rowindex={virtualRow.index + 2}
                        data-slot="data-table-row"
                        data-row-id={row.id}
                        data-row-index={virtualRow.index}
                        data-state={isSelected ? "selected" : undefined}
                        className="group h-row border-b border-border bg-card motion-safe:transition-colors hover:bg-accent data-[state=selected]:bg-accent"
                      >
                        {row.getVisibleCells().map((cell) => {
                          const colId = cell.column.id;
                          const meta = extractColumnMeta(cell.column.columnDef.meta);
                          const width =
                            columnSizing[colId] ?? meta.defaultWidth ?? cell.column.getSize();
                          const stickyLeft = stickyLayout.leftOffsets[colId];
                          const isSticky = stickyLeft !== undefined;
                          const isLastSticky = stickyLayout.lastStickyId === colId;
                          const canOpenRow = onRowClick !== undefined && meta.interactive !== true;
                          const isRowTrigger = canOpenRow && rowTriggerColumnId === colId;
                          const cellContent = flexRender(
                            cell.column.columnDef.cell,
                            cell.getContext(),
                          );

                          return (
                            <td
                              key={cell.id}
                              data-column-id={colId}
                              data-sticky={isSticky ? "true" : undefined}
                              style={{
                                width,
                                minWidth: width,
                                maxWidth: width,
                                ...(isSticky ? { left: stickyLeft } : {}),
                              }}
                              onClick={
                                canOpenRow
                                  ? () => {
                                      if (dnd.wasRecentDrag() || resizingRef.current) return;
                                      onRowClick(row.original);
                                    }
                                  : undefined
                              }
                              onKeyDown={
                                canOpenRow && !isRowTrigger
                                  ? (event) => {
                                      if (event.key !== "Enter" && event.key !== " ") return;
                                      event.preventDefault();
                                      if (dnd.wasRecentDrag() || resizingRef.current) return;
                                      onRowClick(row.original);
                                    }
                                  : undefined
                              }
                              className={cn(
                                "h-row truncate px-3 align-middle whitespace-nowrap",
                                meta.numeric ? "text-right" : "text-left",
                                canOpenRow && "cursor-pointer",
                                isSticky &&
                                  "bg-card group-hover:bg-accent group-data-[state=selected]:bg-accent md:sticky md:z-10",
                                isLastSticky && "md:border-r md:border-border",
                              )}
                            >
                              {isRowTrigger ? (
                                <Button
                                  type="button"
                                  unstyled
                                  data-testid="table-row-open"
                                  onClick={(event) => {
                                    event.stopPropagation();
                                    if (dnd.wasRecentDrag() || resizingRef.current) return;
                                    onRowClick(row.original);
                                  }}
                                  className={cn(
                                    "block w-full cursor-pointer truncate rounded-md py-1 text-left",
                                    meta.numeric && "text-right",
                                    focusRingInset,
                                  )}
                                >
                                  {cellContent}
                                </Button>
                              ) : (
                                cellContent
                              )}
                            </td>
                          );
                        })}
                      </tr>
                    );
                  })}
                  {bottomPad > 0 ? (
                    <tr data-slot="data-table-spacer" aria-hidden="true">
                      <td
                        aria-hidden="true"
                        colSpan={visibleColumns.length}
                        style={{ height: bottomPad, padding: 0, border: 0 }}
                      />
                    </tr>
                  ) : null}
                </>
              )}
            </tbody>
          </table>
        </section>
      )}

      {selectedRows.length > 0 ? (
        <section
          aria-label={t("table.bulkBarAria")}
          data-slot="table-bulk-bar"
          className="fixed bottom-4 left-1/2 z-30 flex w-max max-w-[calc(100vw-2rem)] -translate-x-1/2 flex-wrap items-center gap-3 rounded-md border border-border bg-card px-4 py-2 text-sm text-foreground"
        >
          <span data-slot="table-bulk-count" className="font-medium tabular-nums">
            {t("table.selectedCount", { count: selectedRows.length })}
          </span>
          {bulkActions.map((action) =>
            "render" in action ? (
              <Fragment key={action.id}>{action.render(selectedRows)}</Fragment>
            ) : (
              <Button
                key={action.id}
                type="button"
                variant="outline"
                size="sm"
                onClick={() => action.onAction(selectedRows)}
              >
                {action.label}
              </Button>
            ),
          )}
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={() => table.resetRowSelection()}
            data-testid="table-bulk-clear"
          >
            <XIcon aria-hidden="true" />
            <span>{t("table.clearSelection")}</span>
          </Button>
        </section>
      ) : null}
    </div>
  );
}
