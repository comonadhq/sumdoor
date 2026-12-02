"use client";

import { Button } from "@sumdoor/ui/components/button";
import {
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
} from "@sumdoor/ui/components/command";
import { LogOutIcon, MoonIcon, SearchIcon, SunIcon } from "@sumdoor/ui/components/icons";
import { Kbd } from "@sumdoor/ui/components/kbd";
import { useTranslations } from "next-intl";
import { useTheme } from "next-themes";
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";

import { signOutAction } from "../../app/[locale]/(app)/sign-out-action";
import { NAV_MANIFEST } from "../../lib/nav";

export function CommandMenu() {
  const [open, setOpen] = useState(false);
  const [, startTransition] = useTransition();
  const router = useRouter();
  const { setTheme } = useTheme();
  const t = useTranslations();

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
        event.preventDefault();
        setOpen((current) => !current);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const navigate = (href: string) => {
    setOpen(false);
    router.push(href);
  };

  return (
    <>
      <Button
        type="button"
        variant="outline"
        onClick={() => setOpen(true)}
        data-testid="command-trigger"
        className="w-44 justify-between text-muted-foreground sm:w-64"
      >
        <span className="inline-flex items-center gap-2">
          <SearchIcon aria-hidden="true" />
          <span>{t("shell.command.trigger")}</span>
        </span>
        <Kbd label={t("shell.command.triggerAria")}>⌘K</Kbd>
      </Button>

      <CommandDialog open={open} onOpenChange={setOpen}>
        <CommandInput placeholder={t("shell.command.placeholder")} />
        <CommandEmpty>{t("shell.command.empty")}</CommandEmpty>
        <CommandList>
          <CommandGroup heading={t("shell.command.groupNavigate")}>
            {NAV_MANIFEST.map((item) => (
              <CommandItem key={item.href} value={item.href} onSelect={() => navigate(item.href)}>
                {t(item.key)}
              </CommandItem>
            ))}
          </CommandGroup>
          <CommandSeparator />
          <CommandGroup heading={t("shell.command.groupTheme")}>
            <CommandItem
              value="theme-light"
              onSelect={() => {
                setTheme("light");
                setOpen(false);
              }}
            >
              <SunIcon aria-hidden="true" />
              {t("common.theme.light")}
            </CommandItem>
            <CommandItem
              value="theme-dark"
              onSelect={() => {
                setTheme("dark");
                setOpen(false);
              }}
            >
              <MoonIcon aria-hidden="true" />
              {t("common.theme.dark")}
            </CommandItem>
          </CommandGroup>
          <CommandSeparator />
          <CommandGroup heading={t("shell.command.groupAccount")}>
            <CommandItem
              value="sign-out"
              onSelect={() => {
                setOpen(false);
                startTransition(async () => {
                  await signOutAction();
                });
              }}
            >
              <LogOutIcon aria-hidden="true" />
              {t("common.signOut")}
            </CommandItem>
          </CommandGroup>
        </CommandList>
      </CommandDialog>
    </>
  );
}
