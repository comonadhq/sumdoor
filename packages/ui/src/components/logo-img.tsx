"use client";

import { useState } from "react";

import { cn } from "../lib/utils";

export interface LogoImgProps {
  src?: string;
  name: string;
  size: number;
  className?: string;
}

export function LogoImg({ src, name, size, className }: LogoImgProps) {
  const [failedSrc, setFailedSrc] = useState<string>();
  if (!Number.isInteger(size) || size < 1 || size > 128)
    throw new RangeError("Logo size must be 1 to 128");
  const initials = name
    .trim()
    .split(/\s+/u)
    .slice(0, 2)
    .map((word) => Array.from(word)[0] ?? "")
    .join("")
    .toLocaleUpperCase();
  const classes = cn(
    "inline-flex shrink-0 items-center justify-center overflow-hidden rounded-md bg-muted text-xs font-medium text-muted-foreground",
    className,
  );
  if (src === undefined || src.length === 0 || failedSrc === src) {
    return (
      <span className={classes} style={{ width: size, height: size }} role="img" aria-label={name}>
        {initials}
      </span>
    );
  }
  return (
    <img
      className={classes}
      src={src}
      loading="lazy"
      referrerPolicy="origin"
      width={size}
      height={size}
      alt={name}
      ref={(image) => {
        if (image?.complete && image.naturalWidth === 0) setFailedSrc(src);
      }}
      onError={() => setFailedSrc(src)}
    />
  );
}
