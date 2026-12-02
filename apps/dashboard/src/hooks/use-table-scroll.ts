"use client";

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
  containerEl,
  scrollableColumnWidths,
  contentWidth,
}: {
  readonly containerEl: HTMLElement | null;
  readonly scrollableColumnWidths: readonly number[];
  readonly contentWidth: number;
}) {
  const [canScrollLeft, setCanScrollLeft] = useState(false);
  const [canScrollRight, setCanScrollRight] = useState(false);

  const sync = useCallback(() => {
    if (containerEl === null) {
      setCanScrollLeft(false);
      setCanScrollRight(false);
      return;
    }
    const maxScroll = Math.max(0, containerEl.scrollWidth - containerEl.clientWidth);
    setCanScrollLeft(containerEl.scrollLeft > 1);
    setCanScrollRight(containerEl.scrollLeft < maxScroll - 1);
  }, [containerEl]);

  const scrollByColumn = useCallback(
    (direction: "left" | "right") => {
      if (containerEl === null) return;
      const maxScroll = Math.max(0, containerEl.scrollWidth - containerEl.clientWidth);
      const target = computeColumnScrollTarget(
        containerEl.scrollLeft,
        scrollableColumnWidths,
        direction,
        maxScroll,
      );
      const reducedMotion =
        typeof window !== "undefined" &&
        typeof window.matchMedia === "function" &&
        window.matchMedia("(prefers-reduced-motion: reduce)").matches;
      containerEl.scrollTo({ left: target, behavior: reducedMotion ? "auto" : "smooth" });
    },
    [containerEl, scrollableColumnWidths],
  );

  useEffect(() => {
    if (containerEl === null) return;
    void contentWidth;
    const frame = window.requestAnimationFrame(sync);
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey
      ) {
        return;
      }
      const target = event.target;
      if (target instanceof HTMLElement && target !== event.currentTarget) {
        const tag = target.tagName;
        if (
          tag === "INPUT" ||
          tag === "TEXTAREA" ||
          tag === "SELECT" ||
          target.getAttribute("role") === "combobox"
        ) {
          return;
        }
        if (target.dataset.columnDrag !== undefined || target.dataset.columnResize !== undefined) {
          return;
        }
      }
      if (event.key === "ArrowLeft") {
        event.preventDefault();
        scrollByColumn("left");
      } else if (event.key === "ArrowRight") {
        event.preventDefault();
        scrollByColumn("right");
      }
    };
    containerEl.addEventListener("scroll", sync, { passive: true });
    containerEl.addEventListener("keydown", onKeyDown);
    const observer = new ResizeObserver(sync);
    observer.observe(containerEl);
    return () => {
      window.cancelAnimationFrame(frame);
      containerEl.removeEventListener("scroll", sync);
      containerEl.removeEventListener("keydown", onKeyDown);
      observer.disconnect();
    };
  }, [containerEl, contentWidth, scrollByColumn, sync]);

  return {
    canScrollLeft: containerEl !== null && canScrollLeft,
    canScrollRight: containerEl !== null && canScrollRight,
    scrollLeft: () => scrollByColumn("left"),
    scrollRight: () => scrollByColumn("right"),
  };
}
