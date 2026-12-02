"use client";

import { Input as UiInput, InputClear, InputGroup } from "@ui-sdk/react/input";
import type * as React from "react";

import { cn, focusRing } from "../lib/utils";

type InputProps = Omit<React.ComponentProps<typeof UiInput>, "className"> & {
  className?: string;
};

function Input({ className, type, ...props }: InputProps) {
  return (
    <UiInput
      type={type}
      data-slot="input"
      className={cn(
        "h-9 w-full min-w-0 rounded-md border border-input bg-transparent px-3 py-1 text-base selection:bg-primary selection:text-primary-foreground file:inline-flex file:h-7 file:border-0 file:bg-transparent file:font-medium file:text-foreground file:text-sm placeholder:text-muted-foreground disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-50 data-disabled:pointer-events-none data-disabled:cursor-not-allowed data-disabled:opacity-50 aria-invalid:border-destructive data-invalid:border-destructive md:text-sm",
        focusRing,
        className,
      )}
      {...props}
    />
  );
}

export { Input, InputClear, InputGroup };
