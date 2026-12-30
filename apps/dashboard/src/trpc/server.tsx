import openapi from "@sumdoor/api/openapi.json";
import type { AppRouter } from "@sumdoor/api/trpc";
import { createServerSupabase } from "@sumdoor/supabase/clients/server";
import {
  dehydrate,
  type FetchQueryOptions,
  HydrationBoundary,
  type QueryKey,
} from "@tanstack/react-query";
import type { HTTPHeaders } from "@trpc/client";
import { createTRPCClient } from "@trpc/client";
import { createTRPCOptionsProxy } from "@trpc/tanstack-react-query";
import { cache, type ReactNode } from "react";

import { apiLinks, postQueryPaths } from "./links";
import { makeQueryClient } from "./query-client";

export const POST_QUERIES = postQueryPaths(openapi);

const getQueryClient = cache(() => makeQueryClient());

async function sessionBearer(): Promise<HTTPHeaders> {
  const supabase = await createServerSupabase("read-only");
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  return token === undefined ? {} : { authorization: `Bearer ${token}` };
}

export const serverClient = createTRPCClient<AppRouter>({
  links: apiLinks({ headers: sessionBearer, postQueries: new Set(POST_QUERIES) }),
});
export const trpc = createTRPCOptionsProxy<AppRouter>({
  client: serverClient,
  queryClient: getQueryClient,
});

export function prefetch<TQueryFnData, TError, TData, TQueryKey extends QueryKey>(
  options: FetchQueryOptions<TQueryFnData, TError, TData, TQueryKey>,
): Promise<void> {
  return getQueryClient().prefetchQuery(options);
}

export function fetchProfile() {
  return getQueryClient().fetchQuery(trpc.profile.get.queryOptions());
}

export function fetchProfileOptions() {
  return getQueryClient().fetchQuery(trpc.profile.options.queryOptions());
}

export function HydrateClient({ children }: { readonly children: ReactNode }) {
  return <HydrationBoundary state={dehydrate(getQueryClient())}>{children}</HydrationBoundary>;
}

export const checkMerchantGovernance = cache(async () => {
  await getQueryClient().fetchQuery(trpc.merchants.reviewQueue.queryOptions({ view: "access" }));
});
