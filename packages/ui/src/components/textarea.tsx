"use client";

import { Textarea as UiTextarea } from "@ui-sdk/react/textarea";
import type * as React from "react";

import { cn, focusRing } from "../lib/utils";

type TextareaProps = Omit<React.ComponentProps<typeof UiTextarea>, "className"> & {
  className?: string;
};

function Textarea({ className, ...props }: TextareaProps) {
  return (
    <UiTextarea
      data-slot="textarea"
      className={cn(
        "field-sizing-content flex min-h-16 w-full rounded-md border border-input bg-transparent px-3 py-2 text-base placeholder:text-muted-foreground disabled:cursor-not-allowed disabled:opacity-50 data-disabled:cursor-not-allowed data-disabled:opacity-50 aria-invalid:border-destructive data-invalid:border-destructive md:text-sm",
        focusRing,
        className,
      )}
      {...props}
    />
  );
}

export { Textarea };
