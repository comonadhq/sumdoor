import { createLoader } from "nuqs/server";

import { RealtimeBridge } from "../../../../../components/realtime-bridge";
import { FlowView } from "../../../../../components/reports/flow-view";
import { customSankeyEnabled } from "../../../../../lib/flags";
import { FLOW_PARAMS, flowQuery } from "../../../../../lib/search-params/flow";
import { fetchProfile, HydrateClient, prefetch, trpc } from "../../../../../trpc/server";

const load = createLoader(FLOW_PARAMS);
export default async function FlowPage({ searchParams }: PageProps<"/[locale]/flow">) {
  const [params, profile, custom] = await Promise.all([
    load(searchParams),
    fetchProfile(),
    customSankeyEnabled(),
  ]);
  await Promise.all([
    prefetch(trpc.reports.sankey.queryOptions(flowQuery(params))),
    prefetch(trpc.onboarding.get.queryOptions()),
  ]);
  return (
    <HydrateClient>
      <RealtimeBridge spaceId={profile.space.id} />
      <FlowView custom={custom} />
    </HydrateClient>
  );
}
