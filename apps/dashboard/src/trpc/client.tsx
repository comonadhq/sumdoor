"use client";

import type { AppRouter } from "@sumdoor/api/trpc";
import { createBrowserSupabase } from "@sumdoor/supabase/clients/browser";
import { MutationCache, type QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createTRPCClient, type HTTPHeaders } from "@trpc/client";
import { createTRPCContext } from "@trpc/tanstack-react-query";
import { useRouter } from "next/navigation";
import { type ReactNode, useState } from "react";

import { apiLinks } from "./links";
import { makeQueryClient } from "./query-client";

export const { TRPCProvider, useTRPC } = createTRPCContext<AppRouter>();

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
  const [queryClient] = useState((): QueryClient => {
    const refreshAfterMutation = new MutationCache({
      onSuccess: async () => {
        await client.invalidateQueries();
        router.refresh();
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
        {props.children}
      </TRPCProvider>
    </QueryClientProvider>
  );
}
