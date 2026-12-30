import { cookies } from "next/headers";
import { createLoader } from "nuqs/server";

import { RealtimeBridge } from "../../../../../components/realtime-bridge";
import {
  TRANSACTIONS_TABLE_DEFAULTS,
  TRANSACTIONS_TABLE_ID,
} from "../../../../../components/transactions/transactions-table-config";
import { TransactionsView } from "../../../../../components/transactions/transactions-view";
import {
  REVIEW_VIEW,
  reviewInput,
  reviewOffset,
  searchTextOf,
  TRANSACTION_SHEET,
  TRANSACTION_SHEET_PARAMS,
  TRANSACTIONS_PARAMS,
  transactionsQuery,
} from "../../../../../lib/search-params/transactions";
import { readTableSettings, TABLE_SETTINGS_COOKIE } from "../../../../../lib/table-settings";
import { fetchProfile, HydrateClient, prefetch, trpc } from "../../../../../trpc/server";

const loadParams = createLoader({
  ...TRANSACTIONS_PARAMS,
  ...TRANSACTION_SHEET_PARAMS,
  reviewOffset,
});

export default async function TransactionsPage({
  searchParams,
}: PageProps<"/[locale]/transactions">) {
  const [cookieStore, params, profile] = await Promise.all([
    cookies(),
    loadParams(searchParams),
    fetchProfile(),
  ]);
  const initialSettings = readTableSettings(
    cookieStore.get(TABLE_SETTINGS_COOKIE)?.value,
    TRANSACTIONS_TABLE_ID,
    TRANSACTIONS_TABLE_DEFAULTS,
  );
  const query = transactionsQuery(params);
  const searchText = searchTextOf(params);
  await Promise.all([
    params.view === REVIEW_VIEW
      ? prefetch(trpc.duplicates.find.queryOptions(reviewInput(params.reviewOffset)))
      : prefetch(
          searchText.length > 0
            ? trpc.transactions.search.queryOptions({ ...query, query: searchText })
            : trpc.transactions.list.queryOptions(query),
        ),
    params.sheet === TRANSACTION_SHEET && params.id !== null
      ? prefetch(trpc.transactions.get.queryOptions({ id: params.id }))
      : undefined,
    prefetch(trpc.accounts.list.queryOptions()),
    prefetch(trpc.tags.list.queryOptions()),
    prefetch(trpc.categories.list.queryOptions()),
    prefetch(trpc.profile.options.queryOptions()),
  ]);
  return (
    <HydrateClient>
      <RealtimeBridge spaceId={profile.space.id} />
      <TransactionsView initialSettings={initialSettings} />
    </HydrateClient>
  );
}
