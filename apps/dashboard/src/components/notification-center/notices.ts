import type { SpaceBroadcastEvent } from "@sumdoor/supabase/realtime";

export function noticesChanged(spaceId: string, event: SpaceBroadcastEvent) {
  const source = event.record?.space_id;
  return event.table === "activities" && (source === undefined || source === spaceId);
}

export function visibleGroups<T extends { status: "read" | "unread" }>(
  groups: readonly { notices: T[] }[],
  view: "all" | "unread",
) {
  if (view === "all") return groups;
  return groups
    .map((group) => ({ notices: group.notices.filter((row) => row.status === "unread") }))
    .filter((group) => group.notices.length);
}
