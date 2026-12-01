"use client";

import type { SpaceBroadcastEvent } from "@sumdoor/supabase/realtime";
import { useCallback, useEffect, useState } from "react";
import { useRealtime } from "./use-realtime";

export type SyncStatusState =
  | { readonly status: "idle"; readonly lastRunId: null }
  | { readonly status: "updating"; readonly lastRunId: string };

const IDLE_SYNC_STATE: SyncStatusState = { status: "idle", lastRunId: null };

export function useSyncStatus(spaceId: string | null | undefined): SyncStatusState {
  const [syncState, setSyncState] = useState<SyncStatusState>(IDLE_SYNC_STATE);

  useEffect(() => {
    if (spaceId === null || spaceId === undefined || spaceId === "") {
      setSyncState(IDLE_SYNC_STATE);
      return;
    }
    setSyncState(IDLE_SYNC_STATE);
  }, [spaceId]);

  const handleEvent = useCallback((event: SpaceBroadcastEvent) => {
    if (event.table !== "sync_runs") return;
    if (event.op === "DELETE") {
      setSyncState(IDLE_SYNC_STATE);
      return;
    }
    const rawStatus = event.record?.status;
    if (rawStatus === "running" || rawStatus === "queued") {
      setSyncState({ status: "updating", lastRunId: event.id });
      return;
    }
    setSyncState(IDLE_SYNC_STATE);
  }, []);

  useRealtime(spaceId, handleEvent);
  return syncState;
}
