import { TRPCError } from "@trpc/server";
import { z } from "zod";

import { contextFor, openDatabase, userPrincipal } from "../../../__tests__/harness";
import { mintConfirmToken } from "../../../api/confirm";
import { errorBody } from "../../../api/errors";
import { createCallerFactory } from "../../../trpc/init";
import { appRouter } from "../../../trpc/routers/_app";

const args = z.tuple([z.guid(), z.guid(), z.guid(), z.enum(["commit", "retry"])]);

export function runUndoProcess(...input: z.output<typeof args>) {
  return Bun.spawn([process.execPath, import.meta.path, ...input], {
    stdout: "ignore",
    stderr: "inherit",
    stdin: "ignore",
  });
}

if (import.meta.main) {
  const [userId, spaceId, id, mode] = args.parse(process.argv.slice(2));
  const database = openDatabase();
  const principal = userPrincipal(userId, spaceId);
  const encryptionKey = crypto.randomUUID();
  const caller = createCallerFactory(appRouter)({
    ...contextFor(database, principal),
    encryptionKey,
  });
  const { confirmToken } = mintConfirmToken({
    encryptionKey,
    principal,
    input: { id },
    procedure: "activities.undo",
  });
  const confirmed = { id, confirmToken };
  try {
    if (mode === "commit") await caller.activities.undo(confirmed);
    else
      for (const input of [{ id }, confirmed]) {
        try {
          await caller.activities.undo(input);
          throw new Error("duplicate inverse committed");
        } catch (error) {
          if (
            !(error instanceof TRPCError) ||
            errorBody(error, "retry").reason !== "already_undone"
          )
            throw error;
        }
      }
  } finally {
    await database.$client.end();
  }
}
