import { Button } from "@nech/ui/components/button";
import { EmptyState } from "@nech/ui/components/empty-state";
import Link from "next/link";
import { getTranslations } from "next-intl/server";

export default async function SettingsDeveloperPage() {
  const t = await getTranslations();
  return (
    <EmptyState
      variant="none_yet"
      headingLevel="h2"
      title={t("settings.developer.heading")}
      body={t("settings.developer.body")}
      action={
        <Button asChild variant="outline">
          <Link href="/">{t("common.backToHome")}</Link>
        </Button>
      }
    />
  );
}
