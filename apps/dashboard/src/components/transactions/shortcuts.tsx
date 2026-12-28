"use client";

import type { MessageKey } from "@sumdoor/i18n";
import { Kbd } from "@sumdoor/ui/components/kbd";
import { useTranslations } from "next-intl";
import { useQueryStates } from "nuqs";
import { useEffect, useRef } from "react";

import { TRANSACTION_SHEET, TRANSACTION_SHEET_PARAMS } from "../../lib/search-params/transactions";
import { DATA_TABLE_ROW_HEIGHT_PX } from "../tables/core";
import type { Transaction } from "./door-types";

export type TransactionShortcut = {
  readonly id: string;
  readonly key: string;
  readonly keyLabelKey: MessageKey;
  readonly descriptionKey: MessageKey;
};

const PREVIOUS = {
  id: "previous",
  key: "↑",
  keyLabelKey: "ledger.transactions.shortcuts.up",
  descriptionKey: "ledger.transactions.shortcuts.previous",
} as const;
const NEXT = {
  id: "next",
  key: "↓",
  keyLabelKey: "ledger.transactions.shortcuts.down",
  descriptionKey: "ledger.transactions.shortcuts.next",
} as const;
const CLOSE = {
  id: "close",
  key: "Esc",
  keyLabelKey: "ledger.transactions.shortcuts.escape",
  descriptionKey: "ledger.transactions.shortcuts.close",
} as const;
export const TRANSACTIONS_SHORTCUTS = [
  PREVIOUS,
  NEXT,
  {
    id: "open",
    key: "Enter",
    keyLabelKey: "ledger.transactions.shortcuts.enter",
    descriptionKey: "ledger.transactions.shortcuts.open",
  },
  {
    id: "previous_period",
    key: "[",
    keyLabelKey: "ledger.transactions.shortcuts.previousPeriodKey",
    descriptionKey: "ledger.transactions.shortcuts.previousPeriod",
  },
  {
    id: "next_period",
    key: "]",
    keyLabelKey: "ledger.transactions.shortcuts.nextPeriodKey",
    descriptionKey: "ledger.transactions.shortcuts.nextPeriod",
  },
] as const satisfies readonly TransactionShortcut[];

export const TRANSACTION_HELP_SHORTCUTS = [
  {
    id: "command",
    key: "⌘K",
    keyLabelKey: "ledger.transactions.shortcuts.commandKey",
    descriptionKey: "ledger.transactions.shortcuts.command",
  },
  ...TRANSACTIONS_SHORTCUTS,
  CLOSE,
] as const satisfies readonly TransactionShortcut[];

export type PeriodBounds = {
  readonly from: string;
  readonly to: string;
};

type ParsedDay = {
  readonly year: number;
  readonly month: number;
  readonly day: number;
};

const DAY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const MIN_YEAR = 1900;
const MAX_YEAR = 9999;
const DAY_MS = 86_400_000;

const isSupportedYear = (year: number) =>
  !Number.isNaN(year) && year >= MIN_YEAR && year <= MAX_YEAR;

function parseDay(value: string | null): ParsedDay | null {
  if (value === null) return null;
  const match = DAY_RE.exec(value);
  if (match === null) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (!isSupportedYear(year) || month < 1 || month > 12 || day < 1 || day > 31) return null;
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (
    probe.getUTCFullYear() !== year ||
    probe.getUTCMonth() !== month - 1 ||
    probe.getUTCDate() !== day
  ) {
    return null;
  }
  return { year, month, day };
}

const pad2 = (value: number) => String(value).padStart(2, "0");

const formatDay = ({ year, month, day }: ParsedDay) =>
  `${String(year).padStart(4, "0")}-${pad2(month)}-${pad2(day)}`;

const daysInMonth = (year: number, month: number) =>
  new Date(Date.UTC(year, month, 0)).getUTCDate();

function shiftMonths(
  year: number,
  month: number,
  deltaMonths: number,
): {
  readonly year: number;
  readonly month: number;
} {
  const total = year * 12 + (month - 1) + deltaMonths;
  return { year: Math.floor(total / 12), month: (((total % 12) + 12) % 12) + 1 };
}

function monthRange(year: number, month: number): PeriodBounds | null {
  if (!isSupportedYear(year)) return null;
  return {
    from: formatDay({ year, month, day: 1 }),
    to: formatDay({ year, month, day: daysInMonth(year, month) }),
  };
}

function addDays(day: ParsedDay, deltaDays: number): ParsedDay | null {
  const utc = new Date(Date.UTC(day.year, day.month - 1, day.day) + deltaDays * DAY_MS);
  const year = utc.getUTCFullYear();
  if (!isSupportedYear(year)) return null;
  return { year, month: utc.getUTCMonth() + 1, day: utc.getUTCDate() };
}

/**
 * Steps the active period backward (`-1` for `[`) or forward (`1` for `]`).
 * When no period is held in the URL, starts from the month of the newest loaded row (Open question 43).
 */
