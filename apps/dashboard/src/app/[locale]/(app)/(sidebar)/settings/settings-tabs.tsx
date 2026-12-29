"use client";

import type { MessageKey } from "@sumdoor/i18n";
import { cn, focusRing } from "@sumdoor/ui/lib/utils";
import { useTranslations } from "next-intl";
import Link from "next/link";
import { usePathname } from "next/navigation";

import { isNavItemActive } from "../../../../../lib/nav";
import { LOCALE } from "../../../../../locale";

const SETTINGS_TABS: readonly { readonly href: string; readonly key: MessageKey }[] = [
  { href: "/settings/general", key: "settings.tabs.general" },
  { href: "/settings/appearance", key: "settings.tabs.appearance" },
  { href: "/settings/rules", key: "settings.tabs.rules" },
  { href: "/settings/notifications", key: "settings.tabs.notifications" },
  { href: "/settings/developer", key: "settings.tabs.developer" },
  { href: "/settings/security", key: "settings.tabs.security" },
  { href: "/settings/data", key: "settings.tabs.data" },
];

export function SettingsTabs() {
  const pathname = usePathname();
  const t = useTranslations();
  return (
    <nav
      aria-label={t("settings.navAria")}
      className="flex flex-wrap gap-1 border-b border-border pb-2"
    >
      {SETTINGS_TABS.map((tab) => {
        const active = isNavItemActive(pathname, tab.href, LOCALE);
        return (
          <Link
            key={tab.href}
            href={tab.href}
            aria-current={active ? "page" : undefined}
            className={cn(
              "rounded-md px-3 py-1.5 text-sm font-medium motion-safe:transition-colors",
              active
                ? "bg-accent text-foreground"
                : "text-muted-foreground hover:bg-accent hover:text-foreground",
              focusRing,
            )}
          >
            {t(tab.key)}
          </Link>
        );
      })}
    </nav>
  );
}
