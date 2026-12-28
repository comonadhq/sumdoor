import { HydrateClient, prefetch, trpc } from "../../../../../trpc/server";
import { requireGovernance } from "../../access";
import { Review } from "../review";

export default async function Page() {
  await requireGovernance();
  await prefetch(trpc.merchants.reviewQueue.queryOptions({ view: "submissions" }));
  return (
    <HydrateClient>
      <Review view="submissions" />
    </HydrateClient>
  );
}
