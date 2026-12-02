import { describe, expect, test } from "bun:test";

import {
  DRAG_ACTIVATION_DISTANCE_PX,
  exceedsDragThreshold,
  reorderColumnOrder,
} from "./use-table-dnd";

describe("use-table-dnd pure helpers [control:table-dnd]", () => {
  test("requires pointer travel at or beyond the 8px activation distance before starting a drag", () => {
    expect(DRAG_ACTIVATION_DISTANCE_PX).toBe(8);
    expect(exceedsDragThreshold(0, 0)).toBe(false);
    expect(exceedsDragThreshold(5, 5)).toBe(false);
    expect(exceedsDragThreshold(8, 0)).toBe(true);
    expect(exceedsDragThreshold(6, 6)).toBe(true);
  });

  test("reorders movable columns and refuses moving or targeting locked sticky columns", () => {
    const order = ["select", "date", "description", "account", "category", "status", "amount"];
    const locked = new Set(["select", "date", "description"]);

    expect(reorderColumnOrder(order, "status", "account", locked)).toEqual([
      "select",
      "date",
      "description",
      "status",
      "account",
      "category",
      "amount",
    ]);
    expect(reorderColumnOrder(order, "date", "account", locked)).toEqual(order);
    expect(reorderColumnOrder(order, "account", "date", locked)).toEqual(order);
  });
});
