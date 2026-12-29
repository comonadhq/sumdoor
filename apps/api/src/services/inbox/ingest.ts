import { getInboxItem, inboxDelivery } from "@sumdoor/db/queries/inbox";
import type { TaskPayload } from "@sumdoor/jobs";
import type { ExtractionProvider } from "@sumdoor/llm";

import type { Transaction } from "../../trpc/context";
import type { WithServiceTransaction } from "../../trpc/init";
import { spaceForInboxSlug } from "../access/read-contracts";
import { resendCallbackByEmailId } from "../connections/read-contracts";
import { emit } from "../emission";
import { inboxProvider } from "./env";
import { extractInboxDocument } from "./extraction";
import { parseStoredDelivery, senderBlocked } from "./inbound";
import { canDeliver } from "./jobs/ingest";
import { receiveEmail, type RequestFile } from "./receive";
import { type Files, saveOriginal } from "./upload";

export type Receiving = { key: string; request?: RequestFile };

async function delivery(db: Transaction, emailId: string) {
  const callback = await resendCallbackByEmailId(db, emailId);
  if (!callback || callback.eventType !== "email.received") return null;
  const event = parseStoredDelivery(callback.payload);
  if (
    event.kind !== "received" ||
    event.slug !== callback.subjectRef ||
    event.payload.data.email_id !== emailId
  )
    return null;
  const space = await spaceForInboxSlug(db, event.slug);
  if (!space || (await senderBlocked(db, space.spaceId, event.sender))) return null;
  return { spaceId: space.spaceId, sender: event.sender, data: event.payload.data };
}

export async function ingest(
  transact: WithServiceTransaction,
  input: TaskPayload<"inbox.ingest">,
  receiving: Receiving | undefined,
  files: Files,
  provider: ExtractionProvider | null = inboxProvider(),
) {
  async function extract(spaceId: string, inboxItemId: string) {
    const result = await extractInboxDocument(
      transact,
      { spaceId, inboxItemId },
      files.vault,
      provider,
      "worker",
    );
    if (result.kind !== "processing") return;
    if (
      !provider &&
      !process.env.AI_GATEWAY_API_KEY?.trim() &&
      process.env.NODE_ENV !== "production"
    )
      return;
    throw new Error(result.reason);
  }

  if (!input.emailId) {
    const { spaceId, inboxItemId } = input;
    if (
      !spaceId ||
      !inboxItemId ||
      !(await transact((db) => getInboxItem(db, spaceId, inboxItemId)))
    )
      throw new Error("Missing Inbox item");
    await extract(spaceId, inboxItemId);
    return { spaceId, itemIds: [inboxItemId] };
  }
  const emailId = input.emailId;
  const accepted = await transact((db) => delivery(db, emailId));
  if (!accepted) return null;
  if (!receiving) throw new Error("Receiving unavailable");
  const { spaceId, sender, data } = accepted;
  let failedCount = 0;
  let firstFailure: unknown;
  function failed(error: unknown) {
    if (!failedCount) firstFailure = error;
    failedCount++;
  }
  const mail = await receiveEmail(emailId, {
    ...receiving,
    maxBytes: files.maxBytes,
    onAttachmentFailure: failed,
  });
  const ids = new Set<string>();
  for await (const part of mail.files) {
    let rollback: ((db: Transaction) => Promise<void>) | undefined;
    try {
      if (part.mediaType === "text/plain" && part.bytes.length > files.maxBytes)
        throw new Error("Invalid document");
      const file =
        part.mediaType === "text/plain" ? { ...part, ext: "txt" } : await files.check(part.bytes);
      if (!file || file.mediaType !== part.mediaType) throw new Error("Invalid document");
      const current = await transact(async (db) => {
        if ((await delivery(db, emailId))?.spaceId !== spaceId) return false;
        const saved = await saveOriginal(
          db,
          spaceId,
          files.vault,
          file,
          {
            source: "email",
            sender,
            messageId: data.message_id,
            subject: data.subject ?? null,
            authVerdict: mail.verdict,
          },
          (work) => {
            rollback = work;
          },
        );
        if (saved.event)
          await emit(db, { actorKind: "system", door: "email", spaceId, correlationId: emailId }, [
            saved.event,
          ]);
        return saved.id;
      });
      if (!current) return null;
      ids.add(current);
    } catch (error) {
      if (rollback) {
        try {
          await transact(rollback);
        } catch {
          console.error(
            JSON.stringify({ level: "error", event: "inbox_ingest_rollback_failed", emailId }),
          );
        }
      }
      failed(error);
    }
  }
  const itemIds: string[] = [];
  for (const id of ids) {
    try {
      await extract(spaceId, id);
      itemIds.push(id);
    } catch (error) {
      failed(error);
    }
  }
  if (!failedCount) return { spaceId, itemIds };
  // Preserve the original failure when there is nothing for the worker to deliver.
  for (const id of itemIds) {
    if (canDeliver(await transact((db) => inboxDelivery(db, spaceId, id))))
      return { spaceId, itemIds, failedCount };
  }
  throw firstFailure;
}
