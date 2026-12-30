import { headers } from "next/headers";

import { Header } from "../../../../components/header";
import { Sidebar } from "../../../../components/sidebar";
import { requireOnboarded } from "../../../../lib/onboarding/require-onboarded";
import { HydrateClient, prefetch, trpc } from "../../../../trpc/server";

export default async function SidebarLayout({ children }: LayoutProps<"/[locale]">) {
  const headerStore = await headers();
  const currentPath = headerStore.get("x-sumdoor-pathname");
  await requireOnboarded(currentPath);
  await prefetch(trpc.notifications.list.queryOptions({}));

  return (
    <HydrateClient>
      <div className="min-h-screen bg-background text-foreground">
        <Sidebar />
        <div className="flex min-h-screen flex-col md:pl-rail">
          <Header />
          <main className="mx-auto w-full max-w-6xl flex-1 px-4 py-6 md:px-6">{children}</main>
        </div>
      </div>
    </HydrateClient>
  );
}
