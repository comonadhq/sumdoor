import type { AppRouter } from "@sumdoor/api/trpc";
import { type HTTPHeaders, httpLink, splitLink, type TRPCLink } from "@trpc/client";
import superjson from "superjson";
import { z } from "zod";

// Source: docs/DEPLOYMENT.md §5.5, the NEXT_PUBLIC_API_URL row.
const LOCAL_API_URL = "http://localhost:3502";

const configuredApiUrl = process.env.NEXT_PUBLIC_API_URL?.trim();
export const API_URL =
  configuredApiUrl === undefined || configuredApiUrl === "" ? LOCAL_API_URL : configuredApiUrl;

const OPERATIONS = z.object({
  paths: z.record(z.string(), z.record(z.string(), z.object({ operationId: z.string() }))),
});

// Source: B05 Contracts › Dashboard tRPC client; DS-99. ADR 0006 D2: operationId is the tRPC path.
export function postQueryPaths(document: unknown): string[] {
  return Object.values(OPERATIONS.parse(document).paths).flatMap((methods) =>
    methods.post === undefined ? [] : [methods.post.operationId],
  );
}

export function apiLinks(input: {
  readonly headers: () => Promise<HTTPHeaders>;
  readonly postQueries: ReadonlySet<string>;
}): TRPCLink<AppRouter>[] {
  const url = `${API_URL}/trpc`;
  return [
    () =>
      ({ op, next }) => {
        const { confirmToken } = op.context;
        if (
          op.type !== "mutation" ||
          typeof confirmToken !== "string" ||
          !op.input ||
          typeof op.input !== "object"
        )
          return next(op);
        return next({ ...op, input: { ...op.input, confirmToken } });
      },
    splitLink({
      condition: (op) => op.type === "query" && input.postQueries.has(op.path),
      true: httpLink({
        url,
        transformer: superjson,
        headers: input.headers,
        methodOverride: "POST",
      }),
      false: httpLink({ url, transformer: superjson, headers: input.headers }),
    }),
  ];
}
