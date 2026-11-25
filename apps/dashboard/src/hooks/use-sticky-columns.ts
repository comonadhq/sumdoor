"use client";

import { useMemo } from "react";

export interface StickyColumnInput {
  readonly id: string;
  readonly width: number;
  readonly sticky: boolean;
}

export interface StickyColumnsLayout {
  readonly leftOffsets: Readonly<Record<string, number>>;
  readonly lastStickyId: string | null;
}

export function computeStickyOffsets(columns: readonly StickyColumnInput[]): StickyColumnsLayout {
  const leftOffsets: Record<string, number> = {};
  let offset = 0;
  let lastStickyId: string | null = null;

  for (const column of columns) {
    if (!column.sticky) break;
    leftOffsets[column.id] = offset;
    offset += column.width;
    lastStickyId = column.id;
  }

  return { leftOffsets, lastStickyId };
}

export function useStickyColumns(columns: readonly StickyColumnInput[]): StickyColumnsLayout {
  return useMemo(() => computeStickyOffsets(columns), [columns]);
}
