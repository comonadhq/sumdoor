import { z } from "zod";

import { asService } from "../api/roles";
import { currentInboxAddress } from "../services/access/read-contracts";
import { storeProviderCallback } from "../services/connections/write-contracts";
import { callInline } from "../services/jobs/dispatcher-of";
import { receiptPdf } from "../services/ledger/__tests__/pdf-fixture";
import { DATABASE_URL, loginAs, openDatabase, spaceIdOf } from "./harness";

export async function deliverInboxEmail(userId: string, bytes: Buffer) {
  if (!["localhost", "127.0.0.1"].includes(new URL(DATABASE_URL).hostname))
    throw new Error("Expected local database");
  const db = openDatabase(loginAs("sumdoor_api", "sumdoor_api"));
  try {
    const spaceId = await spaceIdOf(db, userId);
    const emailId = crypto.randomUUID();
    const messageId = "synthetic-" + emailId;
    await asService(db, "read write", async (tx) => {
      const address = await currentInboxAddress(tx, spaceId);
      if (!address) throw new Error("Missing address");
      await storeProviderCallback(tx, {
        provider: "resend",
        subjectRef: address.inboxSlug,
        eventType: "email.received",
        senderKey: messageId,
        payload: {
          type: "email.received",
          data: {
            email_id: emailId,
            message_id: messageId,
            from: "receipt@example.test",
            to: [address.inboxSlug + "@inbox.sumdoor.com"],
          },
        },
      });
    });
    const file = {
      id: crypto.randomUUID(),
      content_type: "application/pdf",
      size: bytes.length,
      download_url: "https://cdn.resend.app/synthetic",
    };
    for (let i = 0; i < 2; i++)
      await callInline(
        db,
        "inbox.ingestEmail",
        { emailId },
        {
          key: "synthetic",
          request: async (url) => {
            if (url.endsWith(emailId)) return Response.json({ id: emailId });
            if (url.endsWith("/attachments")) return Response.json({ data: [file] });
            if (url === file.download_url)
              return new Response(new Uint8Array(bytes), {
                headers: { "content-type": file.content_type },
              });
            throw new Error("Unexpected request");
          },
        },
      );
  } finally {
    await db.$client.end();
  }
}

if (import.meta.main) {
  const bytes = await receiptPdf("Paper receipt");
  const id = process.argv[2];
  if (id) await deliverInboxEmail(z.uuid().parse(id), bytes);
  else process.stdout.write(bytes);
}
