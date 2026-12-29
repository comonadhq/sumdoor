import type { AppRouter } from "@sumdoor/api/trpc";
import type { inferRouterOutputs } from "@trpc/server";
import { createParser, type inferParserType, parseAsStringLiteral } from "nuqs/server";
import { z } from "zod";

export const INBOX_PREVIEW = "inbox-preview";
export const INBOX_CREATE = "inbox-create";
export type InboxDocument = inferRouterOutputs<AppRouter>["inbox"]["get"];
export const STATUSES = [
  "processing",
  "pending",
  "suggested",
  "matched",
  "no_match",
  "archived",
] as const satisfies readonly InboxDocument["status"][];
export const INBOX_PARAMS = {
  status: parseAsStringLiteral(STATUSES),
  after: createParser({
    parse: (value) => z.guid().safeParse(value).data ?? null,
    serialize: (value: string) => value,
  }),
};
export function inboxQuery({ status, after }: inferParserType<typeof INBOX_PARAMS>) {
  return { ...(status && { status: [status] }), ...(after && { after }) };
}
