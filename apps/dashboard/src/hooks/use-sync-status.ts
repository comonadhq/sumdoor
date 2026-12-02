"use client";

import type { SpaceBroadcastEvent } from "@sumdoor/supabase/realtime";
import { useCallback, useState } from "react";

import { useRealtime } from "./use-realtime";

export type SyncStatusState =
  | { readonly status: "idle"; readonly lastRunId: null }
  | { readonly status: "updating"; readonly lastRunId: string };

const IDLE_SYNC_STATE: SyncStatusState = { status: "idle", lastRunId: null };

export function useSyncStatus(spaceId: string | null | undefined): SyncStatusState {
  const activeSpaceId =
    spaceId !== null && spaceId !== undefined && spaceId !== "" ? spaceId : null;
  const [scopedState, setScopedState] = useState<{
    readonly spaceId: string | null;
    readonly value: SyncStatusState;
  }>({ spaceId: activeSpaceId, value: IDLE_SYNC_STATE });

  const handleEvent = useCallback(
    (event: SpaceBroadcastEvent) => {
      if (event.table !== "sync_runs") return;
      if (event.op === "DELETE") {
        setScopedState({ spaceId: activeSpaceId, value: IDLE_SYNC_STATE });
        return;
      }
      const rawStatus = event.record?.status;
      if (rawStatus === "running" || rawStatus === "queued") {
        setScopedState({
          spaceId: activeSpaceId,
          value: { status: "updating", lastRunId: event.id },
        });
        return;
      }
      setScopedState({ spaceId: activeSpaceId, value: IDLE_SYNC_STATE });
    },
    [activeSpaceId],
  );

  useRealtime(spaceId, handleEvent);
  if (activeSpaceId === null || scopedState.spaceId !== activeSpaceId) {
    return IDLE_SYNC_STATE;
  }
  return scopedState.value;
}
