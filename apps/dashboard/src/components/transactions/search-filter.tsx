"use client";

import { type MessageKey, TRANSACTION_STATUS_MESSAGE_KEYS } from "@sumdoor/i18n";
import { Button, buttonVariants } from "@sumdoor/ui/components/button";
import { Checkbox } from "@sumdoor/ui/components/checkbox";
import { ChevronDownIcon, SearchIcon, XIcon } from "@sumdoor/ui/components/icons";
import { Input } from "@sumdoor/ui/components/input";
import { Label } from "@sumdoor/ui/components/label";
import { Popover, PopoverContent, PopoverTrigger } from "@sumdoor/ui/components/popover";
import { RadioGroup, RadioGroupItem } from "@sumdoor/ui/components/radio-group";
import { useQuery } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import {
  type KeyboardEvent,
  type ReactNode,
  type Ref,
  useEffect,
  useId,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from "react";

import {
  FIRST_LEDGER_DATE,
  isFiltered,
  isLedgerDate,
  LAST_LEDGER_DATE,
  NO_FILTERS,
  searchTextOf,
  TRANSACTION_FLOW_TYPE_VALUES,
  TRANSACTION_KIND_VALUES,
  TRANSACTION_STATUS_VALUES,
  type TransactionKindValue,
  type TransactionsParams,
  type TransactionsQuery,
} from "../../lib/search-params/transactions";
import { useTRPC } from "../../trpc/client";
import { hasCurrency } from "../accounts/has-currency";
import { calendarDate } from "../accounts/history-start";
import { FlowTypeChip, FlowTypeWord } from "../categories/flow-type-chip";
import { FLOW_TYPE_MESSAGE_KEYS } from "../categories/messages";
import {
  type FilterPlaceProps,
  type ListActionProps,
  rowsAt,
  type TransactionPlaceRow,
} from "./registry";

const SEARCH_DEBOUNCE_MS = 200;
const NO_ROWS: readonly never[] = [];

export const KIND_MESSAGE_KEYS = {
  standard: "ledger.transactions.kind.standard",
  transfer: "ledger.transactions.kind.transfer",
  cc_payment: "ledger.transactions.kind.ccPayment",
  cash_advance: "ledger.transactions.kind.cashAdvance",
  balance_transfer: "ledger.transactions.kind.balanceTransfer",
  loan_payment: "ledger.transactions.kind.loanPayment",
  cash_withdrawal: "ledger.transactions.kind.cashWithdrawal",
  refund: "ledger.transactions.kind.refund",
  loan_interest: "ledger.transactions.kind.loanInterest",
  adjustment: "ledger.transactions.kind.adjustment",
} as const satisfies Record<TransactionKindValue, MessageKey>;

export type SearchHistoryMode = "push" | "replace";

export type SetTransactionsParamsOptions = {
  readonly history?: SearchHistoryMode;
};

export type SetTransactionsParams = (
  patch: Partial<{ [K in keyof TransactionsParams]: TransactionsParams[K] | null }>,
  options?: SetTransactionsParamsOptions,
) => void;

export type ScheduleTimer = (callback: () => void, ms: number) => () => void;

const defaultSchedule: ScheduleTimer = (callback, ms) => {
  const handle = setTimeout(callback, ms);
  return () => clearTimeout(handle);
};

export type SearchDraft = {
  readonly base: string | null;
  readonly pendingBase?: string | null;
  readonly value: string;
};

export function reconcileSearchDraft(
  draft: SearchDraft | null,
  committed: string | null,
): SearchDraft | null {
  if (draft === null) return null;
  if (draft.base === committed) return draft;
  if (draft.pendingBase !== undefined && draft.pendingBase === committed) {
    return draft.value === (committed ?? "") ? null : { base: committed, value: draft.value };
  }
  return null;
}

export function resolveSearchDraft(draft: SearchDraft | null, committed: string | null): string {
  return reconcileSearchDraft(draft, committed)?.value ?? committed ?? "";
}

export type SearchCommitterOptions = {
  readonly delayMs?: number;
  readonly schedule?: ScheduleTimer;
  readonly getCommitted?: () => string | null;
  readonly onDraft?: (draft: SearchDraft | null) => void;
  readonly onCommit?: (next: string | null, history: SearchHistoryMode) => void;
};

export function createSearchCommitter(options: SearchCommitterOptions) {
  const delayMs = options.delayMs ?? SEARCH_DEBOUNCE_MS;
  const schedule = options.schedule ?? defaultSchedule;
  let cancelTimer: (() => void) | null = null;
  let draft: string | null = null;
  let initialized = false;
  let lastUrlCommitted: string | null = null;
  let lastCommitted: string | null = null;
  let syncedCommit: ((next: string | null, history: SearchHistoryMode) => void) | undefined =
    options.onCommit;

  const clearPending = () => {
    if (cancelTimer !== null) {
      cancelTimer();
      cancelTimer = null;
    }
  };

  const currentCommitted = () =>
    options.getCommitted === undefined ? lastCommitted : options.getCommitted();

  const flush = (raw: string, history: SearchHistoryMode) => {
    clearPending();
    const trimmed = raw.trim();
    const next = trimmed.length === 0 ? null : trimmed;
    const committed = currentCommitted();
    if (history === "replace") {
      const base = initialized ? lastUrlCommitted : committed;
      const hasEdgeWhitespace = raw !== (next ?? "");
      draft = hasEdgeWhitespace ? raw : null;
      if (committed !== next) {
        if (next !== base) {
          options.onDraft?.({ base, pendingBase: next, value: raw });
        } else {
          options.onDraft?.(hasEdgeWhitespace ? { base, value: raw } : null);
        }
        lastCommitted = next;
        syncedCommit?.(next, history);
      } else if (!hasEdgeWhitespace && next === base) {
        options.onDraft?.(null);
      }
      return;
    }
    draft = null;
    options.onDraft?.(null);
    if (committed !== next) {
      lastCommitted = next;
      syncedCommit?.(next, history);
    }
  };

  return {
    sync(
      committed: string | null,
      onCommit: (next: string | null, history: SearchHistoryMode) => void,
    ) {
      syncedCommit = onCommit;
      if (!initialized) {
        initialized = true;
        lastUrlCommitted = committed;
        lastCommitted = committed;
        return;
      }
      if (committed !== lastUrlCommitted) {
        lastUrlCommitted = committed;
        if (committed !== lastCommitted) {
          clearPending();
          draft = null;
          lastCommitted = committed;
        }
      }
    },
    change(raw: string) {
      draft = raw;
      const base = initialized ? lastUrlCommitted : currentCommitted();
      const pendingBase = currentCommitted();
      options.onDraft?.(
        pendingBase !== base ? { base, pendingBase, value: raw } : { base, value: raw },
      );
      clearPending();
      cancelTimer = schedule(() => {
        cancelTimer = null;
        flush(raw, "replace");
      }, delayMs);
    },
    commit(raw: string) {
      flush(raw, "push");
    },
    blur(relatedTarget?: SearchBlurTarget) {
      if (isSearchClearTarget(relatedTarget ?? null)) {
        return;
      }
      if (draft !== null) {
        flush(draft, "push");
      }
    },
    clear() {
      clearPending();
      draft = null;
      options.onDraft?.(null);
    },
    dispose() {
      clearPending();
    },
  };
}

export type SearchBlurTarget =
  EventTarget | { readonly closest?: (selector: string) => unknown } | null;

export function isSearchClearTarget(target: SearchBlurTarget): boolean {
  if (typeof target !== "object" || target === null) return false;
  return "closest" in target && typeof target.closest === "function"
    ? target.closest("[data-clear-filters]") !== null
    : false;
}

type FilterChipAfter = Extract<TransactionPlaceRow, { readonly place: "filter_chip" }>["after"];

function FilterChipSlot({
  after,
  places,
  placeProps,
}: {
  readonly after: FilterChipAfter;
  readonly places: readonly TransactionPlaceRow[];
  readonly placeProps: FilterPlaceProps;
}) {
  return rowsAt("filter_chip", places)
    .filter((row) => row.after === after)
    .map(({ id, component: Row }) => <Row key={id} {...placeProps} />);
}

function ListActionSlot({
  places,
  placeProps,
}: {
  readonly places: readonly TransactionPlaceRow[];
  readonly placeProps: ListActionProps;
}) {
  return rowsAt("list_action", places)
    .filter((row) => row.after === "filters")
    .map(({ id, component: Row }) => <Row key={id} {...placeProps} />);
}

function RemovableChip({
  filterKey,
  valueKey,
  text,
  removeAria,
  searchClear,
  onRemove,
}: {
  readonly filterKey: string;
  readonly valueKey: string;
  readonly text: string;
  readonly removeAria: string;
  readonly searchClear?: boolean;
  readonly onRemove: () => void;
}) {
  return (
    <span
      data-slot="filter-chip"
      data-filter-chip={filterKey}
      data-filter-value={valueKey}
      className="inline-flex h-7 shrink-0 items-center gap-1 rounded-md border border-border bg-card pl-2 pr-1 text-xs font-medium text-foreground"
    >
      <span>{text}</span>
      <Button
        type="button"
        variant="ghost"
        size="chip"
        className="size-5 px-0 text-muted-foreground hover:text-foreground"
        aria-label={removeAria}
        data-clear-filters={searchClear === true ? "true" : undefined}
        onMouseDown={searchClear === true ? (event) => event.preventDefault() : undefined}
        onClick={onRemove}
      >
        <XIcon aria-hidden="true" />
      </Button>
    </span>
  );
}

function FilterMenu({
  filterKey,
  title,
  count,
  open,
  onOpenChange,
  children,
}: {
  readonly filterKey: string;
  readonly title: string;
  readonly count: number;
  readonly open?: boolean;
  readonly onOpenChange?: (open: boolean) => void;
  readonly children: ReactNode;
}) {
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger
        data-filter-trigger={filterKey}
        className={buttonVariants({ variant: "outline", size: "sm" })}
      >
        <span>{title}</span>
        {count > 0 ? (
          <span className="font-mono text-xs text-muted-foreground tabular-nums">{count}</span>
        ) : null}
        <ChevronDownIcon aria-hidden="true" />
      </PopoverTrigger>
      <PopoverContent align="start" className="w-64 space-y-2 p-3">
        {children}
      </PopoverContent>
    </Popover>
  );
}