export function stepPeriod(
  current: { readonly from: string | null; readonly to: string | null },
  direction: -1 | 1,
  newestRowDate: string | null,
): PeriodBounds | null {
  const from = parseDay(current.from);
  const to = parseDay(current.to);
  const inverted =
    from !== null &&
    to !== null &&
    current.from !== null &&
    current.to !== null &&
    current.from > current.to;

  if (from !== null && to !== null && !inverted) {
    const wholeMonths = from.day === 1 && to.day === daysInMonth(to.year, to.month);
    if (wholeMonths) {
      const spanMonths = (to.year - from.year) * 12 + (to.month - from.month) + 1;
      const nextStart = shiftMonths(from.year, from.month, direction * spanMonths);
      const nextEnd = shiftMonths(to.year, to.month, direction * spanMonths);
      if (!isSupportedYear(nextStart.year) || !isSupportedYear(nextEnd.year)) return null;
      return {
        from: formatDay({ year: nextStart.year, month: nextStart.month, day: 1 }),
        to: formatDay({
          year: nextEnd.year,
          month: nextEnd.month,
          day: daysInMonth(nextEnd.year, nextEnd.month),
        }),
      };
    }
    const startMs = Date.UTC(from.year, from.month - 1, from.day);
    const endMs = Date.UTC(to.year, to.month - 1, to.day);
    const spanDays = Math.round((endMs - startMs) / DAY_MS) + 1;
    const nextFrom = addDays(from, direction * spanDays);
    const nextTo = addDays(to, direction * spanDays);
    if (nextFrom === null || nextTo === null) return null;
    return { from: formatDay(nextFrom), to: formatDay(nextTo) };
  }

  const anchor = !inverted ? (from ?? to ?? parseDay(newestRowDate)) : parseDay(newestRowDate);
  if (anchor === null) return null;
  const shifted = shiftMonths(anchor.year, anchor.month, direction);
  return monthRange(shifted.year, shifted.month);
}

const EDITING_TARGET =
  'input, textarea, select, [contenteditable=""], [contenteditable="true"], [contenteditable="plaintext-only"], [role="textbox"], [role="searchbox"], [role="combobox"], [role="listbox"], [role="menu"]';
const TEXT_OR_OVERLAY_TARGET = `${EDITING_TARGET}, [role="dialog"], [role="alertdialog"]`;

const OPEN_OVERLAY = [
  '[role="dialog"]',
  '[role="alertdialog"]',
  '[role="listbox"]',
  '[role="menu"]',
  '[data-slot="popover-content"][data-open]',
]
  .map((selector) => `${selector}:not([hidden]):not([aria-hidden="true"])`)
  .join(", ");

export type ShortcutTarget = {
  readonly isContentEditable?: boolean;
  readonly closest?: (selector: string) => unknown;
};

export type ShortcutDocument = {
  readonly querySelector: (selector: string) => unknown;
};

function hasElementGuard(value: unknown): value is ShortcutTarget {
  return typeof value === "object" && value !== null;
}

export function isShortcutBlocked(
  target: EventTarget | ShortcutTarget | null,
  doc: ShortcutDocument,
): boolean {
  if (hasElementGuard(target)) {
    if (target.isContentEditable === true) return true;
    if (typeof target.closest === "function" && target.closest(TEXT_OR_OVERLAY_TARGET) !== null) {
      return true;
    }
  }
  return doc.querySelector(OPEN_OVERLAY) !== null;
}

export function useTransactionsShortcuts({
  from,
  to,
  newestRowDate,
  onStep,
}: {
  readonly from: string | null;
  readonly to: string | null;
  readonly newestRowDate: string | null;
  readonly onStep: (next: PeriodBounds) => void;
}) {
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
      const direction = event.key === "[" ? -1 : event.key === "]" ? 1 : null;
      if (direction === null) return;
      if (isShortcutBlocked(event.target, document)) return;
      const next = stepPeriod({ from, to }, direction, newestRowDate);
      if (next === null) return;
      event.preventDefault();
      onStep(next);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
    };
  }, [from, newestRowDate, onStep, to]);
}

function ShortcutsFooter({
  keys,
  slot,
}: {
  readonly keys: readonly TransactionShortcut[];
  readonly slot: string;
}) {
  const t = useTranslations();
  return (
    <footer
      aria-label={t("ledger.transactions.shortcuts.footerAria")}
      data-slot={slot}
      className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-border pt-3 text-xs text-muted-foreground"
    >
      {keys.map(({ id, key, keyLabelKey, descriptionKey }) => (
        <span key={id} data-shortcut-id={id} className="inline-flex items-center gap-1.5">
          <Kbd label={t(keyLabelKey)}>{key}</Kbd>
          <span>{t(descriptionKey)}</span>
        </span>
      ))}
    </footer>
  );
}

export function TableShortcutsFooter() {
  return <ShortcutsFooter slot="transactions-shortcuts" keys={TRANSACTIONS_SHORTCUTS} />;
}

