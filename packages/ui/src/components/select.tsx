"use client";

import {
  SelectItemIndicator,
  Select as UiSelect,
  SelectClear as UiSelectClear,
  SelectContent as UiSelectContent,
  SelectEmpty as UiSelectEmpty,
  SelectGroup as UiSelectGroup,
  SelectGroupLabel as UiSelectGroupLabel,
  SelectInput as UiSelectInput,
  SelectItem as UiSelectItem,
  SelectLabel as UiSelectLabel,
  SelectList as UiSelectList,
  SelectSeparator as UiSelectSeparator,
  SelectTrigger as UiSelectTrigger,
  SelectValue as UiSelectValue,
} from "@ui-sdk/react/select";
import type * as React from "react";
import { cn, focusRing, focusRingInset } from "../lib/utils";
import { CheckIcon, ChevronDownIcon } from "./icons";

function Select<T = string>(props: React.ComponentProps<typeof UiSelect<T>>) {
  return <UiSelect {...props} />;
}

type SelectGroupProps = Omit<React.ComponentProps<typeof UiSelectGroup>, "className"> & {
  className?: string;
};

function SelectGroup({ className, ...props }: SelectGroupProps) {
  return <UiSelectGroup data-slot="select-group" className={className} {...props} />;
}

type SelectGroupLabelProps = Omit<React.ComponentProps<typeof UiSelectGroupLabel>, "className"> & {
  className?: string;
};

function SelectGroupLabel({ className, ...props }: SelectGroupLabelProps) {
  return (
    <UiSelectGroupLabel
      data-slot="select-group-label"
      className={cn("px-2 py-1.5 font-medium text-muted-foreground text-xs", className)}
      {...props}
    />
  );
}

type SelectLabelProps = Omit<React.ComponentProps<typeof UiSelectLabel>, "className"> & {
  className?: string;
};

function SelectLabel({ className, ...props }: SelectLabelProps) {
  return (
    <UiSelectLabel
      data-slot="select-label"
      className={cn(
        "flex items-center gap-2 font-medium text-sm leading-none select-none",
        className,
      )}
      {...props}
    />
  );
}

type SelectValueProps = Omit<React.ComponentProps<typeof UiSelectValue>, "className"> & {
  className?: string;
};

function SelectValue({ className, ...props }: SelectValueProps) {
  return (
    <UiSelectValue
      data-slot="select-value"
      className={cn(
        "line-clamp-1 flex items-center gap-2 text-left data-placeholder:text-muted-foreground",
        className,
      )}
      {...props}
    />
  );
}

type SelectTriggerProps = Omit<
  React.ComponentProps<typeof UiSelectTrigger>,
  "className" | "children"
> & {
  className?: string;
  children?: React.ReactNode;
  size?: "sm" | "default";
};

function SelectTrigger({ className, size = "default", children, ...props }: SelectTriggerProps) {
  return (
    <UiSelectTrigger
      data-slot="select-trigger"
      data-size={size}
      className={cn(
        "flex w-fit items-center justify-between gap-2 rounded-md border border-input bg-background px-3 py-2 text-foreground text-sm whitespace-nowrap disabled:cursor-not-allowed disabled:opacity-50 data-disabled:cursor-not-allowed data-disabled:opacity-50 aria-invalid:border-destructive data-placeholder:text-muted-foreground data-[size=default]:h-9 data-[size=sm]:h-8 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4 [&_svg:not([class*='text-'])]:text-muted-foreground",
        focusRing,
        className,
      )}
      {...props}
    >
      {children}
      <ChevronDownIcon aria-hidden="true" />
    </UiSelectTrigger>
  );
}

type SelectContentProps = Omit<React.ComponentProps<typeof UiSelectContent>, "className"> & {
  className?: string;
};

