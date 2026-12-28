import { Lockup } from "@sumdoor/ui/brand";
import { ShieldIcon } from "@sumdoor/ui/components/icons";
import { getTranslations } from "next-intl/server";

import { TRPCReactProvider } from "../../../trpc/client";
import { POST_QUERIES } from "../../../trpc/server";
import { requireGovernance } from "./access";

export default async function AdminLayout({ children }: LayoutProps<"/[locale]">) {
  await requireGovernance();
  const t = await getTranslations("ui.governance");
  return (
    <TRPCReactProvider postQueries={POST_QUERIES}>
      <div className="min-h-screen bg-background text-sm text-foreground">
        <header className="border-b border-border bg-card">
          <div className="mx-auto flex h-header max-w-5xl items-center justify-between gap-4 px-4 md:px-8">
            <Lockup />
            <span className="flex items-center gap-2 font-medium text-muted-foreground">
              <ShieldIcon size="row" aria-hidden="true" />
              {t("title")}
            </span>
          </div>
        </header>
        <main className="mx-auto max-w-5xl px-4 pb-12 md:px-8">{children}</main>
      </div>
    </TRPCReactProvider>
  );
}
