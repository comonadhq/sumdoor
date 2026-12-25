"use client";

import { Button, buttonVariants } from "@sumdoor/ui/components/button";
import {
  Command,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList,
} from "@sumdoor/ui/components/command";
import { EmptyState } from "@sumdoor/ui/components/empty-state";
import { CheckIcon, ChevronDownIcon, PlusIcon } from "@sumdoor/ui/components/icons";
import { Label } from "@sumdoor/ui/components/label";
import { Popover, PopoverContent, PopoverTrigger } from "@sumdoor/ui/components/popover";
import { Skeleton } from "@sumdoor/ui/components/skeleton";
import { cn, focusRingInset } from "@sumdoor/ui/lib/utils";
import { useQuery } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import {
  type ComponentType,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";

import { useTRPC } from "../../trpc/client";
import { CategoryMark } from "./category-mark";
import { categoryNodes, categorySearch, firstMatch } from "./category-tree";
import type { Category, CurrentCategory } from "./door-types";
import { FailureNote } from "./failure-note";
import { CategoriesNoneYet } from "./none-yet";

export type CategoryPlacement = "sheet" | "bulk" | "cell";

const PLACEMENTS = {
  sheet: {
    label: "",
    trigger: cn(
      buttonVariants({ variant: "outline" }),
      "w-full justify-between border-input px-3 font-normal",
    ),
  },
  bulk: { label: "sr-only", trigger: buttonVariants({ variant: "outline", size: "sm" }) },
  cell: {
    label: "sr-only",
    trigger: cn(
      buttonVariants({ variant: "ghost", size: "sm" }),
      "-mx-2 w-[calc(100%+1rem)] justify-between px-2 font-normal",
      focusRingInset,
    ),
  },
} as const satisfies Record<
  CategoryPlacement,
  { readonly label: string; readonly trigger: string }
>;

const NO_CATEGORY = "no-category";
const INDENT_PX = 16;
const SEARCH_CHANGES: ReadonlySet<string> = new Set(["input-change", "imperative", "escape-key"]);

type View =
  { readonly kind: "search" | "search-again" } | { readonly kind: "create"; readonly turn: number };

type ClearChoice = { readonly label: string; readonly onClear: () => void };

export type CreateView = ComponentType<{
  readonly initialName: string;
  readonly onCreated: (categoryId: string) => void;
  readonly onDone: () => void;
  readonly onCancel: () => void;
}>;

function CategoryOptions({
  categories,
  currentId,
  query,
  onQueryChange,
  focusesSearch,
  clear,
  onChoose,
}: {
  readonly categories: readonly Category[];
  readonly currentId: string | null;
  readonly query: string;
  readonly onQueryChange: (query: string) => void;
  readonly focusesSearch: boolean;
  readonly clear?: ClearChoice;
  readonly onChoose: (categoryId: string | null) => void;
}) {
  const t = useTranslations("categories");
  const nodes = useMemo(() => categoryNodes(categories), [categories]);
  const find = useMemo(() => categorySearch(categories), [categories]);
  const resting =
    categories.find(({ id }) => id === currentId)?.id ??
    (clear === undefined ? (categories[0]?.id ?? null) : NO_CATEGORY);
  const highlightFor = (text: string) =>
    text.trim() === "" ? resting : firstMatch(categories, find(text));
  const [highlighted, setHighlighted] = useState(() => highlightFor(query));
  const search = (text: string) => {
    onQueryChange(text);
    setHighlighted(highlightFor(text));
  };
  const searchInput = useRef<HTMLInputElement>(null);
  const attachSearchInput = useCallback(
    (node: HTMLInputElement | null) => {
      searchInput.current = node;
      if (focusesSearch) node?.focus();
    },
    [focusesSearch],
  );
  const clearSearch = () => {
    search("");
    searchInput.current?.focus();
  };
  return (
    <Command
      className="min-h-0 flex-1"
      query={query}
      onQueryChange={search}
      value={highlighted}
      onValueChange={(value, { reason }) => {
        if (!SEARCH_CHANGES.has(reason)) setHighlighted(value);
      }}
      filter={({ value }, text) =>
        value === NO_CATEGORY ? text.trim() === "" : find(text).has(value)
      }
      onAction={(value) => onChoose(value === NO_CATEGORY ? null : value)}
    >
      <CommandInput
        ref={attachSearchInput}
        aria-label={t("picker.searchLabel")}
        placeholder={t("picker.searchPlaceholder")}
      />
      <CommandEmpty className="data-empty:p-2">
        <EmptyState
          variant="no_match"
          title={t("empty.noMatch")}
          action={
            <Button type="button" variant="outline" size="sm" onClick={clearSearch}>
              {t("empty.clearSearch")}
            </Button>
          }
        />
      </CommandEmpty>
      <CommandList className="min-h-0 p-1">
        {clear === undefined ? null : <CommandItem value={NO_CATEGORY}>{clear.label}</CommandItem>}
        {nodes.map(({ category, depth, parentName }) => (
          <CommandItem
            key={category.id}
            value={category.id}
            label={category.name}
            style={{ paddingInlineStart: 8 + depth * INDENT_PX }}
          >
            <CategoryMark icon={category.icon} colour={category.colour} />
            <span className="min-w-0 flex-1 wrap-anywhere">{category.name}</span>
            {parentName === null ? null : (
              <span className="sr-only"> {t("tree.under", { parent: parentName })}</span>
            )}
            {category.id === currentId ? (
              <>
                <CheckIcon aria-hidden="true" />
                <span className="sr-only"> {t("picker.current")}</span>
              </>
            ) : null}
          </CommandItem>
        ))}
      </CommandList>
    </Command>
  );
}

export function CategoryCombobox({
  placement,
  title,
  placeholder,
  current,
  clear,
  create: Create,
  onSelect,
}: {
  readonly placement: CategoryPlacement;
  readonly title: string;
  readonly placeholder: string;
  readonly current: CurrentCategory | null;
  readonly clear?: ClearChoice;
  readonly create?: CreateView;
  readonly onSelect: (categoryId: string) => void;
}) {
  const t = useTranslations("categories");
  const id = useId();
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<View>({ kind: "search" });
  const [query, setQuery] = useState("");
  const style = PLACEMENTS[placement];

  const turns = useRef({ last: 0, applied: 0 });
  const takeTurn = useCallback(() => {
    turns.current.last += 1;
    return turns.current.last;
  }, []);
  const applyUnlessLaterTurnApplied = (turn: number, categoryId: string | null) => {
    if (turn < turns.current.applied) return;
    turns.current.applied = turn;
    if (categoryId === null) clear?.onClear();
    else onSelect(categoryId);
  };
  const dropEarlierTurns = useCallback(() => {
    turns.current.applied = takeTurn();
  }, [takeTurn]);
  useEffect(() => dropEarlierTurns, [dropEarlierTurns]);
  const choose = (categoryId: string | null) => {
    setOpen(false);
    applyUnlessLaterTurnApplied(takeTurn(), categoryId);
  };

  return (
    <div className={placement === "sheet" ? "space-y-1.5" : "contents"}>
      <Label id={`${id}-title`} htmlFor={`${id}-trigger`} className={style.label}>
        {title}
      </Label>
      <Popover
        open={open}
        onOpenChange={setOpen}
        onOpenChangeComplete={(isOpen) => {
          if (isOpen) return;
          setView({ kind: "search" });
          setQuery("");
        }}
      >
        <PopoverTrigger
          id={`${id}-trigger`}
          aria-labelledby={`${id}-title ${id}-value`}
          data-placement={placement}
          className={style.trigger}
        >
          <span id={`${id}-value`} className="flex min-w-0 items-center gap-2">
            {current === null ? (
              <span className="truncate text-muted-foreground">{placeholder}</span>
            ) : (
              <>
                <CategoryMark icon={current.icon} colour={current.colour} />
                <span className="truncate">{current.name}</span>
              </>
            )}
          </span>
          <ChevronDownIcon aria-hidden="true" className="text-muted-foreground" />
        </PopoverTrigger>
        <PopoverContent
          aria-label={title}
          align="start"
          collisionPadding={16}
          className="flex max-h-[min(var(--available-height),30rem)] w-80 max-w-(--available-width) flex-col overflow-hidden p-0 whitespace-normal"
        >
          {view.kind === "create" && Create !== undefined ? (
            <Create
              initialName={query.trim()}
              onCreated={(categoryId) => applyUnlessLaterTurnApplied(view.turn, categoryId)}
              onDone={() => setOpen(false)}
              onCancel={() => {
                dropEarlierTurns();
                setView({ kind: "search-again" });
              }}
            />
          ) : (
            <CategoryChoices
              currentId={current?.id ?? null}
              query={query}
              onQueryChange={setQuery}
              focusesSearch={view.kind === "search-again"}
              clear={clear}
              onChoose={choose}
              onCreate={
                Create === undefined
                  ? undefined
                  : () => setView({ kind: "create", turn: takeTurn() })
              }
              createLabel={
                query.trim() === ""
                  ? t("create.open")
                  : t("create.openNamed", { name: query.trim() })
              }
            />
          )}
        </PopoverContent>
      </Popover>
    </div>
  );
}

function CategoryChoices({
  onCreate,
  createLabel,
  ...options
}: Omit<Parameters<typeof CategoryOptions>[0], "categories"> & {
  readonly onCreate?: () => void;
  readonly createLabel: string;
}) {
  const t = useTranslations("categories");
  const trpc = useTRPC();
  const { data, error, refetch } = useQuery(trpc.categories.list.queryOptions());

  if (data === undefined) {
    return (
      <div className="p-3">
        {error === null ? (
          <div role="status" aria-label={t("loading")} className="space-y-2">
            <Skeleton className="h-8 w-full" />
            <Skeleton className="h-8 w-full" />
            <Skeleton className="h-8 w-full" />
          </div>
        ) : (
          <FailureNote
            failure={error}
            message={t("failure.notLoaded")}
            onRetry={() => void refetch()}
          />
        )}
      </div>
    );
  }
  if (data.state === "empty" && onCreate !== undefined) {
    return (
      <div className="p-2">
        <CategoriesNoneYet onCreate={onCreate} />
      </div>
    );
  }
  return (
    <>
      <CategoryOptions {...options} categories={data.state === "empty" ? [] : data.data} />
      {onCreate === undefined ? null : (
        <div className="border-t border-border p-1">
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="w-full justify-start px-2"
            onClick={onCreate}
          >
            <PlusIcon aria-hidden="true" />
            <span className="truncate">{createLabel}</span>
          </Button>
        </div>
      )}
    </>
  );
}
