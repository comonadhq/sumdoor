"use client";

import { buttonVariants } from "@sumdoor/ui/components/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@sumdoor/ui/components/dropdown-menu";
import { MonitorIcon, MoonIcon, SunIcon } from "@sumdoor/ui/components/icons";
import { useTranslations } from "next-intl";
import { useTheme } from "next-themes";
import { useSyncExternalStore } from "react";

const emptySubscribe = () => () => {};

export function ThemeSwitch() {
  const t = useTranslations("common.theme");
  const { theme, resolvedTheme, setTheme } = useTheme();
  const mounted = useSyncExternalStore(
    emptySubscribe,
    () => true,
    () => false,
  );

  const currentIcon = !mounted ? (
    <MonitorIcon aria-hidden="true" />
  ) : resolvedTheme === "dark" ? (
    <MoonIcon aria-hidden="true" />
  ) : (
    <SunIcon aria-hidden="true" />
  );

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={t("switchAria")}
        data-testid="theme-switch"
        className={buttonVariants({ variant: "ghost", size: "icon" })}
      >
        {currentIcon}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuRadioGroup
          value={mounted ? (theme ?? "system") : "system"}
          onValueChange={setTheme}
        >
          <DropdownMenuRadioItem value="light">
            <SunIcon aria-hidden="true" />
            {t("light")}
          </DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="dark">
            <MoonIcon aria-hidden="true" />
            {t("dark")}
          </DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="system">
            <MonitorIcon aria-hidden="true" />
            {t("system")}
          </DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
