"use client";

import type { AppRouter } from "@sumdoor/api/trpc";
import { createBrowserSupabase } from "@sumdoor/supabase/clients/browser";
import { MutationCache, type QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createTRPCClient, type HTTPHeaders } from "@trpc/client";
import { createTRPCContext } from "@trpc/tanstack-react-query";
import { useRouter } from "next/navigation";
import {
  createContext,
  type ReactNode,
  startTransition,
  useContext,
  useEffect,
  useReducer,
  useState,
} from "react";

import { apiLinks } from "./links";
import { makeQueryClient } from "./query-client";
import { createRefreshQueue } from "./refresh-queue";

export const { TRPCProvider, useTRPC, useTRPCClient } = createTRPCContext<AppRouter>();

const RouterRefresh = createContext<Pick<
  ReturnType<typeof createRefreshQueue>,
  "request" | "wait"
> | null>(null);

export function useRouterRefresh() {
  const refresh = useContext(RouterRefresh);
  if (!refresh) throw new Error("Missing TRPCReactProvider");
  return refresh;
}

async function sessionBearer(): Promise<HTTPHeaders> {
  const { data } = await createBrowserSupabase().auth.getSession();
  const token = data.session?.access_token;
  return token === undefined ? {} : { authorization: `Bearer ${token}` };
}

export function TRPCReactProvider(props: {
  readonly children: ReactNode;
  readonly postQueries: readonly string[];
}) {
  const router = useRouter();
  const [revision, markRefreshed] = useReducer((value: number) => value + 1, 0);
  const [refresh] = useState(() =>
    createRefreshQueue(() => {
      startTransition(() => {
        // The marker commits with the refreshed server tree, even for a synchronous refresh.
        markRefreshed();
        router.refresh();
      });
    }),
  );
  useEffect(() => refresh.mount(), [refresh]);
  useEffect(() => {
    if (revision > 0) refresh.committed();
  }, [refresh, revision]);
  const [queryClient] = useState((): QueryClient => {
    const refreshAfterMutation = new MutationCache({
      onSuccess: async (_data, _variables, _context, mutation) => {
        await client.invalidateQueries();
        if (mutation.meta?.deferRouterRefresh !== true) refresh.request();
      },
    });
    const client = makeQueryClient(refreshAfterMutation);
    return client;
  });
  const [trpcClient] = useState(() =>
    createTRPCClient<AppRouter>({
      links: apiLinks({
        headers: sessionBearer,
        postQueries: new Set(props.postQueries),
      }),
    }),
  );
  return (
    <QueryClientProvider client={queryClient}>
      <TRPCProvider trpcClient={trpcClient} queryClient={queryClient}>
        <RouterRefresh value={refresh}>{props.children}</RouterRefresh>
      </TRPCProvider>
    </QueryClientProvider>
  );
}
