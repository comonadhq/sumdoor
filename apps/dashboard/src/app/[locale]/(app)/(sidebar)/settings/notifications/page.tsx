import { Button } from "@nech/ui/components/button";
import { EmptyState } from "@nech/ui/components/empty-state";
import Link from "next/link";
import { getTranslations } from "next-intl/server";

export default async function SettingsNotificationsPage() {
  const t = await getTranslations();
  return (
    <EmptyState
      variant="none_yet"
      headingLevel="h2"
      title={t("settings.notifications.heading")}
      body={t("settings.notifications.body")}
      action={
        <Button asChild variant="outline">
          <Link href="/">{t("common.backToHome")}</Link>
        </Button>
      }
    />
  );
}
