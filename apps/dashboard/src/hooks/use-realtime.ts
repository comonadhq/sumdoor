"use client";

import { createBrowserSupabase } from "@nech/supabase/clients/browser";
import {
  parseSpaceBroadcastEvent,
  type SpaceBroadcastEvent,
  spaceChannelTopic,
} from "@nech/supabase/realtime";
import { useEffect, useRef, useState } from "react";

export type RealtimeStatus = "idle" | "connecting" | "subscribed" | "error";

export interface UseRealtimeResult {
  readonly status: RealtimeStatus;
  readonly lastEvent: SpaceBroadcastEvent | null;
}

export function useRealtime(
  spaceId: string | null | undefined,
  onEvent?: (event: SpaceBroadcastEvent) => void,
): UseRealtimeResult {
  const [status, setStatus] = useState<RealtimeStatus>("idle");
  const [lastEvent, setLastEvent] = useState<SpaceBroadcastEvent | null>(null);
  const onEventRef = useRef(onEvent);
  onEventRef.current = onEvent;

  useEffect(() => {
    if (spaceId === null || spaceId === undefined || spaceId === "") {
      setStatus("idle");
      return;
    }

    let cancelled = false;
    const supabase = createBrowserSupabase();
    let channel: ReturnType<typeof supabase.channel> | null = null;
    setStatus("connecting");

    const connect = async () => {
      const { data } = await supabase.auth.getSession();
      if (cancelled) return;
      const accessToken = data.session?.access_token;
      if (accessToken === undefined) {
        setStatus("error");
        return;
      }

      await supabase.realtime.setAuth(accessToken);
      if (cancelled) return;

      const topic = spaceChannelTopic(spaceId);
      channel = supabase
        .channel(topic, { config: { private: true } })
        .on("broadcast", { event: "*" }, (rawMessage) => {
          const parsed = parseSpaceBroadcastEvent(rawMessage);
          if (parsed === null) return;
          setLastEvent(parsed);
          onEventRef.current?.(parsed);
        })
        .subscribe((channelStatus) => {
          if (cancelled) return;
          if (channelStatus === "SUBSCRIBED") {
            setStatus("subscribed");
          } else if (
            channelStatus === "CHANNEL_ERROR" ||
            channelStatus === "TIMED_OUT" ||
            channelStatus === "CLOSED"
          ) {
            setStatus("error");
          }
        });
    };

    void connect();

    return () => {
      cancelled = true;
      if (channel !== null) {
        void supabase.removeChannel(channel);
      }
    };
  }, [spaceId]);

  return { status, lastEvent };
}
