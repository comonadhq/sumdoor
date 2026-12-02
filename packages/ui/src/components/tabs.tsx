"use client";

import { Tabs as UiTabs, TabsList as UiTabsList, TabsPanel, TabsTab } from "@ui-sdk/react/tabs";
import type * as React from "react";

import { cn, focusRing } from "../lib/utils";

type TabsProps = Omit<React.ComponentProps<typeof UiTabs>, "className"> & {
  className?: string;
};

function Tabs({ className, ...props }: TabsProps) {
  return <UiTabs data-slot="tabs" className={cn("flex flex-col gap-2", className)} {...props} />;
}

type TabsListProps = Omit<React.ComponentProps<typeof UiTabsList>, "className"> & {
  className?: string;
  scroll?: boolean;
};

function TabsList({ className, scroll = false, ...props }: TabsListProps) {
  return (
    <UiTabsList
      data-slot="tabs-list"
      data-scroll={scroll}
      className={cn(
        "group/tabs-list flex items-center text-muted-foreground shadow-[inset_0_-1px_0_var(--border)] data-[scroll=true]:overflow-x-auto",
        className,
      )}
      {...props}
    />
  );
}

type TabsTriggerProps = Omit<React.ComponentProps<typeof TabsTab>, "className"> & {
  className?: string;
};

function TabsTrigger({ className, ...props }: TabsTriggerProps) {
  return (
    <TabsTab
      data-slot="tabs-tab"
      className={cn(
        "relative inline-flex h-9 shrink-0 items-center justify-center gap-1.5 rounded-md px-3 font-medium text-sm whitespace-nowrap hover:text-foreground disabled:pointer-events-none disabled:opacity-50 data-disabled:pointer-events-none data-disabled:opacity-50 data-selected:text-foreground [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
        "after:absolute after:inset-x-3 after:bottom-0 after:h-0.5 after:bg-foreground after:opacity-0 data-selected:after:opacity-100",
        focusRing,
        "group-data-[scroll=true]/tabs-list:focus-visible:-outline-offset-2",
        className,
      )}
      {...props}
    />
  );
}

type TabsContentProps = Omit<React.ComponentProps<typeof TabsPanel>, "className"> & {
  className?: string;
};

function TabsContent({ className, ...props }: TabsContentProps) {
  return (
    <TabsPanel data-slot="tabs-panel" className={cn("flex-1", focusRing, className)} {...props} />
  );
}

export { Tabs, TabsContent, TabsList, TabsTrigger };
