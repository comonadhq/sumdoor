"use client";

import {
  Drawer,
  DrawerBackdrop,
  DrawerClose,
  DrawerContent,
  DrawerDescription,
  DrawerTitle,
  DrawerTrigger,
} from "@ui-sdk/react/drawer";
import type * as React from "react";
import { useUiLabels } from "../labels";
import { cn } from "../lib/utils";
import { buttonVariants } from "./button";
import { XIcon } from "./icons";

function Sheet({ side = "right", ...props }: React.ComponentProps<typeof Drawer>) {
  return <Drawer side={side} {...props} />;
}

type SheetTriggerProps = Omit<React.ComponentProps<typeof DrawerTrigger>, "className"> & {
  className?: string;
};

function SheetTrigger({ className, ...props }: SheetTriggerProps) {
  return <DrawerTrigger data-slot="drawer-trigger" className={className} {...props} />;
}

type SheetCloseProps = Omit<React.ComponentProps<typeof DrawerClose>, "className"> & {
  className?: string;
};

function SheetClose({ className, ...props }: SheetCloseProps) {
  return <DrawerClose data-slot="drawer-close" className={className} {...props} />;
}

type SheetOverlayProps = Omit<React.ComponentProps<typeof DrawerBackdrop>, "className"> & {
  className?: string;
};

function SheetOverlay({ className, ...props }: SheetOverlayProps) {
  return (
    <DrawerBackdrop
      data-slot="drawer-backdrop"
      className={cn(
        "fixed inset-0 z-50 m-0 size-auto border-0 bg-overlay p-0 data-hidden:hidden",
        className,
      )}
      {...props}
    />
  );
}

type SheetContentProps = Omit<
  React.ComponentProps<typeof DrawerContent>,
  "className" | "children"
> & {
  className?: string;
  children?: React.ReactNode;
  showCloseButton?: boolean;
};

function SheetContent({
  className,
  children,
  showCloseButton = true,
  ...props
}: SheetContentProps) {
  const labels = useUiLabels();
  return (
    <>
      <SheetOverlay />
      <DrawerContent
        data-slot="drawer-content"
        className={cn(
          "relative flex flex-col gap-4 rounded-md border border-border bg-popover text-popover-foreground shadow-sheet outline-none data-[side=bottom]:h-auto data-[side=bottom]:w-full data-[side=left]:h-full data-[side=left]:w-full data-[side=right]:h-full data-[side=right]:w-full data-[side=top]:h-auto data-[side=top]:w-full data-[side=left]:md:w-sheet data-[side=right]:md:w-sheet",
          className,
        )}
        {...props}
      >
        {children}
        {showCloseButton && (
          <DrawerClose
            aria-label={labels.close}
            className={cn(
              buttonVariants({ variant: "ghost", size: "icon-sm" }),
              "absolute top-4 right-4",
            )}
          >
            <XIcon aria-hidden="true" />
          </DrawerClose>
        )}
      </DrawerContent>
    </>
  );
}

function SheetHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="sheet-header"
      className={cn("flex flex-col gap-1.5 p-6", className)}
      {...props}
    />
  );
}

function SheetFooter({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="sheet-footer"
      className={cn("mt-auto flex flex-col gap-2 p-6", className)}
      {...props}
    />
  );
}

type SheetTitleProps = Omit<React.ComponentProps<typeof DrawerTitle>, "className"> & {
  className?: string;
};

function SheetTitle({ className, ...props }: SheetTitleProps) {
  return (
    <DrawerTitle
      data-slot="drawer-title"
      className={cn("font-semibold text-foreground", className)}
      {...props}
    />
  );
}

type SheetDescriptionProps = Omit<React.ComponentProps<typeof DrawerDescription>, "className"> & {
  className?: string;
};

function SheetDescription({ className, ...props }: SheetDescriptionProps) {
  return (
    <DrawerDescription
      data-slot="drawer-description"
      className={cn("text-muted-foreground text-sm", className)}
      {...props}
    />
  );
}

export {
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetFooter,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
};
