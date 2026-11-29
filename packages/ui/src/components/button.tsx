"use client";

import { Button as UiButton } from "@ui-sdk/react/button";
import { cva, type VariantProps } from "class-variance-authority";
import type * as React from "react";
import { cn, focusRing } from "../lib/utils";

const buttonVariants = cva(
  [
    "inline-flex shrink-0 items-center justify-center gap-2 rounded-md font-medium text-sm whitespace-nowrap motion-safe:transition-colors disabled:pointer-events-none disabled:opacity-50 data-disabled:pointer-events-none data-disabled:opacity-50 aria-invalid:border-destructive [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
    focusRing,
  ],
  {
    variants: {
      variant: {
        default: "bg-primary text-primary-foreground hover:bg-primary/90",
        destructive: "bg-destructive text-destructive-foreground hover:bg-destructive/90",
        outline: "border border-border bg-background hover:bg-accent",
        ghost: "hover:bg-accent",
        link: "underline decoration-1 decoration-input underline-offset-3 hover:decoration-foreground",
      },
      size: {
        default: "h-9 px-4 py-2 has-[>svg]:px-3",
        sm: "h-8 gap-1.5 px-3 has-[>svg]:px-2.5",
        chip: "h-7 gap-1.5 px-2.5 text-xs has-[>svg]:px-2",
        icon: "size-9",
        "icon-sm": "size-8",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  },
);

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