function toggleValue<T extends string>(current: readonly T[] | null, value: T): T[] | null {
  const list = current ?? [];
  const next = list.includes(value) ? list.filter((entry) => entry !== value) : [...list, value];
  return next.length === 0 ? null : next;
}

function removeValue<T extends string>(current: readonly T[] | null, value: T): T[] | null {
  if (current === null) return null;
  const next = current.filter((entry) => entry !== value);
  return next.length === 0 ? null : next;
}

export type PeriodCommitted = {
  readonly from: string | null;
  readonly to: string | null;
};

export const PERIOD_BAD_INPUT = { kind: "bad_input" } as const;

export type PeriodBadInput = typeof PERIOD_BAD_INPUT;

export type PeriodDraftValue = string | PeriodBadInput | null;

export type PeriodDraft = {
  readonly from: PeriodDraftValue;
  readonly to: PeriodDraftValue;
};

export type PeriodDraftState = {
  readonly key: string;
  readonly draft: PeriodDraft;
} | null;

export type PeriodPatch = {
  readonly from?: string | null;
  readonly to?: string | null;
};

export type PeriodTransition = {
  readonly draft: PeriodDraft;
  readonly patch: PeriodPatch | null;
};

export const EMPTY_PERIOD_DRAFT: PeriodDraft = { from: null, to: null };

