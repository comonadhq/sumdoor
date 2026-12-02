"use client";

import { Label as UiLabel } from "@ui-sdk/react/label";
import type * as React from "react";

import { cn } from "../lib/utils";

type LabelProps = Omit<React.ComponentProps<typeof UiLabel>, "className"> & {
  className?: string;
};

function Label({ className, ...props }: LabelProps) {
  return (
    <UiLabel
      data-slot="label"
      className={cn(
        "flex items-center gap-2 font-medium text-sm leading-none select-none group-data-[disabled=true]:pointer-events-none group-data-[disabled=true]:opacity-50 peer-disabled:cursor-not-allowed peer-disabled:opacity-50",
        className,
      )}
      {...props}
    />
  );
}

export { Label };
