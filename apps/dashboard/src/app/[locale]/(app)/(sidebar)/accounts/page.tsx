import { cookies } from "next/headers";
import { createLoader } from "nuqs/server";

import {
  ACCOUNTS_TABLE_DEFAULTS,
  ACCOUNTS_TABLE_ID,
} from "../../../../../components/accounts/accounts-table-config";
import { AccountsView } from "../../../../../components/accounts/accounts-view";
import { RealtimeBridge } from "../../../../../components/realtime-bridge";
import { NET_WORTH_PARAMS } from "../../../../../lib/search-params/accounts";
import { readTableSettings, TABLE_SETTINGS_COOKIE } from "../../../../../lib/table-settings";
import { fetchProfile, HydrateClient, prefetch, trpc } from "../../../../../trpc/server";

const load = createLoader(NET_WORTH_PARAMS);

export default async function AccountsPage({ searchParams }: PageProps<"/[locale]/accounts">) {
  const [cookieStore, { range }, profile] = await Promise.all([
    cookies(),
    load(searchParams),
    fetchProfile(),
  ]);
  const initialSettings = readTableSettings(
    cookieStore.get(TABLE_SETTINGS_COOKIE)?.value,
    ACCOUNTS_TABLE_ID,
    ACCOUNTS_TABLE_DEFAULTS,
  );
  await Promise.all([
    prefetch(trpc.accounts.list.queryOptions()),
    prefetch(trpc.wallets.list.queryOptions()),
    prefetch(trpc.accounts.kinds.queryOptions()),
    prefetch(trpc.profile.options.queryOptions()),
    prefetch(trpc.reports.netWorth.queryOptions({ range })),
  ]);
  return (
    <HydrateClient>
      <RealtimeBridge spaceId={profile.space.id} />
      <AccountsView initialSettings={initialSettings} />
    </HydrateClient>
  );
}
