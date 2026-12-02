import { createServerSupabase } from "@sumdoor/supabase/clients/server";

import { DeveloperSettings } from "../../../../../../components/developer/developer-settings";
import { HydrateClient, prefetch, trpc } from "../../../../../../trpc/server";

export default async function SettingsDeveloperPage() {
  const supabase = await createServerSupabase("read-only");
  const { data } = await supabase.auth.getClaims();
  const sessionAal = data?.claims.aal === "aal2" ? "aal2" : "aal1";

  await Promise.all([
    prefetch(trpc.developer.apiKeys.list.queryOptions()),
    prefetch(trpc.developer.oauthClients.list.queryOptions()),
    prefetch(trpc.developer.tools.list.queryOptions()),
  ]);

  return (
    <HydrateClient>
      <DeveloperSettings sessionAal={sessionAal} />
    </HydrateClient>
  );
}