function SelectContent({
  className,
  children,
  align = "start",
  sideOffset = 4,
  ...props
}: SelectContentProps) {
  return (
    <UiSelectContent
      data-slot="select-content"
      align={align}
      sideOffset={sideOffset}
      className={cn(
        "z-50 m-0 max-h-(--available-height) min-w-(--anchor-width) origin-(--transform-origin) overflow-x-hidden overflow-y-auto rounded-md border border-border bg-popover p-1 text-popover-foreground shadow-sheet outline-none motion-safe:transition-[opacity,scale] motion-safe:duration-150 data-ending-style:scale-95 data-ending-style:opacity-0 data-starting-style:scale-95 data-starting-style:opacity-0",
        className,
      )}
      {...props}
    >
      {children}
    </UiSelectContent>
  );
}

type SelectItemProps<T = string> = Omit<
  React.ComponentProps<typeof UiSelectItem<T>>,
  "className" | "children"
> & {
  className?: string;
  children?: React.ReactNode;
};

function SelectItem<T = string>({ className, children, ...props }: SelectItemProps<T>) {
  return (
    <UiSelectItem
      data-slot="select-item"
      className={cn(
        "relative flex w-full cursor-default items-center gap-2 rounded-md py-1.5 pr-8 pl-2 text-sm select-none data-disabled:pointer-events-none data-disabled:opacity-50 data-highlighted:bg-accent data-highlighted:outline-2 data-highlighted:-outline-offset-2 data-highlighted:outline-ring [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4 [&_svg:not([class*='text-'])]:text-muted-foreground",
        focusRingInset,
        className,
      )}
      {...props}
    >
      {children}
      <span className="pointer-events-none absolute right-2 flex size-3.5 items-center justify-center">
        <SelectItemIndicator data-slot="select-item-indicator">
          <CheckIcon aria-hidden="true" />
        </SelectItemIndicator>
      </span>
    </UiSelectItem>
  );
}

type SelectSeparatorProps = Omit<React.ComponentProps<typeof UiSelectSeparator>, "className"> & {
  className?: string;
};

function SelectSeparator({ className, ...props }: SelectSeparatorProps) {
  return (
    <UiSelectSeparator
      data-slot="select-separator"
      className={cn("pointer-events-none -mx-1 my-1 h-px bg-border", className)}
      {...props}
    />
  );
}

type SelectInputProps = Omit<React.ComponentProps<typeof UiSelectInput>, "className"> & {
  className?: string;
};

function SelectInput({ className, ...props }: SelectInputProps) {
  return (
    <UiSelectInput
      data-slot="select-input"
      className={cn(
        "mb-1 h-8 w-full rounded-md border border-input bg-background px-2.5 text-sm placeholder:text-muted-foreground",
        focusRingInset,
        className,
      )}
      {...props}
    />
  );
}

type SelectListProps = Omit<React.ComponentProps<typeof UiSelectList>, "className"> & {
  className?: string;
};

function SelectList({ className, ...props }: SelectListProps) {
  return (
    <UiSelectList data-slot="select-list" className={cn("overflow-y-auto", className)} {...props} />
  );
}

type SelectEmptyProps = Omit<React.ComponentProps<typeof UiSelectEmpty>, "className"> & {
  className?: string;
};

function SelectEmpty({ className, ...props }: SelectEmptyProps) {
  return (
    <UiSelectEmpty
      data-slot="select-empty"
      className={cn("py-4 text-center text-muted-foreground text-sm", className)}
      {...props}
    />
  );
}

type SelectClearProps = Omit<React.ComponentProps<typeof UiSelectClear>, "className"> & {
  className?: string;
};

function SelectClear({ className, ...props }: SelectClearProps) {
  return <UiSelectClear data-slot="select-clear" className={className} {...props} />;
}

export {
  Select,
  SelectClear,
  SelectContent,
  SelectEmpty,
  SelectGroup,
  SelectGroupLabel,
  SelectInput,
  SelectItem,
  SelectLabel,
  SelectList,
  SelectSeparator,
  SelectTrigger,
  SelectValue,
};
