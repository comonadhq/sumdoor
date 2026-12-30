"use client";

import { Skeleton } from "@sumdoor/ui/components/skeleton";
import { cn, focusRingInset } from "@sumdoor/ui/lib/utils";
import { useVirtualizer } from "@tanstack/react-virtual";
import { type ReactNode, useRef } from "react";

const ESTIMATED_CARD_PX = 132;
const INITIAL_RECT = { width: 390, height: 640 };
const SKELETON_CARDS = ["card-1", "card-2", "card-3", "card-4"] as const;

export function CardList<TRow>({
  ariaLabel,
  loadingLabel,
  rows,
  loading,
  getRowId,
  renderCard,
  isSelected,
  fitContent = false,
}: {
  readonly fitContent?: boolean;
  readonly ariaLabel: string;
  readonly loadingLabel: string;
  readonly rows: readonly TRow[];
  readonly loading: boolean;
  readonly getRowId: (row: TRow) => string;
  readonly renderCard: (row: TRow) => ReactNode;
  readonly isSelected?: (row: TRow) => boolean;
}) {
  const scrollRef = useRef<HTMLElement | null>(null);
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => ESTIMATED_CARD_PX,
    measureElement: (element) => {
      const height = element.getBoundingClientRect().height;
      return height > 0 ? height : ESTIMATED_CARD_PX;
    },
    getItemKey: (index) => {
      const row = rows[index];
      return row === undefined ? index : getRowId(row);
    },
    overscan: 4,
    initialRect: INITIAL_RECT,
  });
  const cards = virtualizer.getVirtualItems();
  const offset = cards[0]?.start ?? 0;

  if (loading) {
    return (
      <div role="status" aria-label={loadingLabel} className="space-y-3 md:hidden">
        {SKELETON_CARDS.map((key) => (
          <Skeleton key={key} className="h-28 w-full" />
        ))}
      </div>
    );
  }
  return (
    <section
      ref={scrollRef}
      aria-label={ariaLabel}
      data-slot="transaction-cards"
      className={cn(
        "overflow-y-auto rounded-md border border-border bg-card md:hidden",
        fitContent ? "max-h-[70dvh]" : "h-[70dvh]",
        focusRingInset,
      )}
    >
      <div className="relative w-full" style={{ height: virtualizer.getTotalSize() }}>
        <ul className="absolute inset-x-0 top-0" style={{ transform: `translateY(${offset}px)` }}>
          {cards.map(({ index, key }) => {
            const row = rows[index];
            if (row === undefined) return null;
            const selected = isSelected?.(row) === true;
            return (
              <li
                key={key}
                ref={virtualizer.measureElement}
                data-index={index}
                data-slot="transaction-card"
                data-row-id={getRowId(row)}
                data-state={selected ? "selected" : undefined}
                aria-posinset={index + 1}
                aria-setsize={rows.length}
                className="relative border-b border-border p-4 text-sm data-[state=selected]:bg-accent"
              >
                {renderCard(row)}
              </li>
            );
          })}
        </ul>
      </div>
    </section>
  );
}
