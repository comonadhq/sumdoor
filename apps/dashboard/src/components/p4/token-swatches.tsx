"use client";

import { useCallback, useState } from "react";

export type TokenGroup = { title: string; tokens: readonly string[] };

function Swatch({ token }: { token: string }) {
  const [value, setValue] = useState("");
  const measure = useCallback(
    (element: HTMLSpanElement | null) => {
      if (!element) return;
      const raw = getComputedStyle(element).getPropertyValue(`--${token}`).trim();
      setValue(raw);
    },
    [token],
  );

  return (
    <li className="flex items-center gap-2.5 py-1.5">
      <span
        ref={measure}
        aria-hidden
        style={{ background: `var(--${token})` }}
        className="size-7 shrink-0 rounded-md border border-border"
      />
      <span className="flex min-w-0 flex-col">
        <code className="truncate font-mono text-foreground text-xs">--{token}</code>
        <code className="tabular truncate font-mono text-[11px] text-muted-foreground">
          {value || " "}
        </code>
      </span>
    </li>
  );
}

export function TokenSwatches({ groups }: { groups: readonly TokenGroup[] }) {
  return (
    <div className="grid gap-6 sm:grid-cols-2 xl:grid-cols-4">
      {groups.map((group) => (
        <div key={group.title}>
          <h4 className="mb-1 font-medium text-muted-foreground text-xs">{group.title}</h4>
          <ul>
            {group.tokens.map((token) => (
              <Swatch key={token} token={token} />
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}
