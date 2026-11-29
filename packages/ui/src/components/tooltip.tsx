"use client";

import {
  TooltipArrow,
  Tooltip as UiTooltip,
  TooltipContent as UiTooltipContent,
  TooltipTrigger as UiTooltipTrigger,
} from "@ui-sdk/react/tooltip";
import type * as React from "react";
import { cn } from "../lib/utils";

function Tooltip({ ...props }: React.ComponentProps<typeof UiTooltip>) {
  return <UiTooltip {...props} />;
}

type TooltipTriggerProps = Omit<React.ComponentProps<typeof UiTooltipTrigger>, "className"> & {
  className?: string;
};

function TooltipTrigger({ className, ...props }: TooltipTriggerProps) {
  return <UiTooltipTrigger data-slot="tooltip-trigger" className={className} {...props} />;
}

type TooltipContentProps = Omit<
  React.ComponentProps<typeof UiTooltipContent>,
  "className" | "children"
> & {
  className?: string;
  children?: React.ReactNode;
};

function TooltipContent({ className, sideOffset = 6, children, ...props }: TooltipContentProps) {
  return (
    <UiTooltipContent
      data-slot="tooltip-content"
      sideOffset={sideOffset}
      className={cn(
        "z-50 m-0 w-fit origin-(--transform-origin) text-balance rounded-md bg-foreground px-3 py-1.5 text-background text-xs motion-safe:transition-[opacity,scale] motion-safe:duration-150 data-ending-style:scale-95 data-ending-style:opacity-0 data-starting-style:scale-95 data-starting-style:opacity-0",
        className,
      )}
      {...props}
    >
      {children}
      <TooltipArrow data-slot="tooltip-arrow" className="size-2 rotate-45 bg-foreground" />
    </UiTooltipContent>
  );
}

export { Tooltip, TooltipContent, TooltipTrigger };
