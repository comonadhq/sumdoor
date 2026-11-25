"use client";

import type * as React from "react";
import { useCallback, useEffect, useState } from "react";

export function computeColumnScrollTarget(
  currentScrollLeft: number,
  columnWidths: readonly number[],
  direction: "left" | "right",
  maxScrollLeft: number,
): number {
  const clampedMax = Math.max(0, maxScrollLeft);
  if (clampedMax === 0 || columnWidths.length === 0) return 0;

  const stops: number[] = [0];
  let acc = 0;
  for (const width of columnWidths) {
    acc += Math.max(1, Math.round(width));
    if (acc < clampedMax) stops.push(acc);
  }
  stops.push(clampedMax);

  if (direction === "right") {
    const next = stops.find((stop) => stop > currentScrollLeft + 2);
    return next ?? clampedMax;
  }
  for (let i = stops.length - 1; i >= 0; i -= 1) {
    const stop = stops[i];
    if (stop !== undefined && stop < currentScrollLeft - 2) {
      return stop;
    }
  }
  return 0;
}

export function useTableScroll({
  containerRef,
  scrollableColumnWidths,
}: {
  readonly containerRef: React.RefObject<HTMLElement | null>;
  readonly scrollableColumnWidths: readonly number[];
}) {
  const [canScrollLeft, setCanScrollLeft] = useState(false);
  const [canScrollRight, setCanScrollRight] = useState(false);

  const sync = useCallback(() => {
    const el = containerRef.current;
    if (el === null) return;
    const maxScroll = Math.max(0, el.scrollWidth - el.clientWidth);
    setCanScrollLeft(el.scrollLeft > 1);
    setCanScrollRight(el.scrollLeft < maxScroll - 1);
  }, [containerRef]);

  useEffect(() => {
    const el = containerRef.current;
    if (el === null) return;
    sync();
    el.addEventListener("scroll", sync, { passive: true });
    const observer = new ResizeObserver(sync);
    observer.observe(el);
    return () => {
      el.removeEventListener("scroll", sync);
      observer.disconnect();
    };
  }, [containerRef, sync]);

  const scrollByColumn = useCallback(
    (direction: "left" | "right") => {
      const el = containerRef.current;
      if (el === null) return;
      const maxScroll = Math.max(0, el.scrollWidth - el.clientWidth);
      const target = computeColumnScrollTarget(
        el.scrollLeft,
        scrollableColumnWidths,
        direction,
        maxScroll,
      );
      el.scrollTo({ left: target, behavior: "smooth" });
    },
    [containerRef, scrollableColumnWidths],
  );

  const onContainerKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLElement>) => {
      if (event.defaultPrevented) return;
      const target = event.target;
      if (
        target instanceof HTMLElement &&
        target !== event.currentTarget &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.tagName === "BUTTON")
      ) {
        return;
      }
      if (event.key === "ArrowLeft") {
        event.preventDefault();
        scrollByColumn("left");
      } else if (event.key === "ArrowRight") {
        event.preventDefault();
        scrollByColumn("right");
      }
    },
    [scrollByColumn],
  );

  return {
    canScrollLeft,
    canScrollRight,
    scrollLeft: () => scrollByColumn("left"),
    scrollRight: () => scrollByColumn("right"),
    onContainerKeyDown,
  };
}
