import {
  defaultShouldDehydrateQuery,
  type MutationCache,
  QueryClient,
} from "@tanstack/react-query";
import superjson from "superjson";

// Source: the B05/S2b Gate: the browser makes no profile.get request after hydration.
const FRESH_FOR_MS = 30_000;

export function makeQueryClient(mutationCache?: MutationCache): QueryClient {
  return new QueryClient({
    ...(mutationCache === undefined ? {} : { mutationCache }),
    defaultOptions: {
      queries: { staleTime: FRESH_FOR_MS },
      dehydrate: {
        serializeData: superjson.serialize,
        shouldDehydrateQuery: (query) =>
          defaultShouldDehydrateQuery(query) || query.state.status === "pending",
      },
      hydrate: { deserializeData: superjson.deserialize },
    },
  });
}
