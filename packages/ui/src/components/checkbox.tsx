"use client";

import { Checkbox as UiCheckbox, CheckboxIndicator } from "@ui-sdk/react/checkbox";
import type * as React from "react";

import { cn, focusRing } from "../lib/utils";
import { CheckIcon, MinusIcon } from "./icons";

type CheckboxProps = Omit<React.ComponentProps<typeof UiCheckbox>, "className"> & {
  className?: string;
};

function Checkbox({ className, ...props }: CheckboxProps) {
  return (
    <UiCheckbox
      data-slot="checkbox"
      className={cn(
        "peer size-4 shrink-0 rounded-sm border border-input disabled:cursor-not-allowed disabled:opacity-50 data-disabled:cursor-not-allowed data-disabled:opacity-50 aria-invalid:border-destructive data-checked:border-primary data-checked:bg-primary data-checked:text-primary-foreground data-indeterminate:border-primary data-indeterminate:bg-primary data-indeterminate:text-primary-foreground",
        focusRing,
        className,
      )}
      {...props}
    >
      <CheckboxIndicator
        data-slot="checkbox-indicator"
        className="grid place-content-center text-current"
      >
        {(state) =>
          state.indeterminate ? <MinusIcon aria-hidden="true" /> : <CheckIcon aria-hidden="true" />
        }
      </CheckboxIndicator>
    </UiCheckbox>
  );
}

export { Checkbox };
