import { HydrateClient, prefetch, trpc } from "../../trpc/server";
import { NET_WORTH_INPUT } from "./net-worth-input";
import { NetWorthWidgetView } from "./net-worth-widget-view";

export async function renderNetWorthWidget() {
  await Promise.all([
    prefetch(trpc.reports.netWorth.queryOptions(NET_WORTH_INPUT)),
    prefetch(trpc.profile.get.queryOptions()),
    prefetch(trpc.profile.options.queryOptions()),
  ]);
  return (
    <HydrateClient>
      <NetWorthWidgetView />
    </HydrateClient>
  );
}
