import type { MessageKey } from "@nech/i18n";
import Link from "next/link";
import { getTranslations } from "next-intl/server";

const SETTINGS_TABS: readonly { readonly href: string; readonly key: MessageKey }[] = [
  { href: "/settings/general", key: "settings.tabs.general" },
  { href: "/settings/appearance", key: "settings.tabs.appearance" },
  { href: "/settings/notifications", key: "settings.tabs.notifications" },
  { href: "/settings/developer", key: "settings.tabs.developer" },
  { href: "/settings/security", key: "settings.tabs.security" },
  { href: "/settings/data", key: "settings.tabs.data" },
];

export default async function SettingsLayout({ children }: LayoutProps<"/[locale]/settings">) {
  const t = await getTranslations();
  return (
    <div className="space-y-6">
      <div className="space-y-4">
        <h1 className="text-xl font-semibold tracking-tight">{t("settings.heading")}</h1>
        <nav
          aria-label={t("settings.navAria")}
          className="flex flex-wrap gap-1 border-b border-border pb-2"
        >
          {SETTINGS_TABS.map((tab) => (
            <Link
              key={tab.href}
              href={tab.href}
              className="rounded-md px-3 py-1.5 text-sm font-medium text-muted-foreground hover:bg-accent hover:text-foreground"
            >
              {t(tab.key)}
            </Link>
          ))}
        </nav>
      </div>
      <div>{children}</div>
    </div>
  );
}
