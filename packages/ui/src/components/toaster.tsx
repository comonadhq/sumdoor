"use client";

import { useTheme } from "next-themes";
import type * as React from "react";
import { Toaster as Sonner, type ToasterProps } from "sonner";
import { CircleCheckIcon, InfoIcon, Loader2Icon, OctagonXIcon, TriangleAlertIcon } from "./icons";

type ToasterTheme = NonNullable<ToasterProps["theme"]>;

function toasterTheme(theme: string | undefined): ToasterTheme {
  return theme === "light" || theme === "dark" ? theme : "system";
}

const style: React.CSSProperties & Record<`--${string}`, string> = {
  "--normal-bg": "var(--popover)",
  "--normal-text": "var(--popover-foreground)",
  "--normal-border": "var(--border)",
  "--border-radius": "var(--radius)",
};

function Toaster({ ...props }: ToasterProps) {
  const { theme } = useTheme();

  return (
    <Sonner
      theme={toasterTheme(theme)}
      icons={{
        success: <CircleCheckIcon />,
        info: <InfoIcon />,
        warning: <TriangleAlertIcon />,
        error: <OctagonXIcon />,
        loading: <Loader2Icon className="motion-safe:animate-spin" />,
      }}
      style={style}
      {...props}
    />
  );
}

export { Toaster };
