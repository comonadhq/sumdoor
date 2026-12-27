import type { Database } from "@sumdoor/db";
import { z } from "zod";

import { buildExport } from "../../services/ledger/export";
import { EXPORT_PROCEDURE, EXPORT_RESULT } from "../../services/ledger/export-contract";
import { internalProcedure, router } from "../init";

const BUILD = z.strictObject({ exportId: z.uuid() });

export const internalRouter = router({
  export: router({
    build: internalProcedure
      .input(BUILD)
      .output(EXPORT_RESULT)
      .mutation(({ ctx, input }) => buildExport(ctx.db, input.exportId)),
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
