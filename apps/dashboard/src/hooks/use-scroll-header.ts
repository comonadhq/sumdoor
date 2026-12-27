"use client";

import { useEffect, useRef } from "react";

const HEADER_HEIGHT_PX = 70;
const SCROLL_DELTA_THRESHOLD = 4;

export function useScrollHeader(): void {
  const lastYRef = useRef(0);

  useEffect(() => {
    const root = document.documentElement;
    const initialY = Math.max(0, window.scrollY);
    root.style.setProperty(
      "--header-offset",
      initialY > HEADER_HEIGHT_PX ? `-${HEADER_HEIGHT_PX}px` : "0px",
    );
    lastYRef.current = initialY;

    const onScroll = () => {
      const currentY = Math.max(0, window.scrollY);
      const delta = currentY - lastYRef.current;
      if (currentY <= HEADER_HEIGHT_PX) {
        root.style.setProperty("--header-offset", "0px");
        lastYRef.current = currentY;
      } else if (delta < -SCROLL_DELTA_THRESHOLD) {
        root.style.setProperty("--header-offset", "0px");
        lastYRef.current = currentY;
      } else if (delta > SCROLL_DELTA_THRESHOLD) {
        root.style.setProperty("--header-offset", `-${HEADER_HEIGHT_PX}px`);
        lastYRef.current = currentY;
      }
    };

    window.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      window.removeEventListener("scroll", onScroll);
      root.style.removeProperty("--header-offset");
    };
  }, []);
}
