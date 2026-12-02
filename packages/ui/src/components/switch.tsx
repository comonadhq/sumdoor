"use client";

import { Switch as UiSwitch, SwitchThumb } from "@ui-sdk/react/switch";
import type * as React from "react";

import { cn, focusRing } from "../lib/utils";

type SwitchProps = Omit<React.ComponentProps<typeof UiSwitch>, "className"> & {
  className?: string;
};

function Switch({ className, ...props }: SwitchProps) {
  return (
    <UiSwitch
      data-slot="switch"
      className={cn(
        "peer inline-flex h-5 w-9 shrink-0 items-center rounded-md border border-transparent bg-input p-px motion-safe:transition-colors disabled:cursor-not-allowed disabled:opacity-50 data-disabled:cursor-not-allowed data-disabled:opacity-50 data-checked:bg-primary",
        focusRing,
        className,
      )}
      {...props}
    >
      <SwitchThumb
        data-slot="switch-thumb"
        className="pointer-events-none block size-4 translate-x-0 rounded-sm bg-background motion-safe:transition-transform data-checked:translate-x-4"
      />
    </UiSwitch>
  );
}

export { Switch };
