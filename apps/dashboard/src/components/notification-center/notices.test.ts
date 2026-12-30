import { expect, test } from "bun:test";

import { noticesChanged, visibleGroups } from "./notices";

test("Broadcast refreshes the centre on own insert and read, even without a record", () => {
  const event = { table: "activities", op: "INSERT", id: "a" } as const;
  expect(noticesChanged("home", event)).toBe(true);
  expect(noticesChanged("home", { ...event, op: "UPDATE", record: { space_id: "home" } })).toBe(
    true,
  );
  expect(noticesChanged("home", { ...event, record: { space_id: "other" } })).toBe(false);
  expect(noticesChanged("home", { ...event, table: "spaces" })).toBe(false);
});
test("the unread filter keeps the remaining notices together and drops empty groups", () => {
  const read = { status: "read" } as const;
  const unread = { status: "unread" } as const;
  const groups = [{ notices: [read, unread, unread] }, { notices: [read] }];
  expect(visibleGroups(groups, "unread")).toEqual([{ notices: [unread, unread] }]);
  const filtered = visibleGroups(groups, "unread");
  expect(visibleGroups(filtered, "unread")).toEqual(filtered);
  expect(visibleGroups(groups, "all")).toEqual(groups);
});
