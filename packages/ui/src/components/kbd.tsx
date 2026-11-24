import type { ReactNode } from "react";

export function Kbd({ children, label }: { children: ReactNode; label: string }) {
  return (
    <kbd
      aria-label={label}
      className="inline-flex min-h-5 items-center justify-center rounded-md border border-border bg-muted px-1 font-mono text-2xs text-muted-foreground"
    >
      {children}
    </kbd>
  );
}
