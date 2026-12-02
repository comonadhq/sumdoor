"use client";

import { Lockup } from "@sumdoor/ui/brand";
import { buttonVariants } from "@sumdoor/ui/components/button";
import { MenuIcon } from "@sumdoor/ui/components/icons";
import { ScrollArea } from "@sumdoor/ui/components/scroll-area";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@sumdoor/ui/components/sheet";
import { useTranslations } from "next-intl";
import { useState } from "react";

import { MainMenu } from "./main-menu";

export function MobileMenu() {
  const [open, setOpen] = useState(false);
  const t = useTranslations();

  return (
    <div className="md:hidden">
      <Sheet side="left" open={open} onOpenChange={setOpen}>
        <SheetTrigger
          aria-label={t("ui.openNavigation")}
          data-testid="mobile-menu-trigger"
          className={buttonVariants({ variant: "ghost", size: "icon" })}
        >
          <MenuIcon size="nav" aria-hidden="true" />
        </SheetTrigger>
        <SheetContent className="w-72 p-0">
          <SheetHeader className="flex h-header justify-center border-b border-border px-4">
            <SheetTitle className="flex items-center">
              <Lockup />
            </SheetTitle>
            <SheetDescription className="sr-only">{t("shell.nav.sidebarAria")}</SheetDescription>
          </SheetHeader>
          <ScrollArea className="h-[calc(100vh-70px)]">
            <MainMenu expanded={true} onNavigate={() => setOpen(false)} />
          </ScrollArea>
        </SheetContent>
      </Sheet>
    </div>
  );
}
