"use client";

import { createContext, type ReactNode, useContext, useEffect, useState } from "react";

const MaskContext = createContext<{ masked: boolean; setMasked: (masked: boolean) => void }>({
  masked: false,
  setMasked: () => {},
});

function typingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName);
}

export function MaskProvider({ children }: { children: ReactNode }) {
  const [masked, setMasked] = useState(false);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "m" || event.metaKey || event.ctrlKey || event.altKey) return;
      if (typingTarget(event.target)) return;
      setMasked((current) => !current);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return <MaskContext value={{ masked, setMasked }}>{children}</MaskContext>;
}

export function useMask() {
  return useContext(MaskContext);
}
