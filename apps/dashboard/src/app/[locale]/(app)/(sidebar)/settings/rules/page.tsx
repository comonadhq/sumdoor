import { RulesList } from "../../../../../../components/rules/rules-list";
import { HydrateClient, prefetch, trpc } from "../../../../../../trpc/server";

export default async function SettingsRulesPage() {
  await prefetch(trpc.rules.list.queryOptions({}));
  return (
    <HydrateClient>
      <RulesList />
    </HydrateClient>
  );
}
