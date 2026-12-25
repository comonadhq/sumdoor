"use client";

import {
  ArrowLeftRightIcon,
  CalendarIcon,
  CreditCardIcon,
  FolderTreeIcon,
  GitForkIcon,
  HomeIcon,
  InboxIcon,
  LandmarkIcon,
  PlaneIcon,
  RepeatIcon,
  SettingsIcon,
  StoreIcon,
  TrendingUpIcon,
  WalletIcon,
} from "@sumdoor/ui/components/icons";
import { cn, focusRingInset } from "@sumdoor/ui/lib/utils";
import { useTranslations } from "next-intl";
import Link from "next/link";
import { usePathname } from "next/navigation";

import { isNavItemActive, NAV_MANIFEST, type NavIconName } from "../lib/nav";
import { LOCALE } from "../locale";

function NavIcon({ name }: { readonly name: NavIconName }) {
  switch (name) {
    case "home":
      return <HomeIcon size="nav" aria-hidden="true" />;
    case "transactions":
      return <ArrowLeftRightIcon size="nav" aria-hidden="true" />;
    case "accounts":
      return <LandmarkIcon size="nav" aria-hidden="true" />;
    case "flow":
      return <GitForkIcon size="nav" aria-hidden="true" />;
    case "calendar":
      return <CalendarIcon size="nav" aria-hidden="true" />;
    case "recurring":
      return <RepeatIcon size="nav" aria-hidden="true" />;
    case "merchants":
      return <StoreIcon size="nav" aria-hidden="true" />;
    case "trips":
      return <PlaneIcon size="nav" aria-hidden="true" />;
    case "debts":
      return <CreditCardIcon size="nav" aria-hidden="true" />;
    case "investments":
      return <TrendingUpIcon size="nav" aria-hidden="true" />;
    case "budgets":
      return <WalletIcon size="nav" aria-hidden="true" />;
    case "inbox":
      return <InboxIcon size="nav" aria-hidden="true" />;
    case "categories":
      return <FolderTreeIcon size="nav" aria-hidden="true" />;
    case "settings":
      return <SettingsIcon size="nav" aria-hidden="true" />;
  }
}

export function MainMenu({
  expanded,
  onNavigate,
}: {
  readonly expanded: boolean;
  readonly onNavigate?: () => void;
}) {
  const pathname = usePathname();
  const t = useTranslations();

  return (
    <nav aria-label={t("shell.nav.sidebarAria")} className="flex flex-1 flex-col gap-1 p-2">
      {NAV_MANIFEST.map((item) => {
        const active = isNavItemActive(pathname, item.href, LOCALE);
        const name = t(item.key);
        return (
          <Link
            key={item.href}
            href={item.href}
            onClick={onNavigate}
            aria-current={active ? "page" : undefined}
            aria-label={expanded ? undefined : name}
            className={cn(
              "flex h-10 items-center gap-3 overflow-hidden rounded-md px-3 text-sm font-medium motion-safe:transition-colors",
              active
                ? "bg-sidebar-accent text-sidebar-foreground"
                : "text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-foreground",
              focusRingInset,
            )}
          >
            <span className="flex size-5 shrink-0 items-center justify-center">
              <NavIcon name={item.icon} />
            </span>
            <span
              className={cn(
                "truncate whitespace-nowrap motion-safe:transition-opacity",
                expanded ? "opacity-100" : "w-0 opacity-0",
              )}
            >
              {name}
            </span>
          </Link>
        );
      })}
    </nav>
  );
}
