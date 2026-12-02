import { getTranslations } from "next-intl/server";

import { ThemeSwitch } from "../../../../../../components/theme-switch";

export default async function SettingsAppearancePage() {
  const t = await getTranslations("settings.appearance");
  return (
    <section className="flex items-center justify-between gap-4 rounded-md border border-border bg-card p-4">
      <div className="space-y-1">
        <h2 className="text-sm font-medium">{t("heading")}</h2>
        <p className="text-xs text-muted-foreground">{t("body")}</p>
      </div>
      <ThemeSwitch />
    </section>
  );
}
