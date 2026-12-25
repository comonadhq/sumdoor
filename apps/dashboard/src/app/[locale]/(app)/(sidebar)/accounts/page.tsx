import { cookies } from "next/headers";

import {
  ACCOUNTS_TABLE_DEFAULTS,
  ACCOUNTS_TABLE_ID,
} from "../../../../../components/accounts/accounts-table-config";
import { AccountsView } from "../../../../../components/accounts/accounts-view";
import { NET_WORTH_INPUT } from "../../../../../components/accounts/net-worth-input";
import { readTableSettings, TABLE_SETTINGS_COOKIE } from "../../../../../lib/table-settings";
import { HydrateClient, prefetch, trpc } from "../../../../../trpc/server";

export default async function AccountsPage() {
  const cookieStore = await cookies();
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
    prefetch(trpc.reports.netWorth.queryOptions(NET_WORTH_INPUT)),
  ]);
  return (
    <HydrateClient>
      <AccountsView initialSettings={initialSettings} />
    </HydrateClient>
  );
}
