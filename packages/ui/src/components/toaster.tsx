"use client";

import {
  createToaster,
  Toast,
  toast,
  ToastAction,
  ToastClose,
  ToastDescription,
  ToastRegion,
  ToastTitle,
} from "@ui-sdk/react/toast";
import type * as React from "react";

import { useUiLabels } from "../labels";
import { cn, focusRing } from "../lib/utils";
import {
  CircleCheckIcon,
  InfoIcon,
  Loader2Icon,
  OctagonXIcon,
  TriangleAlertIcon,
  XIcon,
} from "./icons";

type ToasterProps = Omit<React.ComponentProps<typeof ToastRegion>, "children" | "className"> & {
  className?: string;
};

function ToastTypeIcon({ type }: { readonly type: string | undefined }) {
  switch (type) {
    case "success":
      return <CircleCheckIcon aria-hidden="true" className="shrink-0 text-positive-ink" />;
    case "info":
      return <InfoIcon aria-hidden="true" className="shrink-0 text-info-ink" />;
    case "warning":
      return <TriangleAlertIcon aria-hidden="true" className="shrink-0 text-warning-ink" />;
    case "error":
      return <OctagonXIcon aria-hidden="true" className="shrink-0 text-danger-ink" />;
    case "loading":
      return (
        <Loader2Icon
          aria-hidden="true"
          className="shrink-0 text-muted-foreground motion-safe:animate-spin"
        />
      );
    default:
      return null;
  }
}

function Toaster({ side = "bottom", align = "end", className, ...props }: ToasterProps) {
  const labels = useUiLabels();

  return (
    <ToastRegion
      data-slot="toast-region"
      side={side}
      align={align}
      className={cn(
        "fixed inset-auto z-50 m-4 w-88 max-w-[calc(100vw-2rem)] border-0 bg-transparent p-0 data-[align=center]:left-1/2 data-[align=center]:mx-0 data-[align=center]:-translate-x-1/2 data-[align=end]:right-0 data-[align=start]:left-0 data-[side=bottom]:bottom-0 data-[side=top]:top-0 [&_[data-slot=toast-list]]:flex [&_[data-slot=toast-list]]:flex-col [&_[data-slot=toast-list]]:gap-2 data-[side=bottom]:[&_[data-slot=toast-list]]:flex-col-reverse",
        className,
      )}
      {...props}
    >
      {(item) => (
        <Toast
          data-slot="toast"
          className={cn(
            "flex select-none items-start gap-3 rounded-md border border-border bg-popover p-4 text-popover-foreground text-sm shadow-sheet translate-x-(--toast-swipe-x,0px) translate-y-(--toast-swipe-y,0px) motion-safe:transition-[opacity,translate] motion-safe:duration-150 data-ending-style:opacity-0 data-starting-style:opacity-0 data-swiping:transition-none data-[type=error]:border-destructive",
            focusRing,
          )}
        >
          <ToastTypeIcon type={item.type} />
          <div className="min-w-0 flex-1 space-y-1">
            <ToastTitle data-slot="toast-title" className="font-medium text-sm leading-snug" />
            <ToastDescription
              data-slot="toast-description"
              className="text-muted-foreground text-xs leading-snug"
            />
          </div>
          {item.action ? (
            <ToastAction
              data-slot="toast-action"
              className={cn(
                "inline-flex h-7 shrink-0 items-center justify-center rounded-md bg-primary px-2.5 font-medium text-primary-foreground text-xs hover:bg-primary/90",
                focusRing,
              )}
            />
          ) : null}
          {item.cancel ? (
            <ToastClose
              data-slot="toast-close"
              action={item.cancel.onCancel}
              className={cn(
                "inline-flex h-7 shrink-0 items-center justify-center rounded-md border border-border bg-background px-2.5 font-medium text-foreground text-xs hover:bg-accent",
                focusRing,
              )}
            >
              {item.cancel.label}
            </ToastClose>
          ) : null}
          {item.dismissible !== false ? (
            <ToastClose
              data-slot="toast-close"
              aria-label={labels.close}
              className={cn(
                "inline-flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground",
                focusRing,
              )}
            >
              <XIcon aria-hidden="true" />
            </ToastClose>
          ) : null}
        </Toast>
      )}
    </ToastRegion>
  );
}

export { createToaster, Toaster, toast };
