"use client";

import { Button } from "@sumdoor/ui/components/button";
import { EmptyState } from "@sumdoor/ui/components/empty-state";
import { PlusIcon } from "@sumdoor/ui/components/icons";
import { Input } from "@sumdoor/ui/components/input";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@sumdoor/ui/components/sheet";
import { Skeleton } from "@sumdoor/ui/components/skeleton";
import { useQuery } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useQueryState } from "nuqs";
import { useEffect, useMemo, useRef } from "react";

import { categorySearchParser } from "../../lib/search-params/categories";
import { useTRPC } from "../../trpc/client";
import { CategoryForm } from "./category-form";
import { CategoryMark } from "./category-mark";
import { type CategoryNode, categoryNodes, searchCategories } from "./category-tree";
import type { Category } from "./door-types";
import { FailureNote } from "./failure-note";
import { FlowTypeChip } from "./flow-type-chip";
import { FlowTypeField } from "./flow-type-field";
import { CategoriesNoneYet } from "./none-yet";
import { useCreateSheet } from "./use-create-sheet";

const INDENT_PX = 20;

function SeededDefault({ category }: { readonly category: Category }) {
  const t = useTranslations("categories.editor");
  return category.flowTypeDefault === null ? (
    <span className="text-xs text-muted-foreground">{t("noDefault")}</span>
  ) : (
    <FlowTypeChip flowType={category.flowTypeDefault} />
  );
}

function CategoryRow({ node: { category, depth, parentName } }: { readonly node: CategoryNode }) {
  const t = useTranslations("categories");
  return (
    <li
      data-slot="category-row"
      data-seeded={category.seeded}
      className="flex min-h-row flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b border-border px-3 py-1 last:border-b-0"
    >
      <span
        className="flex min-w-32 flex-1 items-center gap-2 text-sm"
        style={{ paddingInlineStart: depth * INDENT_PX }}
      >
        <CategoryMark icon={category.icon} colour={category.colour} />
        <span className="min-w-0 wrap-anywhere">{category.name}</span>
        {parentName === null ? null : (
          <span className="sr-only"> {t("tree.under", { parent: parentName })}</span>
        )}
        {category.seeded ? null : (
          <span className="shrink-0 text-xs text-muted-foreground">{t("editor.own")}</span>
        )}
      </span>
      {category.seeded ? (
        <SeededDefault category={category} />
      ) : (
        <FlowTypeField category={category} />
      )}
    </li>
  );
}

function CategoryTree({ categories }: { readonly categories: readonly Category[] }) {
  const t = useTranslations("categories");
  const [query, setQuery] = useQueryState("q", categorySearchParser);
  const searchInput = useRef<HTMLInputElement>(null);
  const nodes = useMemo(() => categoryNodes(categories), [categories]);
  const found = useMemo(() => searchCategories(categories, query), [categories, query]);
  const visible = nodes.filter(({ category }) => found.has(category.id));
  const matches = [...found.values()].filter((match) => match === "match").length;
  const clearSearch = () => {
    void setQuery("");
    searchInput.current?.focus();
  };
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <Input
          ref={searchInput}
          type="search"
          value={query}
          aria-label={t("picker.searchLabel")}
          placeholder={t("picker.searchPlaceholder")}
          className="sm:w-72"
          onChange={(event) => void setQuery(event.target.value)}
        />
        <span role="status" className="text-xs text-muted-foreground tabular-nums">
          {t("editor.count", { count: matches })}
        </span>
      </div>
      {visible.length === 0 ? (
        <EmptyState
          variant="no_match"
          title={t("empty.noMatch")}
          action={
            <Button type="button" variant="outline" size="sm" onClick={clearSearch}>
              {t("empty.clearSearch")}
            </Button>
          }
        />
      ) : (
        <div className="border border-border">
          <div className="flex h-9 items-center justify-between gap-3 border-b border-border bg-muted px-3 text-xs font-medium text-muted-foreground">
            <span>{t("editor.columnCategory")}</span>
            <span>{t("editor.columnDefault")}</span>
          </div>
          <ul aria-label={t("editor.heading")}>
            {visible.map((node) => (
              <CategoryRow key={node.category.id} node={node} />
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

export function CategoriesEditor() {
  const t = useTranslations("categories");
  const trpc = useTRPC();
  const { data, error, refetch } = useQuery(trpc.categories.list.queryOptions());
  const createSheet = useCreateSheet();
  const [query] = useQueryState("q", categorySearchParser);
  const latestQuery = useRef(query);
  useEffect(() => {
    latestQuery.current = query;
  }, [query]);
  const editor = useRef<HTMLElement>(null);
  const showCreated = (created: Category) => {
    const isEditorOnPage = editor.current !== null;
    if (isEditorOnPage && !searchCategories([created], latestQuery.current).has(created.id)) {
      createSheet.clearSearch();
    }
  };

  return (
    <section ref={editor} data-slot="categories-editor" className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="max-w-xl space-y-1">
          <h2 className="text-base font-semibold tracking-tight">{t("editor.heading")}</h2>
          <p className="text-sm text-muted-foreground">{t("editor.body")}</p>
        </div>
        <Button type="button" onClick={createSheet.open}>
          <PlusIcon aria-hidden="true" />
          {t("create.open")}
        </Button>
      </div>
      {data === undefined ? (
        error === null ? (
          <div role="status" aria-label={t("loading")}>
            <Skeleton className="h-96 w-full" />
          </div>
        ) : (
          <FailureNote
            failure={error}
            message={t("failure.notLoaded")}
            onRetry={() => void refetch()}
          />
        )
      ) : data.state === "empty" ? (
        <CategoriesNoneYet onCreate={createSheet.open} />
      ) : (
        <CategoryTree categories={data.data} />
      )}
      <Sheet
        side="right"
        open={createSheet.isOpen}
        onOpenChange={(isOpen) => {
          if (!isOpen) createSheet.close();
        }}
      >
        <SheetContent className="overflow-y-auto">
          <SheetHeader>
            <SheetTitle>{t("create.title")}</SheetTitle>
            <SheetDescription>{t("create.body")}</SheetDescription>
          </SheetHeader>
          <CategoryForm
            className="px-6 pb-6"
            onCreated={showCreated}
            onDone={createSheet.close}
            onCancel={createSheet.close}
          />
        </SheetContent>
      </Sheet>
    </section>
  );
}
