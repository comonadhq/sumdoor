"use client";

import {
  Popover as UiPopover,
  PopoverArrow,
  PopoverClose as UiPopoverClose,
  PopoverContent as UiPopoverContent,
  PopoverDescription as UiPopoverDescription,
  PopoverTitle as UiPopoverTitle,
  PopoverTrigger as UiPopoverTrigger,
} from "@ui-sdk/react/popover";
import type * as React from "react";

import { cn } from "../lib/utils";

function Popover({ ...props }: React.ComponentProps<typeof UiPopover>) {
  return <UiPopover {...props} />;
}

type PopoverTriggerProps = Omit<React.ComponentProps<typeof UiPopoverTrigger>, "className"> & {
  className?: string;
};

function PopoverTrigger({ className, ...props }: PopoverTriggerProps) {
  return <UiPopoverTrigger data-slot="popover-trigger" className={className} {...props} />;
}

type PopoverCloseProps = Omit<React.ComponentProps<typeof UiPopoverClose>, "className"> & {
  className?: string;
};

function PopoverClose({ className, ...props }: PopoverCloseProps) {
  return <UiPopoverClose data-slot="popover-close" className={className} {...props} />;
}

type PopoverContentProps = Omit<React.ComponentProps<typeof UiPopoverContent>, "className"> & {
  className?: string;
};

function PopoverContent({
  className,
  align = "center",
  sideOffset = 4,
  ...props
}: PopoverContentProps) {
  return (
    <UiPopoverContent
      data-slot="popover-content"
      align={align}
      sideOffset={sideOffset}
      className={cn(
        "z-50 m-0 w-72 origin-(--transform-origin) rounded-md border border-border bg-popover p-4 text-popover-foreground shadow-sheet outline-hidden motion-safe:transition-[opacity,scale] motion-safe:duration-150 data-ending-style:scale-95 data-ending-style:opacity-0 data-starting-style:scale-95 data-starting-style:opacity-0",
        className,
      )}
      {...props}
    />
  );
}

function PopoverHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="popover-header"
      className={cn("flex flex-col gap-1 text-sm", className)}
      {...props}
    />
  );
}

type PopoverTitleProps = Omit<React.ComponentProps<typeof UiPopoverTitle>, "className"> & {
  className?: string;
};

function PopoverTitle({ className, ...props }: PopoverTitleProps) {
  return (
    <UiPopoverTitle data-slot="popover-title" className={cn("font-medium", className)} {...props} />
  );
}

type PopoverDescriptionProps = Omit<
  React.ComponentProps<typeof UiPopoverDescription>,
  "className"
> & {
  className?: string;
};

function PopoverDescription({ className, ...props }: PopoverDescriptionProps) {
  return (
    <UiPopoverDescription
      data-slot="popover-description"
      className={cn("text-muted-foreground", className)}
      {...props}
    />
  );
}

export {
  Popover,
  PopoverArrow,
  PopoverClose,
  PopoverContent,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
};
