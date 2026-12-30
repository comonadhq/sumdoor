import { ImportFlow } from "../../../../../components/import/import-flow";
import { fetchProfile, HydrateClient, prefetch, trpc } from "../../../../../trpc/server";

export default async function ImportPage() {
  const [profile] = await Promise.all([
    fetchProfile(),
    prefetch(trpc.imports.list.queryOptions({})),
    prefetch(trpc.profile.options.queryOptions()),
  ]);
  return (
    <HydrateClient>
      <ImportFlow spaceId={profile.space.id} />
    </HydrateClient>
  );
}
