"use client";

import { useState } from "react";

function initials(name: string): string {
  const all = name.split(/\s+/).filter((word) => /^\p{L}/u.test(word));
  const capitalised = all.filter((word) => /^\p{Lu}/u.test(word));
  const words = capitalised.length > 0 ? capitalised : all;
  const letters = words.slice(0, 2).map((word) => word.charAt(0).toUpperCase());
  return letters.join("") || "?";
}

export function LogoImg({ src, name, size = 24 }: { src?: string; name: string; size?: number }) {
  const [failed, setFailed] = useState(false);
  const px = Math.min(size, 128);

  if (!src || failed) {
    return (
      <span
        role="img"
        aria-label={name}
        style={{ width: px, height: px, fontSize: Math.max(9, Math.round(px * 0.4)) }}
        className="inline-flex shrink-0 select-none items-center justify-center rounded-md bg-muted font-medium text-muted-foreground"
      >
        {initials(name)}
      </span>
    );
  }

  return (
    <img
      src={src}
      alt={name}
      width={px}
      height={px}
      loading="lazy"
      referrerPolicy="origin"
      onError={() => setFailed(true)}
      ref={(element) => {
        if (element?.complete && element.naturalWidth === 0) setFailed(true);
      }}
      className="shrink-0 rounded-md"
    />
  );
}
