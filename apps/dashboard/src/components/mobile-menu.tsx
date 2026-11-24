"use client";

import { Lockup } from "@nech/ui/brand";
import { Button } from "@nech/ui/components/button";
import { MenuIcon } from "@nech/ui/components/icons";
import { ScrollArea } from "@nech/ui/components/scroll-area";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@nech/ui/components/sheet";
import { useTranslations } from "next-intl";
import { useState } from "react";
import { MainMenu } from "./main-menu";

export function MobileMenu() {
  const [open, setOpen] = useState(false);
  const t = useTranslations();

  return (
    <div className="md:hidden">
      <Sheet open={open} onOpenChange={setOpen}>
        <SheetTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label={t("ui.openNavigation")}
            data-slot="mobile-menu-trigger"
          >
            <MenuIcon size="nav" aria-hidden="true" />
          </Button>
        </SheetTrigger>
        <SheetContent side="left" className="w-72 p-0">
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
