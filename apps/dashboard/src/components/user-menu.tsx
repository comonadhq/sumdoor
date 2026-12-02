"use client";

import { Avatar, AvatarFallback } from "@sumdoor/ui/components/avatar";
import { buttonVariants } from "@sumdoor/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@sumdoor/ui/components/dropdown-menu";
import { LogOutIcon, SettingsIcon, UserIcon } from "@sumdoor/ui/components/icons";
import { useQuery } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import Link from "next/link";
import { useTransition } from "react";

import { signOutAction } from "../app/[locale]/(app)/sign-out-action";
import { useTRPC } from "../trpc/client";

function initialsOf(fullName: string | null | undefined, email: string | null | undefined): string {
  const source = (fullName ?? email ?? "").trim();
  if (source.length === 0) return "";
  const parts = source.split(/[\s@._-]+/).filter((part) => part.length > 0);
  return parts
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? "")
    .join("");
}

export function UserMenu() {
  const t = useTranslations();
  const trpc = useTRPC();
  const { data } = useQuery(trpc.profile.get.queryOptions());
  const [, startTransition] = useTransition();

  const email = data?.email ?? "";
  const fullName = data?.fullName;
  const initials = initialsOf(fullName, email);

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={t("shell.header.userMenuAria")}
        data-testid="user-menu-trigger"
        className={buttonVariants({ variant: "ghost", size: "icon" })}
      >
        <UserIcon aria-hidden="true" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        <DropdownMenuGroup>
          <DropdownMenuLabel className="flex items-center gap-2">
            <Avatar className="size-7">
              <AvatarFallback className="text-xs">
                {initials.length > 0 ? initials : <UserIcon aria-hidden="true" />}
              </AvatarFallback>
            </Avatar>
            <div className="min-w-0 space-y-0.5">
              {fullName ? <div className="truncate text-sm font-medium">{fullName}</div> : null}
              {email ? (
                <div className="truncate text-xs font-normal text-muted-foreground">
                  {t("shell.userMenu.signedInAs", { email })}
                </div>
              ) : null}
            </div>
          </DropdownMenuLabel>
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuItem render={<Link href="/settings" />}>
          <SettingsIcon aria-hidden="true" />
          {t("shell.nav.settings")}
        </DropdownMenuItem>
        <DropdownMenuItem
          onSelect={() => {
            startTransition(async () => {
              await signOutAction();
            });
          }}
        >
          <LogOutIcon aria-hidden="true" />
          {t("common.signOut")}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
