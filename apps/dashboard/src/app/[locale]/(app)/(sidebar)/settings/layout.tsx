import { getTranslations } from "next-intl/server";

import { SettingsTabs } from "./settings-tabs";

export default async function SettingsLayout({ children }: LayoutProps<"/[locale]/settings">) {
  const t = await getTranslations();
  return (
    <div className="space-y-6">
      <div className="space-y-4">
        <h1 className="text-xl font-semibold tracking-tight">{t("settings.heading")}</h1>
        <SettingsTabs />
      </div>
      <div>{children}</div>
    </div>
  );
}
