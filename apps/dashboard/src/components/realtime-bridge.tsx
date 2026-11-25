"use client";

import { useRealtime } from "../hooks/use-realtime";
import { useSyncStatus } from "../hooks/use-sync-status";

export function RealtimeBridge({ spaceId }: { readonly spaceId: string }) {
  const { status, lastEvent } = useRealtime(spaceId);
  const sync = useSyncStatus(spaceId);

  const eventSummary =
    lastEvent === null ? "" : `${lastEvent.table}:${lastEvent.op}:${lastEvent.id}`;

  return (
    <div
      data-slot="realtime-bridge"
      data-realtime-status={status}
      data-realtime-space={spaceId}
      data-last-realtime-event={eventSummary}
      data-sync-status={sync.status}
      className="sr-only"
      aria-hidden="true"
    />
  );
}
