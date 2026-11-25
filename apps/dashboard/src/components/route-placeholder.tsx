import type { MessageKey } from "@nech/i18n";
import { Button } from "@nech/ui/components/button";
import { EmptyState } from "@nech/ui/components/empty-state";
import Link from "next/link";
import { getTranslations } from "next-intl/server";

export async function RoutePlaceholder({
  titleKey,
  block,
}: {
  readonly titleKey: MessageKey;
  readonly block: string;
}) {
  const t = await getTranslations();
  return (
    <div className="space-y-6">
      <h1 className="text-xl font-semibold tracking-tight">{t(titleKey)}</h1>
      <EmptyState
        variant="none_yet"
        headingLevel="h2"
        title={t(titleKey)}
        body={t("shell.placeholder.landsIn", { block })}
        action={
          <Button asChild variant="outline">
            <Link href="/">{t("common.backToHome")}</Link>
          </Button>
        }
      />
    </div>
  );
}
