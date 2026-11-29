"use client";

import {
  Menu,
  MenuCheckboxItem,
  MenuContent,
  MenuGroup,
  MenuGroupLabel,
  MenuItem,
  MenuItemIndicator,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuShortcut,
  MenuSub,
  MenuSubContent,
  MenuSubTrigger,
  MenuTrigger,
} from "@ui-sdk/react/menu";
import type * as React from "react";
import { cn, focusRingInset } from "../lib/utils";
import { CheckIcon, ChevronRightIcon } from "./icons";

function DropdownMenu({ ...props }: React.ComponentProps<typeof Menu>) {
  return <Menu {...props} />;
}

type DropdownMenuTriggerProps = Omit<React.ComponentProps<typeof MenuTrigger>, "className"> & {
  className?: string;
};

function DropdownMenuTrigger({ className, ...props }: DropdownMenuTriggerProps) {
  return <MenuTrigger data-slot="menu-trigger" className={className} {...props} />;
}

type DropdownMenuContentProps = Omit<React.ComponentProps<typeof MenuContent>, "className"> & {
  className?: string;
};

function DropdownMenuContent({ className, sideOffset = 4, ...props }: DropdownMenuContentProps) {
  return (
    <MenuContent
      data-slot="menu-content"
      sideOffset={sideOffset}
      className={cn(
        "z-50 m-0 max-h-(--available-height) min-w-[8rem] origin-(--transform-origin) overflow-x-hidden overflow-y-auto rounded-md border border-border bg-popover p-1 text-popover-foreground shadow-sheet outline-none motion-safe:transition-[opacity,scale] motion-safe:duration-150 data-ending-style:scale-95 data-ending-style:opacity-0 data-starting-style:scale-95 data-starting-style:opacity-0",
        className,
      )}
      {...props}
    />
  );
}

type DropdownMenuGroupProps = Omit<React.ComponentProps<typeof MenuGroup>, "className"> & {
  className?: string;
};

function DropdownMenuGroup({ className, ...props }: DropdownMenuGroupProps) {
  return <MenuGroup data-slot="menu-group" className={className} {...props} />;
}

type DropdownMenuItemProps = Omit<React.ComponentProps<typeof MenuItem>, "className"> & {
  className?: string;
  inset?: boolean;
  variant?: "default" | "destructive";
};

function DropdownMenuItem({
  className,
  inset,
  variant = "default",
  destructive,
  ...props
}: DropdownMenuItemProps) {
  const isDestructive = destructive ?? variant === "destructive";
  return (
    <MenuItem
      data-slot="menu-item"
      data-inset={inset}
      data-variant={variant}
      destructive={isDestructive}
      className={cn(
        "relative flex cursor-default items-center gap-2 rounded-md px-2 py-1.5 text-sm select-none data-disabled:pointer-events-none data-disabled:opacity-50 data-highlighted:bg-accent data-highlighted:outline-2 data-highlighted:-outline-offset-2 data-highlighted:outline-ring data-[inset]:pl-8 data-[variant=destructive]:text-destructive [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4 [&_svg:not([class*='text-'])]:text-muted-foreground data-[variant=destructive]:*:[svg]:text-destructive!",
        focusRingInset,
        className,
      )}
      {...props}
    />
  );
}

type DropdownMenuCheckboxItemProps = Omit<
  React.ComponentProps<typeof MenuCheckboxItem>,
  "className" | "children"
> & {
  className?: string;
  children?: React.ReactNode;
};

function DropdownMenuCheckboxItem({
  className,
  children,
  ...props
}: DropdownMenuCheckboxItemProps) {
  return (
    <MenuCheckboxItem
      data-slot="menu-checkbox-item"
      className={cn(
        "relative flex cursor-default items-center gap-2 rounded-md py-1.5 pr-2 pl-8 text-sm select-none data-disabled:pointer-events-none data-disabled:opacity-50 data-highlighted:bg-accent data-highlighted:outline-2 data-highlighted:-outline-offset-2 data-highlighted:outline-ring [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
        focusRingInset,
        className,
      )}
      {...props}
    >
      <span className="pointer-events-none absolute left-2 flex size-3.5 items-center justify-center">
        <MenuItemIndicator data-slot="menu-item-indicator">
          <CheckIcon aria-hidden="true" />
        </MenuItemIndicator>
      </span>
      {children}
    </MenuCheckboxItem>
  );
}

type DropdownMenuRadioGroupProps = Omit<
  React.ComponentProps<typeof MenuRadioGroup>,
  "className"
> & {
  className?: string;
};

function DropdownMenuRadioGroup({ className, ...props }: DropdownMenuRadioGroupProps) {
  return <MenuRadioGroup data-slot="menu-radio-group" className={className} {...props} />;
}

