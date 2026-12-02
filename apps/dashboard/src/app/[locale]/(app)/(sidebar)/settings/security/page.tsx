import { Button } from "@sumdoor/ui/components/button";
import { EmptyState } from "@sumdoor/ui/components/empty-state";
import { getTranslations } from "next-intl/server";
import Link from "next/link";

export default async function SettingsSecurityPage() {
  const t = await getTranslations();
  return (
    <EmptyState
      variant="none_yet"
      headingLevel="h2"
      title={t("settings.security.heading")}
      body={t("settings.security.body")}
      action={
        <Button variant="outline" render={<Link href="/" />}>
          {t("common.backToHome")}
        </Button>
      }
    />
  );
}
