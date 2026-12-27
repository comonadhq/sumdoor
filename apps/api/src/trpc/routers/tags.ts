import { doorError } from "../../api/errors";
import { readTags, TAGS_LIST_INPUT, TAGS_READ } from "../../services/ledger/tags";
import { router, spaceProcedure } from "../init";

export const tagsRouter = router({
  list: spaceProcedure
    .meta({
      rest: { method: "GET", path: "/tags", summary: "List the Tags" },
      mcp: {
        tool: "tags_list",
        title: "List the Tags",
        description:
          "Lists the Tags of the Space in case-insensitive name order, returning ready with each Tag's id and name, or empty when no Tag matches. Prefer it to look up tagId values before filtering transactions_list or transactions_search. Pass search to match a case-insensitive substring of the Tag name, limit (1 to 500) to cap the batch size, and afterId set to the last returned Tag id to resume after it when a large list truncates at the MCP response-size cap.",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
      },
      scope: "transactions.read",
    })
    .input(TAGS_LIST_INPUT.default({}))
    .output(TAGS_READ)
    .query(async ({ ctx, input }) => {
      const answered = await readTags(ctx.db, ctx.principal.spaceId, input);
      if (!answered.ok) throw doorError(answered.refusal);
      return answered.read;
    }),
});
