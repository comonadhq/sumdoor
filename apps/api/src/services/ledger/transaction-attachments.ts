import {
  createAttachment,
  deleteAttachment,
  getAttachmentById,
} from "@sumdoor/db/queries/attachments";
import type { Db } from "@sumdoor/db/queries/db";
import { lockVisibleTransactionsByIds } from "@sumdoor/db/queries/transactions";
import { ATTACHMENT_KINDS } from "@sumdoor/db/vocabularies";
import { createServerTranslator, SOURCE_LOCALE } from "@sumdoor/i18n";
import { z } from "zod";

import type { OnAfterCommit } from "../../trpc/init";
import { refused } from "./accounts";
import {
  checkAttachment,
  decodeAttachmentBase64,
  MAX_ATTACHMENT_BASE64_LENGTH,
  MAX_ATTACHMENT_BYTES,
} from "./attachment-file";

export const attachmentFields = {
  uploadPath: z.string().min(1).regex(/\S/).optional(),
  file: z
    .string()
    .min(1)
    .max(MAX_ATTACHMENT_BASE64_LENGTH)
    .meta({ contentEncoding: "base64" })
    .optional(),
};
export const oneAttachment = { oneOf: [{ required: ["file"] }, { required: ["uploadPath"] }] };

export const TRANSACTIONS_ATTACH = z
  .strictObject({
    id: z.guid(),
    ...attachmentFields,
    kind: z.enum(ATTACHMENT_KINDS).default("receipt"),
  })
  .meta(oneAttachment)
  .transform(({ id, kind, uploadPath, file }, ctx) => {
    if (uploadPath !== undefined && file === undefined) return { id, kind, uploadPath };
    if (uploadPath !== undefined || file === undefined) {
      ctx.issues.push({
        code: "custom",
        message: "provide exactly one of file and uploadPath",
        input: undefined,
      });
      return z.NEVER;
    }
    const bytes = decodeAttachmentBase64(file);
    if (bytes) return { id, kind, bytes };
    ctx.issues.push({
      code: "custom",
      path: ["file"],
      message: "invalid or oversized base64 attachment",
      input: undefined,
    });
    return z.NEVER;
  });
export const TRANSACTIONS_DETACH = z.strictObject({ id: z.guid(), attachmentId: z.guid() });
export const ATTACHMENT_RESULT = z.object({ transactionId: z.guid(), attachmentId: z.guid() });

const config = z.object({ SUPABASE_URL: z.url(), SUPABASE_SECRET_KEY: z.string().trim().min(1) });
const t = createServerTranslator({ locale: SOURCE_LOCALE, namespace: "ledger" });

function childOf(path: string, prefix: string) {
  return (
    path.startsWith(prefix) &&
    !path.includes("..") &&
    /^[a-zA-Z0-9_-][a-zA-Z0-9._-]*$/.test(path.slice(prefix.length))
  );
}

export function attachmentStorage() {
  const env = config.safeParse(process.env);
  if (!env.success) return null;
  const request = (path: string, init?: RequestInit) =>
    fetch(new URL(`/storage/v1/object/vault/${path}`, env.data.SUPABASE_URL), {
      ...init,
      headers: { apikey: env.data.SUPABASE_SECRET_KEY, ...init?.headers },
      redirect: "error",
      signal: AbortSignal.timeout(60000),
    });
  return {
    async read(path: string) {
      const response = await request(path);
      if (!response.ok || !response.body) {
        await response.body?.cancel();
        if (response.status === 400 || response.status === 404) return null;
        throw new Error("Vault read failed");
      }
      const reader = response.body.getReader();
      const chunks: Uint8Array[] = [];
      let size = 0;
      for (;;) {
        const part = await reader.read();
        if (part.done) return Buffer.concat(chunks, size);
        size += part.value.byteLength;
        if (size > MAX_ATTACHMENT_BYTES) {
          await reader.cancel();
          return Buffer.alloc(0);
        }
        chunks.push(part.value);
      }
    },
    async store(path: string, file: NonNullable<Awaited<ReturnType<typeof checkAttachment>>>) {
      const response = await request(path, {
        method: "POST",
        headers: { "content-type": file.mediaType },
        body: new Uint8Array(file.bytes),
      });
      await response.body?.cancel();
      if (!response.ok) throw new Error("Vault write failed");
    },
    async remove(path: string) {
      const response = await request(path, { method: "DELETE" });
      await response.body?.cancel();
      if (!response.ok) throw new Error("Vault removal failed");
    },
  };
}