export function isBadPeriodInput(value: PeriodDraftValue): value is PeriodBadInput {
  return value !== null && typeof value === "object" && value.kind === "bad_input";
}

export function periodKeyOf(committed: PeriodCommitted): string {
  return `${committed.from ?? ""}..${committed.to ?? ""}`;
}

export function toPeriodDraftState(key: string, draft: PeriodDraft): PeriodDraftState {
  return draft.from === null && draft.to === null ? null : { key, draft };
}

export function reconcilePeriodDraftState(
  state: PeriodDraftState,
  committed: PeriodCommitted,
): PeriodDraftState {
  return state !== null && state.key === periodKeyOf(committed) ? state : null;
}

function resolvePeriodField(draftValue: PeriodDraftValue, committedValue: string | null): string {
  if (draftValue === null) return committedValue ?? "";
  if (isBadPeriodInput(draftValue)) return "";
  return draftValue;
}

export function resolvePeriodDraft(
  state: PeriodDraftState,
  committed: PeriodCommitted,
): { readonly from: string; readonly to: string } {
  const active = reconcilePeriodDraftState(state, committed)?.draft ?? null;
  return {
    from: resolvePeriodField(active?.from ?? null, committed.from),
    to: resolvePeriodField(active?.to ?? null, committed.to),
  };
}

export function sanitizePeriod(from: string | null, to: string | null): PeriodCommitted {
  const validFrom = from !== null && isLedgerDate(from) ? from : null;
  const validTo = to !== null && isLedgerDate(to) ? to : null;
  const inverted = validFrom !== null && validTo !== null && validFrom > validTo;
  return {
    from: inverted ? null : validFrom,
    to: inverted ? null : validTo,
  };
}

export function applyPeriodInputChange(
  draft: PeriodDraft,
  committed: PeriodCommitted,
  field: "from" | "to",
  rawValue: string,
  badInput = false,
): PeriodTransition {
  if (badInput) {
    const held: PeriodDraft =
      field === "from" ? { ...draft, from: PERIOD_BAD_INPUT } : { ...draft, to: PERIOD_BAD_INPUT };
    return { draft: held, patch: null };
  }

  const held: PeriodDraft =
    field === "from" ? { ...draft, from: rawValue } : { ...draft, to: rawValue };

  if (rawValue !== "" && !isLedgerDate(rawValue)) {
    return { draft: held, patch: null };
  }

  const otherField = field === "from" ? "to" : "from";
  const otherDraft = draft[otherField];
  if (
    isBadPeriodInput(otherDraft) ||
    (otherDraft !== null && otherDraft !== "" && !isLedgerDate(otherDraft))
  ) {
    return { draft: held, patch: null };
  }

  const fieldValue = rawValue === "" ? null : rawValue;
  const otherValue =
    otherDraft !== null ? (otherDraft === "" ? null : otherDraft) : committed[otherField];

  const candidateFrom = field === "from" ? fieldValue : otherValue;
  const candidateTo = field === "to" ? fieldValue : otherValue;

  if (candidateFrom !== null && candidateTo !== null && candidateFrom > candidateTo) {
    return { draft: held, patch: null };
  }

  if (candidateFrom === committed.from && candidateTo === committed.to) {
    return { draft: EMPTY_PERIOD_DRAFT, patch: null };
  }

  return {
    draft: EMPTY_PERIOD_DRAFT,
    patch: { from: candidateFrom, to: candidateTo },
  };
}

