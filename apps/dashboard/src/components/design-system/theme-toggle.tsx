"use client";

import { Button } from "@sumdoor/ui/components/button";
import { useTheme } from "next-themes";
import { useSyncExternalStore } from "react";

const emptySubscribe = () => () => {};

const OPTIONS = [
  { value: "light", text: "Light" },
  { value: "dark", text: "Dark" },
  { value: "system", text: "System" },
] as const;

export function ThemeToggle() {
  const { theme, setTheme } = useTheme();
  const mounted = useSyncExternalStore(
    emptySubscribe,
    () => true,
    () => false,
  );

  return (
    <fieldset
      data-slot="theme-toggle"
      className="inline-flex items-center gap-1 rounded-md border border-border bg-card p-1"
    >
      <legend className="sr-only">Theme</legend>
      {OPTIONS.map((option) => {
        const active = mounted && theme === option.value;
        return (
          <Button
            key={option.value}
            type="button"
            size="sm"
            variant={active ? "default" : "ghost"}
            aria-pressed={active}
            onClick={() => setTheme(option.value)}
          >
            {option.text}
          </Button>
        );
      })}
    </fieldset>
  );
}
