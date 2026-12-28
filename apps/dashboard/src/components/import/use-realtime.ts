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
      if (closed) return;
      void client.invalidateQueries({ queryKey: trpc.imports.preview.pathKey() });
      void client.invalidateQueries({ queryKey: trpc.imports.list.pathKey() });
    };
    const channel = supabase
      .channel(spaceChannelTopic(spaceId), { config: { private: true } })
      .on("broadcast", { event: "UPDATE" }, refresh)
      .on("broadcast", { event: "INSERT" }, refresh)
      .subscribe((status) => {
        if (status === "SUBSCRIBED") refresh();
      });
    return () => {
      closed = true;
      void supabase.removeChannel(channel);
    };
  }, [active, spaceId, client, trpc]);
}