export function applyPeriodClearedBadInput(
  draft: PeriodDraft,
  committed: PeriodCommitted,
  field: "from" | "to",
  rawValue: string,
  badInput: boolean,
): PeriodTransition | null {
  if (!isBadPeriodInput(draft[field]) || rawValue !== "" || badInput) {
    return null;
  }
  return applyPeriodInputChange(draft, committed, field, "", false);
}

export function applyPeriodInputBlur(
  draft: PeriodDraft,
  committed: PeriodCommitted,
  field: "from" | "to",
  rawValue: string,
  badInput: boolean,
): PeriodTransition {
  const cleared = applyPeriodClearedBadInput(draft, committed, field, rawValue, badInput);
  if (cleared !== null) {
    return cleared;
  }
  const value = draft[field];
  if (badInput) {
    if (value === null) return { draft, patch: null };
    return {
      draft: field === "from" ? { ...draft, from: null } : { ...draft, to: null },
      patch: null,
    };
  }
  if (value === null || (typeof value === "string" && isLedgerDate(value))) {
    return { draft, patch: null };
  }
  return {
    draft: field === "from" ? { ...draft, from: null } : { ...draft, to: null },
    patch: null,
  };
}

export function PeriodPopover({
  from,
  to,
  open,
  onChange,
}: {
  readonly from: string | null;
  readonly to: string | null;
  readonly open?: boolean;
  readonly onChange: (patch: { from?: string | null; to?: string | null }) => void;
}) {
  const t = useTranslations("ledger.transactions.filter");
  const fromId = useId();
  const toId = useId();
  const committed = sanitizePeriod(from, to);
  const activeCount = committed.from !== null || committed.to !== null ? 1 : 0;
  const periodKey = periodKeyOf(committed);
  const [draftState, setDraftState] = useState<PeriodDraftState>(null);
  const latestDraftRef = useRef<PeriodDraftState>(null);

  const syncedState = reconcilePeriodDraftState(draftState, committed);
  if (syncedState !== draftState) {
    setDraftState(syncedState);
  }

  useEffect(() => {
    if (latestDraftRef.current !== null && latestDraftRef.current.key !== periodKey) {
      latestDraftRef.current = null;
    }
  }, [periodKey]);

  useEffect(() => {
    const onPopState = () => {
      latestDraftRef.current = null;
      setDraftState(null);
    };
    window.addEventListener("popstate", onPopState);
    return () => {
      window.removeEventListener("popstate", onPopState);
    };
  }, []);

  const values = resolvePeriodDraft(syncedState, committed);

  const readCurrentDraft = (): PeriodDraft =>
    reconcilePeriodDraftState(latestDraftRef.current, committed)?.draft ?? EMPTY_PERIOD_DRAFT;

  const commitTransition = (next: PeriodTransition) => {
    const nextState = toPeriodDraftState(periodKey, next.draft);
    latestDraftRef.current = nextState;
    setDraftState(nextState);
    if (next.patch !== null) onChange(next.patch);
  };

  const handleDateChange = (field: "from" | "to", rawValue: string, badInput = false) => {
    commitTransition(
      applyPeriodInputChange(readCurrentDraft(), committed, field, rawValue, badInput),
    );
  };

  const handleClearedBadInput = (field: "from" | "to", input: HTMLInputElement) => {
    const cleared = applyPeriodClearedBadInput(
      readCurrentDraft(),
      committed,
      field,
      input.value,
      input.validity.badInput,
    );
    if (cleared !== null) {
      commitTransition(cleared);
    }
  };

  const handleDateBlur = (field: "from" | "to", input: HTMLInputElement) => {
    const rawValue = input.value;
    const badInput = input.validity.badInput;
    if (badInput) {
      input.value = committed[field] ?? "";
    }
    const currentDraft = readCurrentDraft();
    const next = applyPeriodInputBlur(currentDraft, committed, field, rawValue, badInput);
    if (next.draft !== currentDraft || next.patch !== null) {
      commitTransition(next);
    }
  };

  const handleOpenChange = (nextOpen: boolean) => {
    if (!nextOpen) {
      latestDraftRef.current = null;
      setDraftState(null);
    }
  };

  return (
    <FilterMenu
      filterKey="period"
      title={t("period")}
      count={activeCount}
      open={open}
      onOpenChange={handleOpenChange}
    >
      <div className="space-y-3">
        <div className="space-y-1">
          <Label htmlFor={fromId} className="text-xs text-muted-foreground">
            {t("fromDate")}
          </Label>
          <Input
            id={fromId}
            type="date"
            min={FIRST_LEDGER_DATE}
            max={LAST_LEDGER_DATE}
            value={values.from}
            onInput={(event) => handleClearedBadInput("from", event.currentTarget)}
            onChange={(event) =>
              handleDateChange(
                "from",
                event.currentTarget.value,
                event.currentTarget.validity.badInput,
              )
            }
            onKeyUp={(event) => handleClearedBadInput("from", event.currentTarget)}
            onBlur={(event) => handleDateBlur("from", event.currentTarget)}
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor={toId} className="text-xs text-muted-foreground">
            {t("toDate")}
          </Label>
          <Input
            id={toId}
            type="date"
            min={FIRST_LEDGER_DATE}
            max={LAST_LEDGER_DATE}
            value={values.to}
            onInput={(event) => handleClearedBadInput("to", event.currentTarget)}
            onChange={(event) =>
              handleDateChange(
                "to",
                event.currentTarget.value,
                event.currentTarget.validity.badInput,
              )
            }
            onKeyUp={(event) => handleClearedBadInput("to", event.currentTarget)}
            onBlur={(event) => handleDateBlur("to", event.currentTarget)}
          />
        </div>
        {activeCount > 0 ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="w-full justify-start"
            onClick={() => {
              latestDraftRef.current = null;
              setDraftState(null);
              onChange({ from: null, to: null });
            }}
          >
            {t("clearPeriod")}
          </Button>
        ) : null}
      </div>
    </FilterMenu>
  );
}

