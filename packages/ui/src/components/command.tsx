"use client";

import {
  Command as UiCommand,
  CommandEmpty as UiCommandEmpty,
  CommandGroup as UiCommandGroup,
  CommandGroupLabel as UiCommandGroupLabel,
  CommandInput as UiCommandInput,
  CommandItem as UiCommandItem,
  CommandList as UiCommandList,
  CommandSeparator as UiCommandSeparator,
  CommandShortcut as UiCommandShortcut,
} from "@ui-sdk/react/command";
import { fuzzyScore } from "@ui-sdk/react/text-match";
import type * as React from "react";

import { useUiLabels } from "../labels";
import { cn } from "../lib/utils";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "./dialog";
import { SearchIcon } from "./icons";

type CommandProps = Omit<React.ComponentProps<typeof UiCommand>, "className"> & {
  className?: string;
};

function Command({ className, ...props }: CommandProps) {
  return (
    <UiCommand
      data-slot="command"
      className={cn(
        "flex h-full w-full flex-col overflow-hidden rounded-md bg-popover text-popover-foreground",
        className,
      )}
      {...props}
    />
  );
}

type CommandFilterItem = {
  readonly value: string;
  readonly label: string;
  readonly keywords?: readonly string[];
};

function fuzzyCommandFilter(item: CommandFilterItem, query: string): number {
  let best = fuzzyScore(item.label, query);
  if (item.keywords !== undefined) {
    for (const keyword of item.keywords) {
      const score = fuzzyScore(keyword, query) * 0.95;
      if (score > best) best = score;
    }
  }
  return best;
}

function CommandDialog({
  title,
  description,
  children,
  className,
  showCloseButton = true,
  query,
  onQueryChange,
  pages,
  onPagesChange,
  filter,
  status,
  ...props
}: React.ComponentProps<typeof Dialog> &
  Pick<
    CommandProps,
    "query" | "onQueryChange" | "pages" | "onPagesChange" | "filter" | "status"
  > & {
    title?: string;
    description?: string;
    className?: string;
    showCloseButton?: boolean;
  }) {
  const labels = useUiLabels();
  return (
    <Dialog {...props}>
      <DialogContent
        className={cn("gap-0 overflow-hidden p-0", className)}
        showCloseButton={showCloseButton}
      >
        <DialogHeader className="sr-only">
          <DialogTitle>{title ?? labels.commandTitle}</DialogTitle>
          <DialogDescription>{description ?? labels.commandDescription}</DialogDescription>
        </DialogHeader>
        <Command
          query={query}
          onQueryChange={onQueryChange}
          pages={pages}
          onPagesChange={onPagesChange}
          filter={filter}
          status={status}
          className="**:data-[slot=command-input-wrapper]:h-12 **:data-[slot=command-input]:h-12 **:data-[slot=command-item]:px-2 **:data-[slot=command-item]:py-3"
        >
          {children}
        </Command>
      </DialogContent>
    </Dialog>
  );
}

type CommandInputProps = Omit<React.ComponentProps<typeof UiCommandInput>, "className"> & {
  className?: string;
};

function CommandInput({ className, ...props }: CommandInputProps) {
  const labels = useUiLabels();
  return (
    <div
      data-slot="command-input-wrapper"
      className="flex h-9 items-center gap-2 border-border border-b px-3"
    >
      <SearchIcon aria-hidden="true" className="shrink-0 text-muted-foreground" />
      <UiCommandInput
        data-slot="command-input"
        aria-label={labels.commandTitle}
        className={cn(
          "flex h-10 w-full rounded-md bg-transparent py-3 text-sm outline-hidden placeholder:text-muted-foreground disabled:cursor-not-allowed disabled:opacity-50",
          className,
        )}
        {...props}
      />
    </div>
  );
}

type CommandListProps = Omit<React.ComponentProps<typeof UiCommandList>, "className"> & {
  className?: string;
};

function CommandList({ className, ...props }: CommandListProps) {
  return (
    <UiCommandList
      data-slot="command-list"
      className={cn("max-h-[300px] scroll-py-1 overflow-x-hidden overflow-y-auto", className)}
      {...props}
    />
  );
}

type CommandEmptyProps = Omit<React.ComponentProps<typeof UiCommandEmpty>, "className"> & {
  className?: string;
};

function CommandEmpty({ className, children, ...props }: CommandEmptyProps) {
  return (
    <UiCommandEmpty
      data-slot="command-empty"
      className={cn(
        "text-center text-muted-foreground text-sm data-empty:not-data-loading:py-6",
        className,
      )}
      {...props}
    >
      {typeof children === "function"
        ? children
        : (state) => (state.empty && !state.loading ? children : null)}
    </UiCommandEmpty>
  );
}

type CommandGroupProps = Omit<
  React.ComponentProps<typeof UiCommandGroup>,
  "className" | "children"
> & {
  className?: string;
  heading?: React.ReactNode;
  children?: React.ReactNode;
};

function CommandGroup({ className, heading, children, ...props }: CommandGroupProps) {
  return (
    <UiCommandGroup
      data-slot="command-group"
      className={cn("overflow-hidden p-1 text-foreground", className)}
      {...props}
    >
      {heading !== undefined ? (
        <UiCommandGroupLabel
          data-slot="command-group-label"
          className="px-2 py-1.5 font-medium text-muted-foreground text-xs"
        >
          {heading}
        </UiCommandGroupLabel>
      ) : null}
      {children}
    </UiCommandGroup>
  );
}

type CommandSeparatorProps = Omit<React.ComponentProps<typeof UiCommandSeparator>, "className"> & {
  className?: string;
};

function CommandSeparator({ className, ...props }: CommandSeparatorProps) {
  return (
    <UiCommandSeparator
      data-slot="command-separator"
      className={cn("-mx-1 h-px bg-border", className)}
      {...props}
    />
  );
}

type CommandItemProps = Omit<React.ComponentProps<typeof UiCommandItem>, "className"> & {
  className?: string;
};

function CommandItem({ className, ...props }: CommandItemProps) {
  return (
    <UiCommandItem
      data-slot="command-item"
      className={cn(
        "relative flex cursor-default items-center gap-2 rounded-md px-2 py-1.5 text-sm select-none data-disabled:pointer-events-none data-disabled:opacity-50 data-highlighted:bg-accent data-highlighted:outline-2 data-highlighted:-outline-offset-2 data-highlighted:outline-ring [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4 [&_svg:not([class*='text-'])]:text-muted-foreground",
        className,
      )}
      {...props}
    />
  );
}

type CommandShortcutProps = Omit<React.ComponentProps<typeof UiCommandShortcut>, "className"> & {
  className?: string;
};

function CommandShortcut({ className, ...props }: CommandShortcutProps) {
  return (
    <UiCommandShortcut
      data-slot="command-shortcut"
      className={cn("ml-auto text-muted-foreground text-xs tracking-widest", className)}
      {...props}
    />
  );
}

export {
  Command,
  CommandDialog,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
  CommandShortcut,
  fuzzyCommandFilter,
  type CommandFilterItem,
};
