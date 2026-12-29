import { expect, test } from "bun:test";

import { reportsChanged } from "./realtime-bridge";

test("each private Activity insert refreshes reports even with no record", () => {
  const event = { table: "activities", op: "INSERT", id: "key" } as const;
  expect(reportsChanged("mine", event)).toBe(true);
  expect(reportsChanged("mine", { ...event, id: "next" })).toBe(true);
  expect(reportsChanged("mine", { ...event, op: "UPDATE" })).toBe(false);
  expect(reportsChanged("mine", { ...event, record: { space_id: "other" } })).toBe(false);
  expect(reportsChanged("mine", { ...event, table: "spaces", op: "UPDATE" })).toBe(true);
});