export function CategoryChip({ query, onUpdate }: FilterPlaceProps) {
  const t = useTranslations();
  const trpc = useTRPC();
  const result = useQuery(
    trpc.categories.list.queryOptions(undefined, { enabled: !!query.categoryId }),
  );
  const categories = result.data?.state === "ready" ? result.data.data : [];
  return query.categoryId?.map((id) => {
    const name =
      categories.find((category) => category.id === id)?.name ?? t("transactions.unknownCategory");
    return (
      <RemovableChip
        key={id}
        filterKey="category"
        valueKey={id}
        text={t("transactions.categoryFilter", { name })}
        removeAria={t("ledger.transactions.filter.removeChip", { value: name })}
        onRemove={() => onUpdate({ category: removeValue(query.categoryId ?? null, id) })}
      />
    );
  });
}

export function TransferChip({ query, onUpdate }: FilterPlaceProps) {
  const t = useTranslations("ledger.transactions.filter");
  if (query.transfer === undefined) return null;
  const text = query.transfer ? t("transferTrue") : t("transferFalse");
  return (
    <RemovableChip
      filterKey="transfer"
      valueKey={String(query.transfer)}
      text={text}
      removeAria={t("removeChip", { value: text })}
      onRemove={() => onUpdate({ transfer: null })}
    />
  );
}

function BooleanPopover({
  field,
  value,
  onChange,
}: {
  readonly field: "synthetic" | "transfer";
  readonly value: boolean | null;
  readonly onChange: (next: boolean | null) => void;
}) {
  const t = useTranslations("ledger.transactions.filter");
  const baseId = useId();
  const selected = value === null ? "all" : value ? "true" : "false";
  const choices = [
    { key: "all", text: t("syntheticAll") },
    { key: "true", text: field === "synthetic" ? t("syntheticTrue") : t("transferTrue") },
    { key: "false", text: field === "synthetic" ? t("syntheticFalse") : t("transferFalse") },
  ] as const;

  return (
    <FilterMenu
      filterKey={field}
      title={field === "transfer" ? t("transfer") : t("synthetic")}
      count={value === null ? 0 : 1}
    >
      <RadioGroup
        value={selected}
        onValueChange={(next) => {
          if (next === "true") onChange(true);
          else if (next === "false") onChange(false);
          else onChange(null);
        }}
      >
        {choices.map(({ key, text }) => {
          const itemId = `${baseId}-${key}`;
          return (
            <Label
              key={key}
              htmlFor={itemId}
              className="flex cursor-pointer items-center gap-2 font-normal text-sm text-foreground"
            >
              <RadioGroupItem id={itemId} value={key} />
              <span>{text}</span>
            </Label>
          );
        })}
      </RadioGroup>
    </FilterMenu>
  );
}

function CheckboxOptions<T extends string>({
  groupKey,
  options,
  selected,
  emptyMessage,
  onToggle,
}: {
  readonly groupKey: string;
  readonly options: readonly { readonly value: T; readonly content: ReactNode }[];
  readonly selected: readonly T[] | null;
  readonly emptyMessage?: string;
  readonly onToggle: (value: T) => void;
}) {
  const baseId = useId();
  if (options.length === 0) {
    return emptyMessage === undefined ? null : (
      <p className="text-xs text-muted-foreground">{emptyMessage}</p>
    );
  }
  const active = new Set(selected ?? []);
  return (
    <div className="max-h-60 space-y-2 overflow-y-auto pr-1">
      {options.map(({ value, content }) => {
        const optionId = `${baseId}-${groupKey}-${value}`;
        return (
          <Label
            key={value}
            htmlFor={optionId}
            className="flex cursor-pointer items-center gap-2 font-normal text-sm text-foreground"
          >
            <Checkbox
              id={optionId}
              checked={active.has(value)}
              onCheckedChange={() => onToggle(value)}
            />
            <span className="flex min-w-0 items-center gap-1.5">{content}</span>
          </Label>
        );
      })}
    </div>
  );
}

