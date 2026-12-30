import { z } from "zod";

import { afterMutation } from "../../api/after-mutation";
import { requireScope } from "../../api/scope";
import {
  batchSpace,
  confirm,
  create,
  importSpace,
  listImports,
  preview,
  proposeMapping,
  undoImport,
} from "../../services/ledger/import";
import {
  BATCH,
  CREATE,
  CREATED,
  IMPORT_UNDONE,
  IMPORTS_READ,
  PREVIEW,
  PROPOSAL,
  PROPOSE,
  RANGE_INPUT,
  RANGE_OUTPUT,
  UNDO_IMPORT,
} from "../../services/ledger/import-contract";
import { readFile, removeImports } from "../../services/ledger/import-storage";
import { internalProcedure, publicProcedure, router, rowScoped, spaceProcedure } from "../init";

const uploading = publicProcedure
  .use(async ({ next }) => {
    const uploads: string[] = [];
    try {
      return await next({ ctx: { uploads } });
    } finally {
      try {
        await removeImports(uploads);
      } catch {
        console.error(
          JSON.stringify({
            level: "error",
            event: "import_upload_cleanup_failed",
            count: uploads.length,
          }),
        );
      }
    }
  })
  .concat(spaceProcedure);

export const importsRouter = router({
  list: spaceProcedure
    .meta({
      scope: "transactions.read",
      rest: { method: "GET", path: "/imports", summary: "List Import batches" },
      mcp: {
        tool: "imports_list",
        title: "List Import batches",
        description:
          "List all batches in the Space, newest first, with the Account, status, row counts and undo time.",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
      },
    })
    .input(z.strictObject({}))
    .output(IMPORTS_READ)
    .query(({ ctx }) => listImports(ctx.db, ctx.principal.spaceId)),
  undo: rowScoped(UNDO_IMPORT, importSpace)
    .meta({
      scope: "transactions.write",
      rest: { method: "POST", path: "/imports/{id}/undo", summary: "Undo an Import batch" },
      mcp: {
        tool: "imports_undo",
        title: "Undo an Import batch",
        description:
          "Undo a completed batch. Repeat with the confirmToken to remove untouched rows and list the rows kept for review with their reasons.",
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: false,
        confirm: true,
      },
    })
    .output(IMPORT_UNDONE)
    .mutation(async ({ ctx, input }) => {
      const { result, events } = await undoImport(
        ctx.db,
        ctx.principal.spaceId,
        input.id,
        ctx.confirmation.confirm,
        ctx,
      );
      afterMutation(ctx, events);
      return result;
    }),
  proposeMapping: spaceProcedure
    .meta({
      scope: "transactions.read",
      rest: { method: "POST", path: "/imports/mapping", summary: "Propose a CSV mapping" },
      mcp: {
        tool: "imports_propose_mapping",
        title: "Propose a CSV mapping",
        description:
          "Send a base64 CSV file up to 5 MiB to identify columns and currencies. Pass a mapping to check it without calling the model.",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
      },
    })
    .input(PROPOSE)
    .output(PROPOSAL)
    .query(({ ctx, input }) => proposeMapping(ctx.db, input)),
  create: uploading
    .meta({
      scope: "transactions.write",
      rest: { method: "POST", path: "/imports", summary: "Create pending CSV batches" },
      mcp: {
        tool: "imports_create",
        title: "Create CSV batches",
        description:
          "Upload the base64 CSV and mapping. Name one Account per currency or use a null accountId to skip that currency. Inspect each preview before confirming.",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
      },
    })
    .input(CREATE)
    .output(CREATED)
    .mutation(async ({ ctx, input }) => {
      const { batches, events } = await create(ctx.db, ctx.principal.spaceId, input, ctx.uploads);
      ctx.onAfterCommit(() => {
        ctx.uploads.length = 0;
      });
      afterMutation(ctx, events);
      return { batches };
    }),
  preview: rowScoped(BATCH, batchSpace)
    .meta({
      scope: "transactions.read",
      rest: { method: "GET", path: "/imports/{id}/preview", summary: "Preview a CSV batch" },
      mcp: {
        tool: "imports_preview",
        title: "Preview a CSV batch",
        description:
          "Check rows, invalid lines, repeats, statement overlaps by line and batch status. The preview saves no changes. A custom mapping also requires accounts.read.",
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
      },
    })
    .output(PREVIEW)
    .query(({ ctx, input }) => {
      if (input.mapping !== undefined) requireScope(ctx.principal, "accounts.read");
      return preview(ctx.db, ctx.principal.spaceId, input);
    }),
  confirm: rowScoped(BATCH, batchSpace)
    .meta({
      scope: "transactions.write",
      rest: { method: "POST", path: "/imports/{id}/confirm", summary: "Confirm a CSV batch" },
      mcp: {
        tool: "imports_confirm",
        title: "Confirm a CSV batch",
        description:
          "Accept the mapping and start the import. Supply signage and any date or decimal choices the preview needs. Check progress with imports_preview.",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
      },
    })
    .output(z.object({ id: z.guid() }))
    .mutation(async ({ ctx, input }) => {
      const { id, event, idempotencyKey } = await confirm(ctx.db, ctx.principal.spaceId, input);
      afterMutation(ctx, [], {
        event,
        trigger: (hooks) =>
          ctx.triggerAfterCommit(
            "ledger.import_csv",
            { importBatchId: id },
            { idempotencyKey },
            hooks,
          ),
      });
      return { id };
    }),
  readFile: internalProcedure
    .input(RANGE_INPUT)
    .output(RANGE_OUTPUT)
    .mutation(({ ctx, input }) => readFile(ctx.db, input)),
});
