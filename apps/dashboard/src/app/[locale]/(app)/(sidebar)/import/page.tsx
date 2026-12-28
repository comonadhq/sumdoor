import { ImportFlow } from "../../../../../components/import/import-flow";
import { fetchProfile } from "../../../../../trpc/server";

export default async function ImportPage() {
  const profile = await fetchProfile();
  return <ImportFlow spaceId={profile.space.id} />;
}
