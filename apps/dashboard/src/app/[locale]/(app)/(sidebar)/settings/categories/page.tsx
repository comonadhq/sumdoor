import { CategoriesEditor } from "../../../../../../components/categories/categories-editor";
import { HydrateClient, prefetch, trpc } from "../../../../../../trpc/server";

export default async function SettingsCategoriesPage() {
  await prefetch(trpc.categories.list.queryOptions());
  return (
    <HydrateClient>
      <CategoriesEditor />
    </HydrateClient>
  );
}
