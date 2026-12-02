"use client";

import { Button as UiButton } from "@ui-sdk/react/button";
import type { VariantProps } from "class-variance-authority";
import type * as React from "react";

import { buttonVariants } from "../lib/button-variants";
import { cn } from "../lib/utils";

type ButtonProps = Omit<React.ComponentProps<typeof UiButton>, "className"> &
  VariantProps<typeof buttonVariants> & {
    className?: string;
    unstyled?: boolean;
  };

function Button({
  className,
  variant = "default",
  size = "default",
  unstyled = false,
  ...props
}: ButtonProps) {
  return (
    <UiButton
      data-slot="button"
      data-variant={unstyled ? "unstyled" : variant}
      data-size={unstyled ? "unstyled" : size}
      className={unstyled ? className : cn(buttonVariants({ variant, size, className }))}
      {...props}
    />
  );
}

export { Button, buttonVariants };
