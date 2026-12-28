import { createBrowserSupabase } from "@sumdoor/supabase/clients/browser";
import { spaceChannelTopic } from "@sumdoor/supabase/realtime";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";

import { useTRPC } from "../../trpc/client";

export function useImportRealtime(spaceId: string, active: boolean) {
  const client = useQueryClient();
  const trpc = useTRPC();
  useEffect(() => {
    if (!active) return;
    const supabase = createBrowserSupabase();
    let closed = false;
    const refresh = () => {
      if (!closed) void client.invalidateQueries({ queryKey: trpc.imports.preview.pathKey() });
    };
    const channel = supabase
      .channel(spaceChannelTopic(spaceId), { config: { private: true } })
      .on("broadcast", { event: "UPDATE" }, refresh)
      .subscribe((status) => {
        if (status === "SUBSCRIBED") refresh();
      });
    return () => {
      closed = true;
      void supabase.removeChannel(channel);
    };
  }, [active, spaceId, client, trpc]);
}