export function SheetShortcutsFooter({ inList }: { readonly inList: boolean }) {
  return (
    <ShortcutsFooter
      slot="transaction-sheet-shortcuts"
      keys={inList ? [PREVIOUS, NEXT, CLOSE] : [CLOSE]}
    />
  );
}

function activeTransactionDrawer() {
  const drawer = document
    .querySelector('[data-slot="transaction-sheet"]')
    ?.closest<HTMLElement>('[data-slot="drawer-content"][data-open]');
  if (!drawer) return null;
  for (const overlay of document.querySelectorAll(OPEN_OVERLAY)) {
    if (!overlay.contains(drawer)) return null;
  }
  return drawer;
}

const isDocumentTarget = (target: EventTarget | null) =>
  target === document.body || target === document.documentElement;

export function restoreSheetFocus() {
  const active = document.activeElement;
  if (!isDocumentTarget(active) && !active?.matches(":disabled")) return;
  activeTransactionDrawer()?.focus({ preventScroll: true });
}

function blockedInSheet(target: EventTarget | null) {
  const drawer = activeTransactionDrawer();
  if (!drawer || !(target instanceof Element)) return true;
  if (!isDocumentTarget(target) && !drawer.contains(target)) return true;
  return target.closest(EDITING_TARGET) !== null;
}

function focusRow(root: HTMLElement, id: string, index: number) {
  const viewport = Array.from(
    root.querySelectorAll<HTMLElement>(
      '[data-slot="data-table-scroll"], [data-slot="transaction-cards"]',
    ),
  ).find((node) => node.clientHeight > 0);
  if (!viewport) return;
  const focus = () => {
    const trigger = viewport.querySelector<HTMLElement>(
      `[data-row-id="${CSS.escape(id)}"] [data-testid="table-row-open"]`,
    );
    if (!trigger) return false;
    trigger.focus({ preventScroll: true });
    trigger.scrollIntoView({ block: "nearest", inline: "nearest" });
    const header = viewport.querySelector("thead");
    if (header && trigger.getBoundingClientRect().top < header.getBoundingClientRect().bottom) {
      viewport.scrollTop -= header.clientHeight;
    }
    return true;
  };
  if (focus()) return;
  const height =
    viewport.dataset.slot === "transaction-cards"
      ? viewport.scrollHeight /
        Number(viewport.querySelector("[aria-setsize]")?.getAttribute("aria-setsize"))
      : DATA_TABLE_ROW_HEIGHT_PX;
  viewport.scrollTop = index * height;
  requestAnimationFrame(() => {
    if (!focus()) requestAnimationFrame(focus);
  });
}

export function useTransactionNavigation(
  rows: readonly Transaction[],
  loadNext: () => Promise<Transaction | undefined>,
) {
  const root = useRef<HTMLDivElement>(null);
  const focused = useRef<string | null>(null);
  const [{ sheet, id }, setSheet] = useQueryStates(TRANSACTION_SHEET_PARAMS);
  const open = (row: Transaction) => {
    focused.current = row.id;
    void setSheet({ sheet: TRANSACTION_SHEET, id: row.id }, { history: "push" });
  };
  const detail = sheet === TRANSACTION_SHEET;
  const wasOpen = useRef(false);
  useEffect(() => {
    if (wasOpen.current && sheet === null && root.current) {
      const index = rows.findIndex((row) => row.id === focused.current);
      const row = rows[index];
      if (row) {
        requestAnimationFrame(() => {
          if (root.current) focusRow(root.current, row.id, index);
        });
      }
    }
    wasOpen.current = detail;
    if (detail) focused.current = id;
  }, [detail, id, rows, sheet]);

  useEffect(() => {
    if (sheet !== null && !detail) return;
    const onKeyDown = async (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        event.shiftKey ||
        event.isComposing
      )
        return;
      if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
      if (detail ? blockedInSheet(event.target) : isShortcutBlocked(event.target, document)) return;
      const target = event.target instanceof Element ? event.target : null;
      if (
        !detail &&
        target?.closest("button, a") &&
        !target.closest('[data-testid="table-row-open"]')
      )
        return;
      const current = detail
        ? id
        : (target?.closest<HTMLElement>("[data-row-id]")?.dataset.rowId ?? focused.current);
      const index = rows.findIndex((row) => row.id === current);
      if (detail && index === -1) return;
      event.preventDefault();
      const nextIndex = Math.max(0, index + (event.key === "ArrowDown" ? 1 : -1));
      const origin = window.location.href;
      const active = document.activeElement;
      const row = rows[nextIndex] ?? (await loadNext());
      if (
        !row ||
        !root.current ||
        window.location.href !== origin ||
        document.activeElement !== active
      )
        return;
      if (detail) {
        const drawer = activeTransactionDrawer();
        if (!drawer) return;
        drawer.focus({ preventScroll: true });
        void setSheet({ id: row.id }, { history: "replace" });
      } else {
        focusRow(root.current, row.id, nextIndex);
      }
      focused.current = row.id;
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [rows, detail, id, sheet, setSheet, loadNext]);
  return { root, open };
}
