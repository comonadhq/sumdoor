"use client";

import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query";

import type { TransactionsQuery } from "../../lib/search-params/transactions";
import { useTRPC } from "../../trpc/client";
import type { TransactionsRead } from "./door-types";

const FIRST_PAGE: { readonly cursor: string | null } = { cursor: null };

const nextCursorOf = (read: TransactionsRead) =>
  read.state === "empty" ? null : read.data.nextCursor;

export function useTransactions(query: TransactionsQuery) {
  const { list } = useTRPC().transactions;
  const client = useQueryClient();
  const firstPage = list.queryOptions(query);
  return useInfiniteQuery({
    queryKey: list.infiniteQueryKey(query),
    queryFn: ({ pageParam }) =>
      client.fetchQuery(
        pageParam === null ? firstPage : list.queryOptions({ ...query, cursor: pageParam }),
      ),
    initialPageParam: FIRST_PAGE.cursor,
    getNextPageParam: nextCursorOf,
    initialData: () => {
      const prefetched = client.getQueryData(firstPage.queryKey);
      return prefetched && { pages: [prefetched], pageParams: [FIRST_PAGE.cursor] };
    },
    initialDataUpdatedAt: () => client.getQueryState(firstPage.queryKey)?.dataUpdatedAt,
  });
}
