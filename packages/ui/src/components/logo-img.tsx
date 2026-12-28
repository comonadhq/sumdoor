"use client";

import { monogram } from "@sumdoor/merchants";
import { type ReactNode, useState, useSyncExternalStore } from "react";

import { cn } from "../lib/utils";

export interface LogoImgProps {
  src?: string;
  name: string;
  size: number;
  className?: string;
  takenDown?: boolean;
  domain?: string;
  brandfetchClientId?: string;
}

const emptySubscribe = () => () => {};

function ImageSource({
  src,
  name,
  size,
  className,
  fallback,
}: LogoImgProps & { src: string; fallback: ReactNode }) {
  const [failed, setFailed] = useState(false);
  if (failed) return fallback;
  return (
    <img
      className={cn(className, "object-contain")}
      style={{ width: size, height: size }}
      src={src}
      loading="lazy"
      referrerPolicy="origin"
      width={size}
      height={size}
      alt={name}
      ref={(image) => {
        if (image?.complete && image.naturalWidth === 0) setFailed(true);
      }}
      onError={() => setFailed(true)}
    />
  );
}

function Brandfetch({
  domain,
  clientId,
  ...props
}: {
  domain: string;
  clientId: string;
  name: string;
  size: number;
  className: string;
  fallback: ReactNode;
}) {
  const mounted = useSyncExternalStore(
    emptySubscribe,
    () => true,
    () => false,
  );
  if (!mounted) return props.fallback;
  const url = `https://cdn.brandfetch.io/${encodeURIComponent(domain)}/w/128/h/128/fallback/404/icon?c=${encodeURIComponent(clientId)}`;
  return <ImageSource key={url} src={url} {...props} />;
}

export function LogoImg({
  src,
  name,
  size,
  className,
  takenDown,
  domain,
  brandfetchClientId,
}: LogoImgProps) {
  if (!Number.isInteger(size) || size < 1 || size > 128)
    throw new RangeError("Logo size must be 1 to 128");
  const classes = cn(
    "inline-flex shrink-0 items-center justify-center overflow-hidden rounded-md bg-muted text-xs font-medium text-muted-foreground",
    className,
  );
  const initials = (
    <span className={classes} style={{ width: size, height: size }} role="img" aria-label={name}>
      {monogram(name)}
    </span>
  );
  if (takenDown) return initials;
  const image = { name, size, className: classes };
  const fallback =
    domain?.trim() && brandfetchClientId?.trim() ? (
      <Brandfetch
        {...image}
        domain={domain.trim()}
        clientId={brandfetchClientId.trim()}
        fallback={initials}
      />
    ) : (
      initials
    );
  return src?.trim() ? (
    <ImageSource key={src} src={src} {...image} fallback={fallback} />
  ) : (
    fallback
  );
}
