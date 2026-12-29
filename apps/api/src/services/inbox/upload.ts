import { createHash } from "node:crypto";

import {
  type Arrival,
  createOrReuseInboxItem,
  inboxItemByPath,
  lockOriginal,
} from "@sumdoor/db/queries/inbox";
import { z } from "zod";

import type { SpacePrincipal } from "../../api/resolve-principal";
import { rlsContextStatement, serviceContextStatement } from "../../api/roles";
import type { Transaction } from "../../trpc/context";
import type { OnAfterCommit } from "../../trpc/init";
import type { DomainEvent } from "../emission";

type File = { bytes: Buffer; mediaType: string; ext: string };
export type Vault = {
  read(path: string): Promise<Buffer | null>;
  store(path: string, file: File): Promise<void>;
  remove(path: string): Promise<void>;
};
export type Files = {
  vault: Vault;
  check(bytes: Buffer): Promise<File | null>;
  maxBytes: number;
};
type Origin =
  | Omit<Extract<Arrival, { source: "email" }>, "original">
  | { source: "upload" | "mcp"; principal: SpacePrincipal };
type Compensation = (work: (db: Transaction) => Promise<void>) => void;

export function originalPath(spaceId: string, file: File) {
  const digest = createHash("sha256").update(file.bytes).digest("hex");
  return spaceId.toLowerCase() + "/inbox/" + digest + "." + file.ext;
}

async function recordArrival(db: Transaction, spaceId: string, original: string, origin: Origin) {
  if (origin.source === "email")
    return createOrReuseInboxItem(db, spaceId, { original, ...origin });
  // S1 grants authenticated only SELECT. Keep the lock and reads under RLS and bind the actor for the insert.
  await db.execute(serviceContextStatement(origin.principal));
  const saved = await createOrReuseInboxItem(db, spaceId, { original, source: origin.source });
  await db.execute(rlsContextStatement(origin.principal));
  return saved;
}

export async function saveOriginal(
  db: Transaction,
  spaceId: string,
  vault: Vault,
  file: File,
  origin: Origin,
  compensate: Compensation,
) {
  if (origin.source !== "email" && origin.principal.spaceId !== spaceId)
    throw new Error("Invalid upload Space");
  const original = originalPath(spaceId, file);
  await lockOriginal(db, original);
  const prior = await inboxItemByPath(db, spaceId, original);
  if (prior && (origin.source !== "email" || prior.source === "email"))
    return { id: prior.id, event: null };
  if (!prior) {
    // Recover an object left between Storage and commit without ever overwriting a winner.
    const orphan = await vault.read(original);
    if (orphan && !orphan.equals(file.bytes)) throw new Error("Inbox object mismatch");
    if (!orphan) {
      await vault.store(original, file);
      compensate(async (fresh) => {
        await lockOriginal(fresh, original);
        if (!(await inboxItemByPath(fresh, spaceId, original))) await vault.remove(original);
      });
    }
  }
  const { item, outcome } = await recordArrival(db, spaceId, original, origin);
  const event: DomainEvent | null =
    outcome === "reused"
      ? null
      : {
          event: "inbox.received",
          keyParts: [item.id],
          undo: null,
          payload: {
            inboxItemId: item.id,
            source: origin.source,
            ...(origin.source === "email"
              ? { messageId: origin.messageId, authVerdict: origin.authVerdict }
              : {}),
          },
        };
  return { id: item.id, event };
}

export async function prepareUpload(
  spaceId: string,
  input: { file?: string | undefined; uploadPath?: string | undefined },
  files: Files,
  decode: (file: string) => Buffer | null,
  onAfterCommit: OnAfterCommit,
) {
  const path = input.uploadPath;
  const prefix = spaceId.toLowerCase() + "/uploads/";
  if (
    path !== undefined &&
    (!path.startsWith(prefix) || !z.uuid().safeParse(path.slice(prefix.length)).success)
  )
    return null;
  const bytes =
    path === undefined ? input.file && decode(input.file) : await files.vault.read(path);
  if (!bytes) return null;
  const file = await files.check(bytes);
  if (!file) {
    if (path) await files.vault.remove(path);
    return null;
  }
  if (path)
    onAfterCommit(async () => {
      try {
        await files.vault.remove(path);
      } catch {
        console.error(JSON.stringify({ event: "inbox_upload_cleanup_failed", spaceId }));
      }
    });
  return file;
}
