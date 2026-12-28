import { afterMutation } from "../../api/after-mutation";
import { doorError } from "../../api/errors";
import {
  CATEGORIES_READ,
  CATEGORY,
  CATEGORY_CREATE,
  CATEGORY_LIST,
  CATEGORY_ROW,
  CATEGORY_UPDATE,
  createCategory,
  deleteCategory,
  readCategories,
  spaceOfCategory,
  updateCategory,
} from "../../services/enrichment/categories";
import { router, rowScoped, spaceProcedure } from "../init";

export const categoriesRouter = router({
  list: spaceProcedure
    .meta({
      rest: { method: "GET", path: "/categories", summary: "List the Categories" },
      mcp: {
        tool: "categories_list",
        title: "List the Categories",
        description:
          "Lists the Category tree of the Space, each Category after its parent: the seeded Categories of the home country and the Space's own. A seeded Category cannot be changed. When the answer is truncated, call twice, with seeded true and with seeded false. Each part holds about 100 Categories, and a truncated part has no next page, whatever its meta says.",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
      },
      scope: "categories.read",
    })
    .input(CATEGORY_LIST)
    .output(CATEGORIES_READ)
    .query(({ ctx, input }) => readCategories(ctx.db, ctx.principal.spaceId, input)),
  create: spaceProcedure
    .meta({
      rest: { method: "POST", path: "/categories", summary: "Create a Category" },
      mcp: {
        tool: "categories_create",
        title: "Create a Category",
        description:
          "Creates a Category of the Space. parentId puts it under a seeded Category or one of the Space's own. A name is used once under one parent. flowTypeDefault applies to outflows only.",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
      },
      scope: "categories.write",
    })
    .input(CATEGORY_CREATE)
    .output(CATEGORY)
    .mutation(async ({ ctx, input }) => {
      const created = await createCategory(ctx.db, ctx.principal.spaceId, input);
      if (!created.ok) throw doorError(created.refusal);
      afterMutation(ctx, created.events);
      return created.category;
    }),
  update: rowScoped(CATEGORY_ROW, spaceOfCategory)
    .meta({
      rest: { method: "PATCH", path: "/categories/{id}", summary: "Update a Category" },
      mcp: {
        tool: "categories_update",
        title: "Update a Category",
        description:
          "Changes the name, parent, icon, colour or Flow type default of one of the Space's own Categories. Only the fields given change, and null clears parentId, icon, colour or flowTypeDefault. Changing flowTypeDefault recomputes the Flow type for this Category's unlocked outflows without an override in this Space.",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
      },
      scope: "categories.write",
    })
    .input(CATEGORY_UPDATE)
    .output(CATEGORY)
    .mutation(async ({ ctx, input: { id, ...changes } }) => {
      const updated = await updateCategory(ctx.db, ctx.principal.spaceId, id, changes);
      if (!updated.ok) throw doorError(updated.refusal);
      afterMutation(ctx, updated.events);
      return updated.category;
    }),
  delete: rowScoped(CATEGORY_ROW, spaceOfCategory)
    .meta({
      rest: { method: "DELETE", path: "/categories/{id}", summary: "Delete a Category" },
      mcp: {
        tool: "categories_delete",
        title: "Delete a Category",
        description:
          "Deletes one of the Space's own Categories. The first call deletes nothing and answers the effect with a confirmToken. Call again with the token to delete. A Category that another Category, a Transaction or a Split uses is refused with category_in_use.",
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        confirm: true,
      },
      scope: "categories.write",
    })
    .output(CATEGORY_ROW)
    .mutation(async ({ ctx, input }) => {
      const deleted = await deleteCategory(ctx.db, ctx.principal.spaceId, input.id);
      if (!deleted.ok) throw doorError(deleted.refusal);
      ctx.confirmation.confirm(deleted.effect);
      afterMutation(ctx, deleted.events);
      return { id: input.id };
    }),
});
