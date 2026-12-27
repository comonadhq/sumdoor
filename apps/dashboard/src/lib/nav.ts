import type { MessageKey } from "@sumdoor/i18n";

export type NavIconName =
  | "home"
  | "transactions"
  | "accounts"
  | "flow"
  | "calendar"
  | "recurring"
  | "merchants"
  | "trips"
  | "debts"
  | "investments"
  | "budgets"
  | "inbox"
  | "categories"
  | "settings";

export type NavLane = "spine" | "a" | "b" | "c";

export interface NavItem {
  readonly href: string;
  readonly key: MessageKey;
  readonly icon: NavIconName;
  readonly lane: NavLane;
  readonly block?: string;
}

// Source: B06 Shell contract (programme §3 rule 5 — one section per lane).
export const NAV_MANIFEST: readonly NavItem[] = [
  { href: "/", key: "shell.nav.home", icon: "home", lane: "spine" },
  {
    href: "/transactions",
    key: "shell.nav.transactions",
    icon: "transactions",
    lane: "a",
    block: "B09",
  },
  { href: "/accounts", key: "shell.nav.accounts", icon: "accounts", lane: "a", block: "B08" },
  { href: "/merchants", key: "shell.nav.merchants", icon: "merchants", lane: "a", block: "B18" },
  { href: "/inbox", key: "shell.nav.inbox", icon: "inbox", lane: "a", block: "B19" },
  { href: "/flow", key: "shell.nav.flow", icon: "flow", lane: "b", block: "B15" },
  { href: "/calendar", key: "shell.nav.calendar", icon: "calendar", lane: "b", block: "B20" },
  { href: "/recurring", key: "shell.nav.recurring", icon: "recurring", lane: "b", block: "B20" },
  { href: "/budgets", key: "shell.nav.budgets", icon: "budgets", lane: "b", block: "B22" },
  {
    href: "/settings/categories",
    key: "categories.nav",
    icon: "categories",
    lane: "b",
    block: "B10",
  },
  { href: "/debts", key: "shell.nav.debts", icon: "debts", lane: "c", block: "B22b" },
  {
    href: "/investments",
    key: "shell.nav.investments",
    icon: "investments",
    lane: "c",
    block: "B27",
  },
  { href: "/trips", key: "shell.nav.trips", icon: "trips", lane: "c", block: "B28" },
  { href: "/settings", key: "shell.nav.settings", icon: "settings", lane: "spine" },
];

export function stripLocalePrefix(pathname: string, locale: string): string {
  const prefix = `/${locale}`;
  if (pathname === prefix || pathname === `${prefix}/`) return "/";
  if (pathname.startsWith(`${prefix}/`)) return pathname.slice(prefix.length);
  return pathname === "" ? "/" : pathname;
}

export function isNavItemActive(pathname: string, href: string, locale: string): boolean {
  const normalized = stripLocalePrefix(pathname, locale);
  if (href === "/") return normalized === "/";
  const covers = (page: string) => normalized === page || normalized.startsWith(`${page}/`);
  return (
    covers(href) &&
    !NAV_MANIFEST.some((item) => item.href.startsWith(`${href}/`) && covers(item.href))
  );
}