type DropdownMenuRadioItemProps = Omit<
  React.ComponentProps<typeof MenuRadioItem>,
  "className" | "children"
> & {
  className?: string;
  children?: React.ReactNode;
};

function DropdownMenuRadioItem({
  className,
  children,
  closeOnSelect = true,
  ...props
}: DropdownMenuRadioItemProps) {
  return (
    <MenuRadioItem
      data-slot="menu-radio-item"
      closeOnSelect={closeOnSelect}
      className={cn(
        "relative flex cursor-default items-center gap-2 rounded-md py-1.5 pr-2 pl-8 text-sm select-none data-disabled:pointer-events-none data-disabled:opacity-50 data-highlighted:bg-accent data-highlighted:outline-2 data-highlighted:-outline-offset-2 data-highlighted:outline-ring [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
        focusRingInset,
        className,
      )}
      {...props}
    >
      <span className="pointer-events-none absolute left-2 flex size-3.5 items-center justify-center">
        <MenuItemIndicator data-slot="menu-item-indicator">
          <span className="block size-2 rounded-full bg-current" />
        </MenuItemIndicator>
      </span>
      {children}
    </MenuRadioItem>
  );
}

type DropdownMenuLabelProps = Omit<React.ComponentProps<typeof MenuGroupLabel>, "className"> & {
  className?: string;
  inset?: boolean;
};

function DropdownMenuLabel({ className, inset, ...props }: DropdownMenuLabelProps) {
  return (
    <MenuGroupLabel
      data-slot="menu-group-label"
      data-inset={inset}
      className={cn("px-2 py-1.5 font-medium text-sm data-[inset]:pl-8", className)}
      {...props}
    />
  );
}

type DropdownMenuSeparatorProps = Omit<React.ComponentProps<typeof MenuSeparator>, "className"> & {
  className?: string;
};

function DropdownMenuSeparator({ className, ...props }: DropdownMenuSeparatorProps) {
  return (
    <MenuSeparator
      data-slot="menu-separator"
      className={cn("-mx-1 my-1 h-px bg-border", className)}
      {...props}
    />
  );
}

type DropdownMenuShortcutProps = Omit<React.ComponentProps<typeof MenuShortcut>, "className"> & {
  className?: string;
};

function DropdownMenuShortcut({ className, ...props }: DropdownMenuShortcutProps) {
  return (
    <MenuShortcut
      data-slot="menu-shortcut"
      className={cn("ml-auto text-muted-foreground text-xs tracking-widest", className)}
      {...props}
    />
  );
}

function DropdownMenuSub({ ...props }: React.ComponentProps<typeof MenuSub>) {
  return <MenuSub {...props} />;
}

type DropdownMenuSubTriggerProps = Omit<
  React.ComponentProps<typeof MenuSubTrigger>,
  "className" | "children"
> & {
  className?: string;
  children?: React.ReactNode;
  inset?: boolean;
};

function DropdownMenuSubTrigger({
  className,
  inset,
  children,
  ...props
}: DropdownMenuSubTriggerProps) {
  return (
    <MenuSubTrigger
      data-slot="menu-sub-trigger"
      data-inset={inset}
      className={cn(
        "relative flex cursor-default items-center gap-2 rounded-md px-2 py-1.5 text-sm select-none data-disabled:pointer-events-none data-disabled:opacity-50 data-highlighted:bg-accent data-highlighted:outline-2 data-highlighted:-outline-offset-2 data-highlighted:outline-ring data-open:bg-accent data-[inset]:pl-8 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4 [&_svg:not([class*='text-'])]:text-muted-foreground",
        focusRingInset,
        className,
      )}
      {...props}
    >
      {children}
      <ChevronRightIcon aria-hidden="true" className="ml-auto" />
    </MenuSubTrigger>
  );
}

type DropdownMenuSubContentProps = Omit<
  React.ComponentProps<typeof MenuSubContent>,
  "className"
> & {
  className?: string;
};

function DropdownMenuSubContent({ className, ...props }: DropdownMenuSubContentProps) {
  return (
    <MenuSubContent
      data-slot="menu-sub-content"
      className={cn(
        "z-50 m-0 min-w-[8rem] origin-(--transform-origin) overflow-hidden rounded-md border border-border bg-popover p-1 text-popover-foreground shadow-sheet outline-none motion-safe:transition-[opacity,scale] motion-safe:duration-150 data-ending-style:scale-95 data-ending-style:opacity-0 data-starting-style:scale-95 data-starting-style:opacity-0",
        className,
      )}
      {...props}
    />
  );
}

export {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
};