export async function attachTransaction(
  db: Db,
  spaceId: string,
  { id: transactionId, uploadPath, bytes: inline, kind }: z.output<typeof TRANSACTIONS_ATTACH>,
  onAfterCommit: OnAfterCommit,
) {
  const invalidPath = refused({
    code: "BAD_REQUEST",
    reason: "uploadPath: expected an upload of this Space",
  });
  const prefix = `${spaceId}/uploads/`;
  if (
    uploadPath !== undefined &&
    (!uploadPath.startsWith(prefix) || !z.uuid().safeParse(uploadPath.slice(prefix.length)).success)
  )
    return invalidPath;
  const parent = await lockVisibleTransactionsByIds(db, spaceId, [transactionId]);
  if (!parent.ok) return refused({ code: "FORBIDDEN" });
  const storage = attachmentStorage();
  if (!storage) return refused({ code: "SERVICE_UNAVAILABLE" });
  const bytes = uploadPath === undefined ? inline : await storage.read(uploadPath);
  if (!bytes) return invalidPath;
  const file = await checkAttachment(bytes);
  if (!file) {
    if (uploadPath !== undefined) await storage.remove(uploadPath);
    const source = uploadPath === undefined ? "file" : "uploadPath";
    return refused({ code: "BAD_REQUEST", reason: `${source}: invalid or oversized attachment` });
  }
  const attachmentId = crypto.randomUUID();
  const path = `${spaceId}/attachments/${attachmentId}.${file.ext}`;
  await storage.store(path, file);
  try {
    const created = await createAttachment(db, spaceId, {
      id: attachmentId,
      transactionId,
      path,
      kind,
    });
    if (!created) throw new Error("missing locked Transaction");
    if (uploadPath !== undefined) {
      onAfterCommit(async () => {
        try {
          await storage.remove(uploadPath);
        } catch {
          console.error(
            JSON.stringify({
              level: "error",
              event: "attachment_upload_cleanup_failed",
              spaceId,
              transactionId,
              attachmentId,
            }),
          );
        }
      });
    }
    return { ok: true as const, events: created.events, result: { transactionId, attachmentId } };
  } catch (error) {
    await storage.remove(path);
    throw error;
  }
}

export async function detachTransaction(
  db: Db,
  spaceId: string,
  { id, attachmentId }: z.output<typeof TRANSACTIONS_DETACH>,
  confirm: (effect: string) => void,
) {
  const parent = await lockVisibleTransactionsByIds(db, spaceId, [id]);
  if (!parent.ok) return refused({ code: "FORBIDDEN" });
  const [row] = parent.rows;
  const removal = await prepareAttachmentRemoval(db, spaceId, row.id, attachmentId);
  if (!removal.ok) return removal;
  confirm(
    t("transactions.files.effect", {
      kind: removal.file.kind,
      transaction: row.displayName ?? row.rawDescription ?? row.id,
    }),
  );
  return removal.remove();
}

export async function prepareAttachmentRemoval(
  db: Db,
  spaceId: string,
  transactionId: string,
  attachmentId: string,
) {
  const file = await getAttachmentById(db, spaceId, attachmentId, { lock: true });
  if (
    !file ||
    file.inboxItemId !== null ||
    file.transactionId !== transactionId ||
    !childOf(file.path, `${spaceId}/attachments/`)
  )
    return refused({ code: "FORBIDDEN" });
  const storage = attachmentStorage();
  if (!storage) return refused({ code: "SERVICE_UNAVAILABLE" });
  return {
    ok: true as const,
    file,
    async remove() {
      await storage.remove(file.path);
      const removed = await deleteAttachment(db, spaceId, file.id, { transactionId });
      if (!removed) throw new Error("missing locked Attachment");
      return {
        ok: true as const,
        events: removed.events,
        result: { transactionId, attachmentId: file.id },
      };
    },
  };
}
