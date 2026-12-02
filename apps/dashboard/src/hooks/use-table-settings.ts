"use client";

import type { ColumnOrderState, ColumnSizingState, VisibilityState } from "@tanstack/react-table";
import { useCallback, useEffect, useRef, useState } from "react";

import {
  formatTableSettingsCookieHeader,
  parseTableSettingsCookie,
  readCookieValueFromDocument,
  sanitizeTableSettings,
  serializeTableSettingsCookie,
  TABLE_SETTINGS_COOKIE,
  type TableColumnDefaults,
  type TableColumnSettings,
  updateTableSettingsStore,
} from "../lib/table-settings";

function writeTableSettingsCookie(tableId: string, next: TableColumnSettings): void {
  if (typeof document === "undefined") return;
  const currentRaw = readCookieValueFromDocument(document.cookie, TABLE_SETTINGS_COOKIE);
  const store = parseTableSettingsCookie(currentRaw);
  const updated = updateTableSettingsStore(store, tableId, next);
  const serialized = serializeTableSettingsCookie(updated);
  Reflect.set(document, "cookie", formatTableSettingsCookieHeader(serialized));
}

export function useTableSettings({
  tableId,
  initialSettings,
  defaults,
  debounceMs = 150,
}: {
  readonly tableId: string;
  readonly initialSettings: TableColumnSettings;
  readonly defaults: TableColumnDefaults;
  readonly debounceMs?: number;
}) {
  const [columnVisibility, setVisibilityState] = useState<VisibilityState>(() => ({
    ...initialSettings.visibility,
  }));
  const [columnSizing, setSizingState] = useState<ColumnSizingState>(() => ({
    ...initialSettings.sizing,
  }));
  const [columnOrder, setOrderState] = useState<ColumnOrderState>(() => [...initialSettings.order]);

  const latestRef = useRef<TableColumnSettings>(initialSettings);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const defaultsRef = useRef(defaults);

  useEffect(() => {
    defaultsRef.current = defaults;
  }, [defaults]);

  const flush = useCallback(() => {
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    writeTableSettingsCookie(tableId, latestRef.current);
  }, [tableId]);

  const scheduleWrite = useCallback(
    (next: TableColumnSettings, immediate: boolean) => {
      const clean = sanitizeTableSettings(next, defaultsRef.current);
      latestRef.current = clean;
      if (immediate) {
        flush();
        return;
      }
      if (timerRef.current !== null) clearTimeout(timerRef.current);
      timerRef.current = setTimeout(() => {
        timerRef.current = null;
        writeTableSettingsCookie(tableId, latestRef.current);
      }, debounceMs);
    },
    [debounceMs, flush, tableId],
  );

  useEffect(() => {
    const onBeforeUnload = () => {
      if (timerRef.current !== null) flush();
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => {
      window.removeEventListener("beforeunload", onBeforeUnload);
      if (timerRef.current !== null) flush();
    };
  }, [flush]);

  const setColumnVisibility = useCallback(
    (updater: VisibilityState | ((prev: VisibilityState) => VisibilityState)) => {
      const nextVis =
        typeof updater === "function" ? updater({ ...latestRef.current.visibility }) : updater;
      const clean = sanitizeTableSettings(
        { ...latestRef.current, visibility: nextVis },
        defaultsRef.current,
      );
      latestRef.current = clean;
      setVisibilityState({ ...clean.visibility });
      scheduleWrite(clean, true);
    },
    [scheduleWrite],
  );

  const setColumnSizing = useCallback(
    (updater: ColumnSizingState | ((prev: ColumnSizingState) => ColumnSizingState)) => {
      const raw =
        typeof updater === "function" ? updater({ ...latestRef.current.sizing }) : updater;
      const clean = sanitizeTableSettings(
        { ...latestRef.current, sizing: raw },
        defaultsRef.current,
      );
      latestRef.current = clean;
      setSizingState({ ...clean.sizing });
      scheduleWrite(clean, false);
    },
    [scheduleWrite],
  );

  const setColumnOrder = useCallback(
    (updater: ColumnOrderState | ((prev: ColumnOrderState) => ColumnOrderState)) => {
      const raw = typeof updater === "function" ? updater([...latestRef.current.order]) : updater;
      const clean = sanitizeTableSettings(
        { ...latestRef.current, order: raw },
        defaultsRef.current,
      );
      latestRef.current = clean;
      setOrderState([...clean.order]);
      scheduleWrite(clean, true);
    },
    [scheduleWrite],
  );

  const resetSettings = useCallback(() => {
    const clean = sanitizeTableSettings(undefined, defaultsRef.current);
    setVisibilityState({ ...clean.visibility });
    setSizingState({ ...clean.sizing });
    setOrderState([...clean.order]);
    scheduleWrite(clean, true);
  }, [scheduleWrite]);

  return {
    columnVisibility,
    columnSizing,
    columnOrder,
    setColumnVisibility,
    setColumnSizing,
    setColumnOrder,
    resetSettings,
    flushSettings: flush,
  };
}
