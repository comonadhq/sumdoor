"use client";

import type { SpaceBroadcastEvent } from "@sumdoor/supabase/realtime";
import { useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";

import { useRealtime } from "../hooks/use-realtime";
import { useSyncStatus } from "../hooks/use-sync-status";
import { useTRPC } from "../trpc/client";

export function reportsChanged(spaceId: string, event: SpaceBroadcastEvent) {
  const source = event.record?.space_id;
  return (
    (source === undefined || source === spaceId) &&
    ((event.table === "activities" && event.op === "INSERT") ||
      event.table === "spaces" ||
      event.table === "base_currency_runs")
  );
}

export function RealtimeBridge({ spaceId }: { readonly spaceId: string }) {
  const queryClient = useQueryClient();
  const trpc = useTRPC();

  const handleBroadcastEvent = useCallback(
    (event: SpaceBroadcastEvent) => {
      if (reportsChanged(spaceId, event))
        void queryClient.invalidateQueries(trpc.reports.pathFilter());
      if (event.table === "inbox_items" || event.table === "match_suggestions") {
        void queryClient.invalidateQueries(trpc.inbox.list.pathFilter());
        void queryClient.invalidateQueries(trpc.inbox.get.pathFilter());
        void queryClient.invalidateQueries(trpc.transactions.get.pathFilter());
        void queryClient.invalidateQueries(trpc.onboarding.get.pathFilter());
      }
      if (event.table === "inbox_blocklist")
        void queryClient.invalidateQueries(trpc.inbox.list.pathFilter());
      if (event.table === "spaces")
        void queryClient.invalidateQueries(trpc.inbox.address.pathFilter());
      if (event.table === "merchants") {
        void queryClient.invalidateQueries(trpc.merchants.pathFilter());
        void queryClient.invalidateQueries(trpc.search.pathFilter());
        void queryClient.invalidateQueries(trpc.transactions.pathFilter());
      }
      if (event.table === "spaces" || event.table === "base_currency_runs") {
        void queryClient.invalidateQueries({ queryKey: trpc.profile.get.queryKey() });
      }
    },
    [queryClient, trpc, spaceId],
  );

  const { status, lastEvent } = useRealtime(spaceId, handleBroadcastEvent);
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
