"use client";

import type { SpaceBroadcastEvent } from "@nech/supabase/realtime";
import { useCallback, useState } from "react";
import { useRealtime } from "./use-realtime";

export type SyncStatusState =
  | { readonly status: "idle"; readonly lastRunId: null }
  | { readonly status: "updating"; readonly lastRunId: string };

export function useSyncStatus(spaceId: string | null | undefined): SyncStatusState {
  const [syncState, setSyncState] = useState<SyncStatusState>({
    status: "idle",
    lastRunId: null,
  });

  const handleEvent = useCallback((event: SpaceBroadcastEvent) => {
    if (event.table !== "sync_runs") return;
    if (event.op === "DELETE") {
      setSyncState({ status: "idle", lastRunId: null });
      return;
    }
    const rawStatus = event.record?.status;
    if (rawStatus === "running" || rawStatus === "queued") {
      setSyncState({ status: "updating", lastRunId: event.id });
      return;
    }
    setSyncState({ status: "idle", lastRunId: null });
  }, []);

  useRealtime(spaceId, handleEvent);
  return syncState;
}
