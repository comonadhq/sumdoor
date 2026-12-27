"use client";

import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";

import type { TransactionsQuery } from "../../lib/search-params/transactions";
import { useTRPC } from "../../trpc/client";
import type { TransactionsRead } from "./door-types";

const FIRST_PAGE: { readonly cursor: string | null } = { cursor: null };

const nextCursorOf = (read: TransactionsRead) =>
  read.state === "empty" ? null : read.data.nextCursor;

const hasRows = (pages: readonly TransactionsRead[]) =>
  pages.some((page) => page.state !== "empty" && page.data.items.length > 0);

export function useTransactions(query: TransactionsQuery, searchText = "") {
  const { list, search } = useTRPC().transactions;
  const client = useQueryClient();
  const isSearch = searchText.length > 0;
  const searchInput = isSearch ? { ...query, query: searchText } : null;
  const firstPage =
    searchInput === null ? list.queryOptions(query) : search.queryOptions(searchInput);
  const queryKey =
    searchInput === null ? list.infiniteQueryKey(query) : search.infiniteQueryKey(searchInput);

  return useInfiniteQuery({
    queryKey,
    queryFn: ({ pageParam }) => {
      if (pageParam === null) return client.fetchQuery(firstPage);
      return client.fetchQuery(
        searchInput === null
          ? list.queryOptions({ ...query, cursor: pageParam })
          : search.queryOptions({ ...searchInput, cursor: pageParam }),
      );
    },
    initialPageParam: FIRST_PAGE.cursor,
    getNextPageParam: nextCursorOf,
    placeholderData: (previous) =>
      previous !== undefined && hasRows(previous.pages) ? previous : undefined,
    initialData: () => {
      const prefetched = client.getQueryData(firstPage.queryKey);
      return prefetched && { pages: [prefetched], pageParams: [FIRST_PAGE.cursor] };
    },
    initialDataUpdatedAt: () => client.getQueryState(firstPage.queryKey)?.dataUpdatedAt,
  });
}
