"use client";

import {
  ScrollAreaContent,
  ScrollAreaCorner,
  ScrollAreaScrollbar,
  ScrollAreaThumb,
  ScrollAreaViewport,
  ScrollArea as UiScrollArea,
} from "@ui-sdk/react/scroll-area";
import type * as React from "react";
import { cn, focusRingInset } from "../lib/utils";

type ScrollAreaProps = Omit<React.ComponentProps<typeof UiScrollArea>, "className"> & {
  className?: string;
};

function ScrollArea({ className, children, ...props }: ScrollAreaProps) {
  return (
    <UiScrollArea
      data-slot="scroll-area"
      className={cn("relative overflow-hidden", className)}
      {...props}
    >
      <ScrollAreaViewport
        data-slot="scroll-area-viewport"
        className={cn("size-full overflow-auto rounded-[inherit]", focusRingInset)}
      >
        <ScrollAreaContent data-slot="scroll-area-content">{children}</ScrollAreaContent>
      </ScrollAreaViewport>
      <ScrollBar />
      <ScrollAreaCorner data-slot="scroll-area-corner" />
    </UiScrollArea>
  );
}

type ScrollBarProps = Omit<React.ComponentProps<typeof ScrollAreaScrollbar>, "className"> & {
  className?: string;
};

function ScrollBar({ className, orientation = "vertical", ...props }: ScrollBarProps) {
  return (
    <ScrollAreaScrollbar
      data-slot="scroll-area-scrollbar"
      orientation={orientation}
      className={cn(
        "invisible flex touch-none select-none p-px motion-safe:transition-colors data-hovering:visible data-scrolling:visible data-visible:visible",
        orientation === "vertical" && "h-full w-2.5 border-l border-l-transparent",
        orientation === "horizontal" && "h-2.5 flex-col border-t border-t-transparent",
        className,
      )}
      {...props}
    >
      <ScrollAreaThumb
        data-slot="scroll-area-thumb"
        className="relative flex-1 rounded-full bg-border"
      />
    </ScrollAreaScrollbar>
  );
}

export { ScrollArea, ScrollBar };
