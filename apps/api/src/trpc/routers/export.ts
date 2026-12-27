import type { Database } from "@sumdoor/db";
import { z } from "zod";

import { afterMutation } from "../../api/after-mutation";
import { doorError } from "../../api/errors";
import { buildExport, EXPORT_INPUT, selectExport } from "../../services/ledger/export";
import { EXPORT_PROCEDURE, EXPORT_RESULT } from "../../services/ledger/export-contract";
import { internalProcedure, router, spaceProcedure } from "../init";

export const exportRouter = router({
  transactions: spaceProcedure
    .meta({
      scope: "transactions.write",
      plan: "none",
      rest: {
        method: "POST",
        path: "/transactions/export",
        summary: "Export Transactions to a zip",
      },
      mcp: {
        tool: "export_transactions",
        title: "Export Transactions",
        description:
          "Start a CSV and JSON export with Attachments. Pass either 1 to 200 Transaction ids or a filter for up to 50,000 rows. Use filter.query to search or an empty filter for all rows. Amounts include integer minor units, decimal strings and currency. Read job_status with kind export and the returned jobId to download the zip.",
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
      },
    })
    .input(EXPORT_INPUT)
    .output(z.object({ jobId: z.uuid() }))
    .mutation(async ({ ctx, input }) => {
      const selected = await selectExport(ctx.db, ctx.principal.spaceId, input);
      if (!selected.ok) throw doorError(selected.refusal);
      const { id: jobId, kind } = selected;
      afterMutation(ctx, [
        { event: "export.requested", keyParts: [jobId], payload: { jobId, kind }, undo: null },
      ]);
      ctx.triggerAfterCommit(
        "ledger.export",
        { exportId: jobId },
        { idempotencyKey: `ledger.export:${jobId}:${kind}` },
      );
      return { jobId };
    }),
});

const BUILD = z.strictObject({ exportId: z.uuid() });

export const internalRouter = router({
  export: router({
    build: internalProcedure
      .input(BUILD)
      .output(EXPORT_RESULT)
      .mutation(({ ctx, input, signal }) => buildExport(ctx.db, input.exportId, signal)),
  }),
});

export async function callInline(database: Database, procedure: string, input: unknown) {
  if (procedure !== EXPORT_PROCEDURE) throw new Error("Unknown job procedure");
  const key = crypto.randomUUID();
  const caller = internalRouter.createCaller({
    database,
    requestId: crypto.randomUUID(),
    entryDoor: "trpc",
    principal: null,
    internalKeyPresented: key,
    internalApiKey: key,
    encryptionKey: undefined,
    evictCredential: () => {},
  });
  return caller.export.build(BUILD.parse(input));
}
