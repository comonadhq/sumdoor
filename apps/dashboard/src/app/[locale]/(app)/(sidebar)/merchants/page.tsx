import { createLoader } from "nuqs/server";

import { PAYMENTS } from "../../../../../components/merchants/directory";
import { MerchantDirectory } from "../../../../../components/merchants/merchant-directory";
import { RealtimeBridge } from "../../../../../components/realtime-bridge";
import { MERCHANT_PARAMS } from "../../../../../lib/search-params/merchants";
import { fetchProfile, HydrateClient, prefetch, trpc } from "../../../../../trpc/server";

const load = createLoader(MERCHANT_PARAMS);

export default async function MerchantsPage({ searchParams }: PageProps<"/[locale]/merchants">) {
  const [{ merchant }, profile] = await Promise.all([load(searchParams), fetchProfile()]);
  await Promise.all([
    prefetch(trpc.transactions.list.queryOptions(PAYMENTS)),
    prefetch(trpc.profile.options.queryOptions()),
    merchant && prefetch(trpc.merchants.get.queryOptions({ id: merchant })),
  ]);
  return (
    <HydrateClient>
      <RealtimeBridge spaceId={profile.space.id} />
      <MerchantDirectory selected={merchant} />
    </HydrateClient>
  );
}
