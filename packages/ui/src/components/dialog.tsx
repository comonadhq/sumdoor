"use client";

import {
  Dialog as UiDialog,
  DialogBackdrop,
  DialogClose as UiDialogClose,
  DialogContent as UiDialogContent,
  DialogDescription as UiDialogDescription,
  DialogTitle as UiDialogTitle,
  DialogTrigger as UiDialogTrigger,
} from "@ui-sdk/react/dialog";
import type * as React from "react";

import { useUiLabels } from "../labels";
import { cn } from "../lib/utils";
import { buttonVariants } from "./button";
import { XIcon } from "./icons";

function Dialog({ ...props }: React.ComponentProps<typeof UiDialog>) {
  return <UiDialog {...props} />;
}

type DialogTriggerProps = Omit<React.ComponentProps<typeof UiDialogTrigger>, "className"> & {
  className?: string;
};

function DialogTrigger({ className, ...props }: DialogTriggerProps) {
  return <UiDialogTrigger data-slot="dialog-trigger" className={className} {...props} />;
}

type DialogCloseProps = Omit<React.ComponentProps<typeof UiDialogClose>, "className"> & {
  className?: string;
};

function DialogClose({ className, ...props }: DialogCloseProps) {
  return <UiDialogClose data-slot="dialog-close" className={className} {...props} />;
}

type DialogOverlayProps = Omit<React.ComponentProps<typeof DialogBackdrop>, "className"> & {
  className?: string;
};

function DialogOverlay({ className, ...props }: DialogOverlayProps) {
  return (
    <DialogBackdrop
      data-slot="dialog-backdrop"
      className={cn(
        "fixed inset-0 z-50 m-0 size-auto border-0 bg-overlay p-0 motion-safe:transition-opacity motion-safe:duration-150 data-ending-style:opacity-0 data-starting-style:opacity-0",
        className,
      )}
      {...props}
    />
  );
}

type DialogContentProps = Omit<
  React.ComponentProps<typeof UiDialogContent>,
  "className" | "children"
> & {
  className?: string;
  children?: React.ReactNode;
  showCloseButton?: boolean;
};

function DialogContent({
  className,
  children,
  showCloseButton = true,
  ...props
}: DialogContentProps) {
  const labels = useUiLabels();
  return (
    <>
      <DialogOverlay />
      <UiDialogContent
        data-slot="dialog-content"
        className={cn(
          "fixed inset-0 z-50 m-auto grid h-fit max-h-[calc(100dvh-2rem)] w-[calc(100%-2rem)] gap-4 overflow-y-auto rounded-md border border-border bg-popover p-6 text-popover-foreground shadow-sheet outline-none motion-safe:transition-[opacity,scale] motion-safe:duration-150 data-ending-style:scale-95 data-ending-style:opacity-0 data-starting-style:scale-95 data-starting-style:opacity-0 sm:max-w-lg",
          className,
        )}
        {...props}
      >
        {children}
        {showCloseButton && (
          <UiDialogClose
            aria-label={labels.close}
            className={cn(
              buttonVariants({ variant: "ghost", size: "icon-sm" }),
              "absolute top-4 right-4",
            )}
          >
            <XIcon aria-hidden="true" />
          </UiDialogClose>
        )}
      </UiDialogContent>
    </>
  );
}

function DialogHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="dialog-header"
      className={cn("flex flex-col gap-2 text-center sm:text-left", className)}
      {...props}
    />
  );
}

function DialogFooter({
  className,
  showCloseButton = false,
  children,
  ...props
}: React.ComponentProps<"div"> & {
  showCloseButton?: boolean;
}) {
  const labels = useUiLabels();
  return (
    <div
      data-slot="dialog-footer"
      className={cn("flex flex-col-reverse gap-2 sm:flex-row sm:justify-end", className)}
      {...props}
    >
      {children}
      {showCloseButton && (
        <UiDialogClose className={buttonVariants({ variant: "outline" })}>
          {labels.close}
        </UiDialogClose>
      )}
    </div>
  );
}

type DialogTitleProps = Omit<React.ComponentProps<typeof UiDialogTitle>, "className"> & {
  className?: string;
};

function DialogTitle({ className, ...props }: DialogTitleProps) {
  return (
    <UiDialogTitle
      data-slot="dialog-title"
      className={cn("font-semibold text-lg leading-none", className)}
      {...props}
    />
  );
}

type DialogDescriptionProps = Omit<
  React.ComponentProps<typeof UiDialogDescription>,
  "className"
> & {
  className?: string;
};

function DialogDescription({ className, ...props }: DialogDescriptionProps) {
  return (
    <UiDialogDescription
      data-slot="dialog-description"
      className={cn("text-muted-foreground text-sm", className)}
      {...props}
    />
  );
}

export {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogOverlay,
  DialogTitle,
  DialogTrigger,
};
