"use client";

import type * as React from "react";
import { useCallback, useEffect, useRef, useState } from "react";

export const DRAG_ACTIVATION_DISTANCE_PX = 8;

export function exceedsDragThreshold(dx: number, dy: number): boolean {
  return Math.hypot(dx, dy) >= DRAG_ACTIVATION_DISTANCE_PX;
}

export function reorderColumnOrder(
  order: readonly string[],
  sourceId: string,
  targetId: string,
  lockedIds: ReadonlySet<string>,
): string[] {
  if (sourceId === targetId || lockedIds.has(sourceId) || lockedIds.has(targetId)) {
    return [...order];
  }
  const fromIndex = order.indexOf(sourceId);
  const toIndex = order.indexOf(targetId);
  if (fromIndex === -1 || toIndex === -1) return [...order];
  const next = [...order];
  const [moved] = next.splice(fromIndex, 1);
  if (moved === undefined) return [...order];
  next.splice(toIndex, 0, moved);
  return next;
}

export function useTableDnd({
  columnOrder,
  visibleColumnIds,
  lockedIds,
  tableRootRef,
  onOrderChange,
}: {
  readonly columnOrder: readonly string[];
  readonly visibleColumnIds?: readonly string[];
  readonly lockedIds: ReadonlySet<string>;
  readonly tableRootRef?: React.RefObject<HTMLElement | null>;
  readonly onOrderChange: (nextOrder: string[]) => void;
}) {
  const [draggingId, setDraggingId] = useState<string | null>(null);
  const [overId, setOverId] = useState<string | null>(null);
  const recentDragRef = useRef(false);
  const recentTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const activeCleanupRef = useRef<(() => void) | null>(null);
  const orderRef = useRef(columnOrder);
  const visibleOrderRef = useRef(visibleColumnIds ?? columnOrder);
  const lockedRef = useRef(lockedIds);
  const onOrderChangeRef = useRef(onOrderChange);

  useEffect(() => {
    orderRef.current = columnOrder;
    visibleOrderRef.current = visibleColumnIds ?? columnOrder;
    lockedRef.current = lockedIds;
    onOrderChangeRef.current = onOrderChange;
  }, [columnOrder, visibleColumnIds, lockedIds, onOrderChange]);

  useEffect(() => {
    return () => {
      activeCleanupRef.current?.();
      activeCleanupRef.current = null;
      if (recentTimerRef.current !== null) clearTimeout(recentTimerRef.current);
    };
  }, []);

  const markRecentDrag = useCallback(() => {
    recentDragRef.current = true;
    if (recentTimerRef.current !== null) clearTimeout(recentTimerRef.current);
    recentTimerRef.current = setTimeout(() => {
      recentDragRef.current = false;
      recentTimerRef.current = null;
    }, 150);
  }, []);

  const wasRecentDrag = useCallback(() => recentDragRef.current, []);

  const startDrag = useCallback(
    (columnId: string, event: React.PointerEvent<HTMLElement>) => {
      if (event.button !== 0 || lockedRef.current.has(columnId)) return;
      event.preventDefault();
      activeCleanupRef.current?.();
      const startX = event.clientX;
      const startY = event.clientY;
      let active = false;
      let currentTarget: string | null = null;

      const onPointerMove = (moveEvent: PointerEvent) => {
        const dx = moveEvent.clientX - startX;
        const dy = moveEvent.clientY - startY;
        if (!active) {
          if (!exceedsDragThreshold(dx, dy)) return;
          active = true;
          setDraggingId(columnId);
        }
        const hit = document.elementFromPoint(moveEvent.clientX, moveEvent.clientY);
        const header = hit?.closest<HTMLElement>("[data-column-id]");
        const root = tableRootRef?.current;
        const inSameTable =
          header !== null &&
          header !== undefined &&
          (root === null || root === undefined || root.contains(header));
        const targetId = inSameTable ? (header.dataset.columnId ?? null) : null;
        if (targetId !== null && !lockedRef.current.has(targetId)) {
          currentTarget = targetId;
          setOverId(targetId);
        } else {
          currentTarget = null;
          setOverId(null);
        }
      };

      const teardown = () => {
        window.removeEventListener("pointermove", onPointerMove);
        window.removeEventListener("pointerup", finish);
        window.removeEventListener("pointercancel", finish);
        if (activeCleanupRef.current === teardown) {
          activeCleanupRef.current = null;
        }
      };

      const finish = () => {
        teardown();
        if (active) {
          markRecentDrag();
          if (currentTarget !== null && currentTarget !== columnId) {
            const next = reorderColumnOrder(
              orderRef.current,
              columnId,
              currentTarget,
              lockedRef.current,
            );
            onOrderChangeRef.current(next);
          }
        }
        setDraggingId(null);
        setOverId(null);
      };

      activeCleanupRef.current = teardown;
      window.addEventListener("pointermove", onPointerMove);
      window.addEventListener("pointerup", finish);
      window.addEventListener("pointercancel", finish);
    },
    [markRecentDrag, tableRootRef],
  );

  const onHeaderKeyDown = useCallback(
    (columnId: string, event: React.KeyboardEvent<HTMLElement>) => {
      if (!event.altKey || (event.key !== "ArrowLeft" && event.key !== "ArrowRight")) return;
      if (lockedRef.current.has(columnId)) return;
      event.preventDefault();
      const visible = visibleOrderRef.current;
      const idx = visible.indexOf(columnId);
      if (idx === -1) return;
      const delta = event.key === "ArrowLeft" ? -1 : 1;
      const targetId = visible[idx + delta];
      if (targetId === undefined || lockedRef.current.has(targetId)) return;
      onOrderChangeRef.current(
        reorderColumnOrder(orderRef.current, columnId, targetId, lockedRef.current),
      );
    },
    [],
  );

  return {
    draggingId,
    overId,
    isDragging: draggingId !== null,
    wasRecentDrag,
    startDrag,
    onHeaderKeyDown,
  };
}
