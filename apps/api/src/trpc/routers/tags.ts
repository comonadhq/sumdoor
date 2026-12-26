import { readTags, TAGS_READ } from "../../services/ledger/tags";
import { router, spaceProcedure } from "../init";

export const tagsRouter = router({
  list: spaceProcedure
    .meta({
      rest: { method: "GET", path: "/tags", summary: "List the Tags" },
      mcp: {
        tool: "tags_list",
        title: "List the Tags",
        description:
          "Lists every Tag of the Space in case-insensitive name order, returning ready with each Tag's id and name, or empty when the Space has no Tags. Prefer it to look up tagId values before filtering transactions_list or transactions_search.",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
      },
      scope: "transactions.read",
    })
    .output(TAGS_READ)
    .query(async ({ ctx }) => readTags(ctx.db, ctx.principal.spaceId)),
});
