"use client";

import { Radio, RadioIndicator, RadioGroup as UiRadioGroup } from "@ui-sdk/react/radio";
import type * as React from "react";
import { cn, focusRing } from "../lib/utils";

type RadioGroupProps = Omit<React.ComponentProps<typeof UiRadioGroup>, "className"> & {
  className?: string;
};

function RadioGroup({ className, ...props }: RadioGroupProps) {
  return (
    <UiRadioGroup data-slot="radio-group" className={cn("grid gap-3", className)} {...props} />
  );
}

type RadioGroupItemProps = Omit<React.ComponentProps<typeof Radio>, "className"> & {
  className?: string;
};

function RadioGroupItem({ className, ...props }: RadioGroupItemProps) {
  return (
    <Radio
      data-slot="radio-group-item"
      className={cn(
        "aspect-square size-4 shrink-0 rounded-full border border-input disabled:cursor-not-allowed disabled:opacity-50 data-disabled:cursor-not-allowed data-disabled:opacity-50 aria-invalid:border-destructive data-checked:border-primary",
        focusRing,
        className,
      )}
      {...props}
    >
      <RadioIndicator
        data-slot="radio-group-indicator"
        className="flex size-full items-center justify-center"
      >
        <span className="size-2 rounded-full bg-primary" />
      </RadioIndicator>
    </Radio>
  );
}

export { RadioGroup, RadioGroupItem };
