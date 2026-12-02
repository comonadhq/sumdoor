"use client";

import {
  Avatar as UiAvatar,
  AvatarFallback as UiAvatarFallback,
  AvatarImage as UiAvatarImage,
} from "@ui-sdk/react/avatar";
import type * as React from "react";

import { cn } from "../lib/utils";

type AvatarProps = Omit<React.ComponentProps<typeof UiAvatar>, "className"> & {
  className?: string;
  size?: "default" | "sm" | "lg";
};

function Avatar({ className, size = "default", ...props }: AvatarProps) {
  return (
    <UiAvatar
      data-slot="avatar"
      data-size={size}
      className={cn(
        "group/avatar relative flex size-8 shrink-0 overflow-hidden rounded-full select-none data-[size=lg]:size-10 data-[size=sm]:size-6",
        className,
      )}
      {...props}
    />
  );
}

type AvatarImageProps = Omit<React.ComponentProps<typeof UiAvatarImage>, "className"> & {
  className?: string;
};

function AvatarImage({ className, ...props }: AvatarImageProps) {
  return (
    <UiAvatarImage
      data-slot="avatar-image"
      className={cn("aspect-square size-full", className)}
      {...props}
    />
  );
}

type AvatarFallbackProps = Omit<React.ComponentProps<typeof UiAvatarFallback>, "className"> & {
  className?: string;
};

function AvatarFallback({ className, ...props }: AvatarFallbackProps) {
  return (
    <UiAvatarFallback
      data-slot="avatar-fallback"
      className={cn(
        "flex size-full items-center justify-center rounded-full bg-muted text-muted-foreground text-sm group-data-[size=sm]/avatar:text-xs",
        className,
      )}
      {...props}
    />
  );
}

export { Avatar, AvatarFallback, AvatarImage };
