import { createLoader } from "nuqs/server";

import { InboxView } from "../../../../../components/inbox/inbox-view";
import { RealtimeBridge } from "../../../../../components/realtime-bridge";
import { INBOX_PARAMS, inboxQuery } from "../../../../../lib/search-params/inbox";
import { fetchProfile, HydrateClient, prefetch, trpc } from "../../../../../trpc/server";

const load = createLoader(INBOX_PARAMS);
export default async function InboxPage({ searchParams }: PageProps<"/[locale]/inbox">) {
  const [params, profile] = await Promise.all([load(searchParams), fetchProfile()]);
  await Promise.all([
    prefetch(trpc.inbox.list.queryOptions(inboxQuery(params))),
    prefetch(trpc.inbox.address.queryOptions()),
    prefetch(trpc.profile.options.queryOptions()),
  ]);
  return (
    <HydrateClient>
      <RealtimeBridge spaceId={profile.space.id} />
      <InboxView spaceId={profile.space.id} />
    </HydrateClient>
  );
}
