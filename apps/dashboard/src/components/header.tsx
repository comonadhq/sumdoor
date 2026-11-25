"use client";

import { useScrollHeader } from "../hooks/use-scroll-header";
import { MobileMenu } from "./mobile-menu";
import { NotificationCenter } from "./notification-center";
import { CommandMenu } from "./search/command-menu";
import { ThemeSwitch } from "./theme-switch";
import { UserMenu } from "./user-menu";

export function Header() {
  useScrollHeader();

  return (
    <header
      data-slot="app-header"
      style={{ transform: "translateY(var(--header-offset, 0px))" }}
      className="sticky top-0 z-20 flex h-header items-center justify-between gap-3 border-b border-border bg-background/95 px-4 backdrop-blur motion-safe:transition-transform md:px-6"
    >
      <div className="flex items-center gap-2">
        <MobileMenu />
        <CommandMenu />
      </div>
      <div className="flex items-center gap-1">
        <ThemeSwitch />
        <NotificationCenter />
        <UserMenu />
      </div>
    </header>
  );
}
