"use client";

import { createBrowserSupabase } from "@sumdoor/supabase/clients/browser";
import {
  parseSpaceBroadcastEvent,
  type SpaceBroadcastEvent,
  spaceChannelTopic,
} from "@sumdoor/supabase/realtime";
import { useEffect, useRef, useState } from "react";

export type RealtimeStatus = "idle" | "connecting" | "subscribed" | "error";

export interface UseRealtimeResult {
  readonly status: RealtimeStatus;
  readonly lastEvent: SpaceBroadcastEvent | null;
}

type BrowserSupabase = ReturnType<typeof createBrowserSupabase>;
type RealtimeChannel = ReturnType<BrowserSupabase["channel"]>;

interface TopicListener {
  readonly onStatus: (status: RealtimeStatus) => void;
  readonly onEvent: (event: SpaceBroadcastEvent) => void;
}

interface SharedTopicSubscription {
  status: RealtimeStatus;
  readonly listeners: Set<TopicListener>;
  readonly dispose: () => void;
}

const clientTopics = new WeakMap<BrowserSupabase, Map<string, SharedTopicSubscription>>();

function getTopicMap(supabase: BrowserSupabase): Map<string, SharedTopicSubscription> {
  let topics = clientTopics.get(supabase);
  if (topics === undefined) {
    topics = new Map<string, SharedTopicSubscription>();
    clientTopics.set(supabase, topics);
  }
  return topics;
}

function acquireTopicSubscription(
  supabase: BrowserSupabase,
  topic: string,
  listener: TopicListener,
): () => void {
  const topics = getTopicMap(supabase);
  let entry = topics.get(topic);

  if (entry === undefined) {
    const listeners = new Set<TopicListener>();
    let disposed = false;
    let opening = false;
    let channel: RealtimeChannel | null = null;
    let currentStatus: RealtimeStatus = "connecting";

    const setSharedStatus = (next: RealtimeStatus) => {
      if (disposed) return;
      currentStatus = next;
      if (entry !== undefined) {
        entry.status = next;
      }
      for (const subscriber of listeners) {
        subscriber.onStatus(next);
      }
    };

    const openChannel = async (accessToken: string) => {
      if (disposed || channel !== null || opening) return;
      opening = true;
      try {
        await supabase.realtime.setAuth(accessToken);
        if (disposed || channel !== null) return;

        channel = supabase
          .channel(topic, { config: { private: true } })
          .on("broadcast", { event: "*" }, (rawMessage) => {
            const parsed = parseSpaceBroadcastEvent(rawMessage);
            if (parsed === null) return;
            for (const subscriber of listeners) {
              subscriber.onEvent(parsed);
            }
          })
          .subscribe((channelStatus) => {
            if (disposed) return;
            if (channelStatus === "SUBSCRIBED") {
              setSharedStatus("subscribed");
            } else if (
              channelStatus === "CHANNEL_ERROR" ||
              channelStatus === "TIMED_OUT" ||
              channelStatus === "CLOSED"
            ) {
              if (channelStatus === "CLOSED") {
                channel = null;
              }
              setSharedStatus("error");
            }
          });
      } finally {
        opening = false;
      }
    };

    const connect = async () => {
      try {
        const { data, error } = await supabase.auth.getSession();
        if (disposed) return;
        if (error !== null) {
          setSharedStatus("error");
          return;
        }
        const accessToken = data.session?.access_token;
        if (accessToken === undefined) {
          setSharedStatus("error");
          return;
        }
        await openChannel(accessToken);
      } catch {
        setSharedStatus("error");
      }
    };

    const { data: authListener } = supabase.auth.onAuthStateChange((authEvent, session) => {
      if (disposed) return;
      if (authEvent === "SIGNED_OUT") {
        if (channel !== null) {
          const activeChannel = channel;
          channel = null;
          void supabase.removeChannel(activeChannel);
        }
        setSharedStatus("idle");
        return;
      }
      if (
        (authEvent === "TOKEN_REFRESHED" || authEvent === "SIGNED_IN") &&
        session?.access_token !== undefined
      ) {
        void (async () => {
          try {
            if (channel === null && !opening) {
              setSharedStatus("connecting");
              await openChannel(session.access_token);
            } else {
              await supabase.realtime.setAuth(session.access_token);
            }
          } catch {
            setSharedStatus("error");
          }
        })();
      }
    });

    const dispose = () => {
      disposed = true;
      authListener.subscription.unsubscribe();
      if (channel !== null) {
        const activeChannel = channel;
        channel = null;
        void supabase.removeChannel(activeChannel);
      }
      topics.delete(topic);
    };

    entry = {
      status: currentStatus,
      listeners,
      dispose,
    };
    topics.set(topic, entry);
    void connect();
  }

  entry.listeners.add(listener);
  listener.onStatus(entry.status);

  const shared = entry;
  return () => {
    shared.listeners.delete(listener);
    if (shared.listeners.size === 0) {
      shared.dispose();
    }
  };
}

export function useRealtime(
  spaceId: string | null | undefined,
  onEvent?: (event: SpaceBroadcastEvent) => void,
): UseRealtimeResult {
  const activeSpaceId =
    spaceId !== null && spaceId !== undefined && spaceId !== "" ? spaceId : null;
  const [state, setState] = useState<{
    readonly spaceId: string | null;
    readonly status: RealtimeStatus;
    readonly lastEvent: SpaceBroadcastEvent | null;
  }>({ spaceId: activeSpaceId, status: "idle", lastEvent: null });
  const onEventRef = useRef(onEvent);

  useEffect(() => {
    onEventRef.current = onEvent;
  }, [onEvent]);

  useEffect(() => {
    if (activeSpaceId === null) {
      return;
    }

    const supabase = createBrowserSupabase();
    const topic = spaceChannelTopic(activeSpaceId);
    return acquireTopicSubscription(supabase, topic, {
      onStatus: (nextStatus) => {
        setState((current) => ({
          spaceId: activeSpaceId,
          status: nextStatus,
          lastEvent: current.spaceId === activeSpaceId ? current.lastEvent : null,
        }));
      },
      onEvent: (event) => {
        setState((current) => ({
          spaceId: activeSpaceId,
          status: current.spaceId === activeSpaceId ? current.status : "idle",
          lastEvent: event,
        }));
        onEventRef.current?.(event);
      },
    });
  }, [activeSpaceId]);

  if (activeSpaceId === null || state.spaceId !== activeSpaceId) {
    return { status: "idle", lastEvent: null };
  }
  return { status: state.status, lastEvent: state.lastEvent };
}
