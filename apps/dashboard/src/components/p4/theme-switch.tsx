"use client";

import { Monitor, Moon, Sun } from "lucide-react";
import { useTheme } from "next-themes";
import { useSyncExternalStore } from "react";

const OPTIONS = [
  { value: "system", name: "System", Icon: Monitor },
  { value: "light", name: "Light", Icon: Sun },
  { value: "dark", name: "Dark", Icon: Moon },
] as const;

const subscribe = () => () => {};

export function ThemeSwitch() {
  const { theme, setTheme } = useTheme();
  const hydrated = useSyncExternalStore(
    subscribe,
    () => true,
    () => false,
  );
  const current = hydrated ? (theme ?? "system") : undefined;

  return (
    <fieldset className="inline-flex h-9 items-center gap-0.5 rounded-md border border-border bg-card p-0.5">
      <legend className="sr-only">Theme</legend>
      {OPTIONS.map(({ value, name, Icon }) => {
        const selected = current === value;
        return (
          <button
            key={value}
            type="button"
            aria-pressed={selected}
            onClick={() => setTheme(value)}
            className={`inline-flex h-7 items-center gap-1.5 rounded-md border px-2.5 font-medium text-xs focus-visible:outline-2 focus-visible:outline-ring focus-visible:outline-offset-2 ${
              selected
                ? "border-input bg-background text-foreground"
                : "border-transparent text-muted-foreground hover:text-foreground"
            }`}
          >
            <Icon aria-hidden size={16} strokeWidth={1.5} />
            {name}
          </button>
        );
      })}
    </fieldset>
  );
}