export function SearchFilter({
  params,
  query,
  locale,
  places,
  onUpdate,
  clearSearchRef,
}: {
  readonly params: TransactionsParams;
  readonly query: TransactionsQuery;
  readonly locale: string;
  readonly places: readonly TransactionPlaceRow[];
  readonly onUpdate: SetTransactionsParams;
  readonly clearSearchRef?: Ref<() => void>;
}) {
  const t = useTranslations();
  const trpc = useTRPC();
  const accountsRead = useQuery(trpc.accounts.list.queryOptions());
  const tagsRead = useQuery(trpc.tags.list.queryOptions());
  const optionsRead = useQuery(trpc.profile.options.queryOptions());

  const accounts = accountsRead.data?.data ?? NO_ROWS;
  const tags = tagsRead.data?.state === "ready" ? tagsRead.data.data : NO_ROWS;

  const accountNames = useMemo(
    () => new Map(accounts.map(({ id, name }) => [id, name])),
    [accounts],
  );
  const tagNames = useMemo(() => new Map(tags.map(({ id, name }) => [id, name])), [tags]);

  const currencies = useMemo(() => {
    const codes = new Set<string>();
    for (const account of accounts) {
      if (hasCurrency(account)) codes.add(account.currency);
    }
    for (const code of query.currency ?? []) codes.add(code);
    if (codes.size === 0) {
      for (const { code } of optionsRead.data?.currencies ?? []) codes.add(code);
    }
    return [...codes].sort();
  }, [accounts, optionsRead.data?.currencies, query.currency]);

  const searchText = searchTextOf(params);
  const committedQ = params.q ?? null;
  const [draft, setDraft] = useState<SearchDraft | null>(null);
  const [committer] = useState(() => createSearchCommitter({ onDraft: setDraft }));

  const reconciledDraft = reconcileSearchDraft(draft, committedQ);
  if (reconciledDraft !== draft) {
    setDraft(reconciledDraft);
  }

  useImperativeHandle(
    clearSearchRef,
    () => () => {
      committer.clear();
    },
    [committer],
  );

  useEffect(() => {
    committer.sync(committedQ, (next, history) => onUpdate({ q: next }, { history }));
  }, [committer, committedQ, onUpdate]);

  useEffect(() => {
    const onPopState = () => {
      committer.clear();
    };
    window.addEventListener("popstate", onPopState);
    return () => {
      window.removeEventListener("popstate", onPopState);
      committer.dispose();
    };
  }, [committer]);

  const inputValue = resolveSearchDraft(reconciledDraft, committedQ);

  const commitSearch = (raw: string) => {
    committer.commit(raw);
  };

  const handleSearchChange = (next: string) => {
    committer.change(next);
  };

  const handleSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter") {
      event.preventDefault();
      commitSearch(inputValue);
    } else if (event.key === "Escape" && inputValue.length > 0) {
      event.preventDefault();
      commitSearch("");
    }
  };

  const placeProps: FilterPlaceProps = { query, searchText, onUpdate };
  const hasFilters = isFiltered(query, searchText);

  const periodText = (() => {
    if (query.dateFrom !== undefined && query.dateTo !== undefined) {
      return t("ledger.transactions.filter.periodRange", {
        from: calendarDate(query.dateFrom, locale),
        to: calendarDate(query.dateTo, locale),
      });
    }
    if (query.dateFrom !== undefined) {
      return t("ledger.transactions.filter.periodFrom", {
        from: calendarDate(query.dateFrom, locale),
      });
    }
    if (query.dateTo !== undefined) {
      return t("ledger.transactions.filter.periodTo", {
        to: calendarDate(query.dateTo, locale),
      });
    }
    return null;
  })();

  return (
    <div data-slot="transactions-search-filter" className="space-y-3">
      <section
        aria-label={t("ledger.transactions.filter.controlsAria")}
        className="flex flex-wrap items-center gap-2"
      >
        <div className="relative min-w-52 flex-1 sm:max-w-72" data-slot="transactions-search">
          <SearchIcon
            aria-hidden="true"
            className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            type="search"
            value={inputValue}
            onChange={(event) => handleSearchChange(event.target.value)}
            onKeyDown={handleSearchKeyDown}
            onBlur={(event) => {
              committer.blur(event.relatedTarget);
            }}
            placeholder={t("ledger.transactions.filter.searchPlaceholder")}
            aria-label={t("ledger.transactions.filter.searchAria")}
            className="h-8 pr-8 pl-8 text-sm"
          />
          {inputValue.length > 0 ? (
            <Button
              type="button"
              variant="ghost"
              size="chip"
              aria-label={t("ledger.transactions.filter.clearSearch")}
              data-clear-filters="true"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => {
                committer.clear();
                commitSearch("");
              }}
              className="absolute top-1/2 right-1 size-6 -translate-y-1/2 px-0 text-muted-foreground hover:text-foreground"
            >
              <XIcon aria-hidden="true" />
            </Button>
          ) : null}
        </div>

        <PeriodPopover
          from={query.dateFrom ?? null}
          to={query.dateTo ?? null}
          onChange={(patch) => onUpdate(patch)}
        />

        <FilterMenu
          filterKey="account"
          title={t("ledger.transactions.filter.account")}
          count={query.accountId?.length ?? 0}
        >
          <CheckboxOptions
            groupKey="account"
            selected={query.accountId ?? null}
            emptyMessage={t("ledger.transactions.filter.noAccounts")}
            options={accounts.map(({ id, name }) => ({ value: id, content: name }))}
            onToggle={(id) => onUpdate({ account: toggleValue(query.accountId ?? null, id) })}
          />
        </FilterMenu>

        <FilterMenu
          filterKey="currency"
          title={t("ledger.transactions.filter.currency")}
          count={query.currency?.length ?? 0}
        >
          <CheckboxOptions
            groupKey="currency"
            selected={query.currency ?? null}
            options={currencies.map((code) => ({ value: code, content: code }))}
            onToggle={(code) => onUpdate({ currency: toggleValue(query.currency ?? null, code) })}
          />
        </FilterMenu>

        <FilterMenu
          filterKey="flow_type"
          title={t("ledger.transactions.filter.flowType")}
          count={query.flowType?.length ?? 0}
        >
          <CheckboxOptions
            groupKey="flow-type"
            selected={query.flowType ?? null}
            options={TRANSACTION_FLOW_TYPE_VALUES.map((flowType) => ({
              value: flowType,
              content: <FlowTypeWord flowType={flowType} />,
            }))}
            onToggle={(flowType) =>
              onUpdate({ flowType: toggleValue(query.flowType ?? null, flowType) })
            }
          />
        </FilterMenu>

        <FilterMenu
          filterKey="kind"
          title={t("ledger.transactions.filter.kind")}
          count={query.kind?.length ?? 0}
        >
          <CheckboxOptions
            groupKey="kind"
            selected={query.kind ?? null}
            options={TRANSACTION_KIND_VALUES.map((kind) => ({
              value: kind,
              content: t(KIND_MESSAGE_KEYS[kind]),
            }))}
            onToggle={(kind) => onUpdate({ kind: toggleValue(query.kind ?? null, kind) })}
          />
        </FilterMenu>

        <FilterMenu
          filterKey="status"
          title={t("ledger.transactions.filter.status")}
          count={query.status?.length ?? 0}
        >
          <CheckboxOptions
            groupKey="status"
            selected={query.status ?? null}
            options={TRANSACTION_STATUS_VALUES.map((status) => ({
              value: status,
              content: t(TRANSACTION_STATUS_MESSAGE_KEYS[status]),
            }))}
            onToggle={(status) => onUpdate({ status: toggleValue(query.status ?? null, status) })}
          />
        </FilterMenu>

        <FilterMenu
          filterKey="tag"
          title={t("ledger.transactions.filter.tag")}
          count={query.tagId?.length ?? 0}
        >
          <CheckboxOptions
            groupKey="tag"
            selected={query.tagId ?? null}
            emptyMessage={t("ledger.transactions.filter.noTags")}
            options={tags.map(({ id, name }) => ({ value: id, content: name }))}
            onToggle={(id) => onUpdate({ tag: toggleValue(query.tagId ?? null, id) })}
          />
        </FilterMenu>

        <BooleanPopover
          field="synthetic"
          value={params.synthetic}
          onChange={(synthetic) => onUpdate({ synthetic })}
        />

        <BooleanPopover
          field="transfer"
          value={params.transfer}
          onChange={(transfer) => onUpdate({ transfer })}
        />

        <div data-slot="list-actions" className="ml-auto flex items-center gap-2">
          <ListActionSlot places={places} placeProps={{ query, searchText }} />
        </div>
      </section>

      {hasFilters ? (
        <section
          aria-label={t("ledger.transactions.filter.activeFiltersAria")}
          data-slot="active-filter-chips"
          className="flex flex-wrap items-center gap-2"
        >
          {searchText.length > 0 ? (
            <RemovableChip
              filterKey="search"
              valueKey={searchText}
              text={t("ledger.transactions.filter.searchChip", { query: searchText })}
              removeAria={t("ledger.transactions.filter.removeChip", {
                value: t("ledger.transactions.filter.searchChip", { query: searchText }),
              })}
              searchClear
              onRemove={() => {
                committer.clear();
                commitSearch("");
              }}
            />
          ) : null}

          {periodText !== null ? (
            <RemovableChip
              filterKey="period"
              valueKey={`${query.dateFrom ?? ""}..${query.dateTo ?? ""}`}
              text={periodText}
              removeAria={t("ledger.transactions.filter.removeChip", { value: periodText })}
              onRemove={() => onUpdate({ from: null, to: null })}
            />
          ) : null}
          <FilterChipSlot after="period" places={places} placeProps={placeProps} />

          {(query.accountId ?? []).map((id) => {
            const name = accountNames.get(id) ?? t("ledger.transactions.filter.accountUnknown");
            return (
              <RemovableChip
                key={id}
                filterKey="account"
                valueKey={id}
                text={name}
                removeAria={t("ledger.transactions.filter.removeChip", { value: name })}
                onRemove={() => onUpdate({ account: removeValue(query.accountId ?? null, id) })}
              />
            );
          })}
          <FilterChipSlot after="account" places={places} placeProps={placeProps} />

          {(query.currency ?? []).map((code) => (
            <RemovableChip
              key={code}
              filterKey="currency"
              valueKey={code}
              text={code}
              removeAria={t("ledger.transactions.filter.removeChip", { value: code })}
              onRemove={() => onUpdate({ currency: removeValue(query.currency ?? null, code) })}
            />
          ))}
          <FilterChipSlot after="currency" places={places} placeProps={placeProps} />

          {(query.flowType ?? []).map((flowType) => (
            <span
              key={flowType}
              data-slot="filter-chip"
              data-filter-chip="flow_type"
              data-filter-value={flowType}
              className="inline-flex shrink-0 items-center gap-0.5"
            >
              <FlowTypeChip flowType={flowType} />
              <Button
                type="button"
                variant="outline"
                size="chip"
                className="size-7 px-0 text-muted-foreground hover:text-foreground"
                aria-label={t("ledger.transactions.filter.removeChip", {
                  value: t(FLOW_TYPE_MESSAGE_KEYS[flowType]),
                })}
                onClick={() =>
                  onUpdate({ flowType: removeValue(query.flowType ?? null, flowType) })
                }
              >
                <XIcon aria-hidden="true" />
              </Button>
            </span>
          ))}
          <FilterChipSlot after="flow_type" places={places} placeProps={placeProps} />

          {(query.kind ?? []).map((kind) => {
            const name = t(KIND_MESSAGE_KEYS[kind]);
            return (
              <RemovableChip
                key={kind}
                filterKey="kind"
                valueKey={kind}
                text={name}
                removeAria={t("ledger.transactions.filter.removeChip", { value: name })}
                onRemove={() => onUpdate({ kind: removeValue(query.kind ?? null, kind) })}
              />
            );
          })}
          <FilterChipSlot after="kind" places={places} placeProps={placeProps} />

          {(query.status ?? []).map((status) => {
            const name = t(TRANSACTION_STATUS_MESSAGE_KEYS[status]);
            return (
              <RemovableChip
                key={status}
                filterKey="status"
                valueKey={status}
                text={name}
                removeAria={t("ledger.transactions.filter.removeChip", { value: name })}
                onRemove={() => onUpdate({ status: removeValue(query.status ?? null, status) })}
              />
            );
          })}
          <FilterChipSlot after="status" places={places} placeProps={placeProps} />

          {(query.tagId ?? []).map((id) => {
            const name = tagNames.get(id) ?? t("ledger.transactions.filter.tagUnknown");
            return (
              <RemovableChip
                key={id}
                filterKey="tag"
                valueKey={id}
                text={name}
                removeAria={t("ledger.transactions.filter.removeChip", { value: name })}
                onRemove={() => onUpdate({ tag: removeValue(query.tagId ?? null, id) })}
              />
            );
          })}
          <FilterChipSlot after="tag" places={places} placeProps={placeProps} />

          {params.synthetic !== null ? (
            <RemovableChip
              filterKey="synthetic"
              valueKey={String(params.synthetic)}
              text={
                params.synthetic
                  ? t("ledger.transactions.filter.syntheticTrue")
                  : t("ledger.transactions.filter.syntheticFalse")
              }
              removeAria={t("ledger.transactions.filter.removeChip", {
                value: params.synthetic
                  ? t("ledger.transactions.filter.syntheticTrue")
                  : t("ledger.transactions.filter.syntheticFalse"),
              })}
              onRemove={() => onUpdate({ synthetic: null })}
            />
          ) : null}
          <FilterChipSlot after="synthetic" places={places} placeProps={placeProps} />

          {params.importBatch !== null ? (
            <RemovableChip
              filterKey="import_batch"
              valueKey={params.importBatch}
              text={t("ledger.transactions.filter.importBatchChip")}
              removeAria={t("ledger.transactions.filter.removeChip", {
                value: t("ledger.transactions.filter.importBatchChip"),
              })}
              onRemove={() => onUpdate({ importBatch: null })}
            />
          ) : null}
          <FilterChipSlot after="import_batch" places={places} placeProps={placeProps} />

          <Button
            type="button"
            variant="ghost"
            size="chip"
            data-clear-filters="true"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => {
              committer.clear();
              onUpdate(NO_FILTERS);
            }}
          >
            {t("ledger.transactions.filter.clearAll")}
          </Button>
        </section>
      ) : null}
    </div>
  );
}
