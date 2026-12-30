import { afterAll, expect, test } from "bun:test";
import { createHmac } from "node:crypto";

import { createAccount } from "@sumdoor/db/queries/accounts";
import {
  activities,
  attachments,
  inboxItems,
  providerWebhooksInPrivate,
  transactions,
} from "@sumdoor/db/schema";
import { classifyRequest, extractRequest } from "@sumdoor/documents";
import { smartRequest } from "@sumdoor/documents/merge";
import { TASK_PAYLOADS, triggerChildrenAndWaitOnTrigger } from "@sumdoor/jobs";
import { fakeProvider, goldenSchema } from "@sumdoor/llm";
import { and, eq } from "drizzle-orm";
import { z } from "zod";

import {
  dataOf,
  DOORS,
  type FourDoors,
  openFourDoors,
  type Person,
} from "../../../__tests__/four-doors";
import { openDatabase } from "../../../__tests__/harness";
import { asService } from "../../../api/roles";
import { createApp } from "../../../app";
import { createApiLogger } from "../../../logger";
import { appRouter } from "../../../trpc/routers/_app";
import { currentInboxAddress } from "../../access/read-contracts";
import { mergeReceipt } from "../../ledger/__tests__/confirmed-merge";
import { receiptPdf } from "../../ledger/__tests__/pdf-fixture";
import { openRecomputeStores } from "../../ledger/__tests__/recompute-commits";
import { insertInBase } from "../../ledger/__tests__/recompute-fixture";
import { checkAttachment, MAX_ATTACHMENT_BYTES } from "../../ledger/attachment-file";
import { attachmentStorage } from "../../ledger/transaction-attachments";
import { registerActivityConsumer } from "../../notifications/events";
import { eraseSpaceDocuments } from "../documents";
import { ingest, type Receiving } from "../ingest";
import { run as runIngest } from "../jobs/ingest";
import { run as runMatch } from "../jobs/match";
import { invoicesForBackfill, MATCH_READ } from "../read-contracts";

const api = openDatabase();
const stores = openRecomputeStores(2);
const db = stores.owner;
const storage = attachmentStorage();
if (!storage) throw new Error("Local storage required");
const vault = storage;
afterAll(async () => {
  await stores.close();
  await api.$client.end();
});

async function pdf(text: string) {
  const bytes = await receiptPdf(text);
  const file = await checkAttachment(bytes);
  if (!file) throw new Error("Invalid synthetic PDF");
  const id = crypto.randomUUID();
  const mediaType = "application/pdf";
  return {
    bytes,
    part: { type: "document", mediaType, data: file.bytes.toString("base64") } as const,
    metadata: {
      id,
      content_type: mediaType,
      size: bytes.length,
      download_url: "https://cdn.resend.app/" + id,
    },
  };
}

async function recordedPair(emailId: string) {
  const receipt = await pdf(
    "Amazon 2026-10-01 Paper GBP 10.00 VAT 20% GBP 2.00 Paid GBP 12.00 Page ",
  );
  const invoice = await pdf(
    "Synthetic Plumbing INV-8 2026-10-02 Due 2026-10-20 Repair GBP 80.00 VAT 20% GBP 16.00 Total GBP 96.00 Page ",
  );
  const files = [receipt, invoice];
  const receiving: Receiving = {
    key: "synthetic",
    request: async (url) => {
      if (url.endsWith(emailId)) return Response.json({ id: emailId });
      if (url.endsWith("/attachments"))
        return Response.json({ data: files.map((file) => file.metadata) });
      const file = files.find((file) => file.metadata.download_url === url);
      if (!file) throw new Error("Unexpected file");
      return new Response(new Uint8Array(file.bytes), {
        headers: { "content-type": file.metadata.content_type },
      });
    },
  };
  const first = {
    type: "invoice",
    issuer: "Synthetic Plumbing",
    invoiceNumber: "INV-8",
    invoiceDate: "2026-10-02",
    dueDate: null,
    total: null,
    currency: "GBP",
  };
  const provider = fakeProvider(
    goldenSchema.array().parse([
      { request: classifyRequest(receipt.part), answer: { type: "receipt" } },
      {
        request: extractRequest("receipt", receipt.part),
        answer: {
          type: "receipt",
          merchant: "Amazon",
          date: "2026-10-01",
          total: "12.00",
          currency: "GBP",
          subtotal: "10.00",
          tax: "2.00",
          taxRate: "0.20",
          lineItems: [{ name: "Paper", amount: "10.00" }],
        },
      },
      { request: classifyRequest(invoice.part), answer: { type: "invoice" } },
      { request: extractRequest("invoice", invoice.part), answer: first },
      {
        request: smartRequest("invoice", invoice.part),
        answer: {
          ...first,
          dueDate: "2026-10-20",
          total: "96.00",
          subtotal: "80.00",
          tax: "16.00",
          taxRate: "0.20",
          lineItems: [{ name: "Repair", amount: "80.00" }],
        },
      },
    ]),
  );
  return { receiving, provider, receipt };
}

async function postPurchase(doors: FourDoors, { spaceId, jwt: bearer }: Person) {
  const { account } = await createAccount(db, spaceId, {
    name: "Synthetic Amex",
    kind: "credit_card",
    classification: "liability",
    currency: "GBP",
    manual: true,
  });
  return z.object({ id: z.guid() }).parse(
    dataOf(
      await doors.call("rest", {
        procedure: "transactions.create",
        bearer,
        requestId: crypto.randomUUID(),
        input: {
          accountId: account.id,
          currency: "GBP",
          amountMinor: -1200,
          description: "Amazon",
          bookedDate: "2026-10-01",
        },
      }),
    ),
  ).id;
}

async function signedMail(spaceId: string, emailId: string, messageId: string) {
  const address = await currentInboxAddress(db, spaceId);
  if (!address) throw new Error("Missing new Inbox");
  const pair = await recordedPair(emailId);
  const logs: unknown[] = [];
  const children: unknown[] = [];
  const log = {
    info: (entry: unknown) => logs.push(entry),
    error: (entry: unknown) => logs.push(entry),
  };
  const ctx = stores.jobContext(emailId);
  const outputs: unknown[] = [];
  const delivery = async (id: string) => {
    const result = await runIngest(
      { emailId: id },
      {
        ...ctx,
        log,
        callApi: async (procedure, input) => {
          expect([procedure, input]).toEqual(["inbox.ingestEmail", { emailId }]);
          return ingest(
            (work) => asService(api, "read write", work),
            TASK_PAYLOADS["inbox.ingest"].parse(input),
            pair.receiving,
            { vault, check: checkAttachment, maxBytes: MAX_ATTACHMENT_BYTES },
            pair.provider,
          );
        },
        triggerChildrenAndWait: (batch) =>
          triggerChildrenAndWaitOnTrigger(batch, async (taskIdentifier, items) => {
            expect(taskIdentifier).toBe("inbox.match");
            children.push(...items);
            const runs = await Promise.all(
              items.map(async ({ payload }) => {
                const id = crypto.randomUUID();
                const output = await runMatch(TASK_PAYLOADS["inbox.match"].parse(payload), {
                  ...stores.jobContext(id),
                  log,
                });
                expect(output).toEqual({ spaceId });
                return { id, taskIdentifier, ok: true as const, output };
              }),
            );
            return { id: crypto.randomUUID(), runs };
          }),
      },
    );

    outputs.push(result);
  };
  const key = Buffer.from("synthetic-pair");
  const app = createApp({
    database: api,
    router: appRouter,
    dispatchInbox: delivery,
    logger: createApiLogger({
      write(line) {
        logs.push(JSON.parse(line));
      },
    }),
    env: {
      RESEND_WEBHOOK_SECRET: "whsec_" + key.toString("base64"),
      RESEND_RECEIVING_API_KEY: "synthetic",
      INTERNAL_API_KEY: "synthetic",
      SUMDOOR_EMAIL_LINK_SECRET: "synthetic",
      SUMDOOR_ENCRYPTION_KEY: "synthetic",
      SUPABASE_URL: "https://auth.example.test",
    },
  });
  const body = JSON.stringify({
    type: "email.received",
    data: {
      email_id: emailId,
      message_id: messageId,
      from: "synthetic@example.test",
      subject: "Private synthetic pair",
      to: [address.inboxSlug + "@inbox.sumdoor.com"],
    },
  });
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = createHmac("sha256", key)
    .update(`${emailId}.${timestamp}.${body}`)
    .digest("base64");
  const send = async (time = timestamp) => {
    const res = await app.request("/webhook/resend-inbound", {
      method: "POST",
      body,
      headers: {
        "content-type": "application/json",
        "svix-id": emailId,
        "svix-timestamp": String(time),
        "svix-signature": "v1," + signature,
      },
    });
    expect(res.status).toBe(200);
  };

  return { send, children, logs, outputs, receipt: pair.receipt, timestamp };
}

async function checkArrivals(spaceId: string, emailId: string, received: { id: string }[]) {
  const arrivals = await db
    .select()
    .from(activities)
    .where(and(eq(activities.spaceId, spaceId), eq(activities.type, "inbox_received")));
  expect(arrivals).toHaveLength(2);
  expect(new Set(arrivals.map((row) => row.dedupKey)).size).toBe(2);
  for (const row of received) {
    expect(arrivals).toContainEqual(
      expect.objectContaining({
        band: "audit",
        correlationId: emailId,
        payload: expect.objectContaining({ inboxItemId: row.id }),
      }),
    );
  }
}

async function undoDecision(doors: FourDoors, owner: Person, id: string, type: string) {
  const rows = await db
    .select()
    .from(activities)
    .where(
      and(
        eq(activities.spaceId, owner.spaceId),
        eq(activities.type, type),
        eq(activities.band, "audit"),
      ),
    );
  expect(rows).toHaveLength(1);
  const [audit] = rows;
  if (!audit) throw new Error("Missing decision");
  expect(audit).toMatchObject({ priority: 4, payload: { inboxItemId: id } });
  dataOf(
    await doors.confirmed("rest", {
      procedure: "activities.undo",
      bearer: owner.jwt,
      input: { id: audit.id },
      requestId: crypto.randomUUID(),
    }),
  );
}

async function mergePurchase(owner: Person, from: string) {
  const [row] = await db.select().from(transactions).where(eq(transactions.id, from));
  if (!row || row.amountMinor === null) throw new Error("Missing purchase");
  const to = await insertInBase(db, row, {
    rawDescription: row.rawDescription,
    amountMinor: row.amountMinor,
    bookedDate: row.bookedDate,
  });
  const merged = await mergeReceipt(api, db, owner, from, to);
  expect(await merged.deliver()).toEqual([]);
  return to;
}

test.each(["receipt", "transaction"] as const)(
  "[control:inbox_webhook_replay] [control:inbox_extraction_accuracy] signed pair with %s first",
  async (first) => {
    const doors = await openFourDoors(api);
    const owner = await doors.mintPerson("pipeline", { homeCountry: "GB", baseCurrency: "GBP" });
    const { spaceId, jwt: bearer } = owner;
    const emailId = crypto.randomUUID();
    const messageId = "synthetic-" + emailId;
    const extracted: unknown[] = [];
    const stop = registerActivityConsumer({
      event: "receipt.extracted",
      id: "test.pipeline",
      kind: "inline",
      async run({ event, envelope }) {
        if (envelope.spaceId === spaceId) extracted.push(event.payload);
      },
    });
    try {
      const {
        send,
        children,
        logs,
        outputs,
        receipt: original,
        timestamp,
      } = await signedMail(spaceId, emailId, messageId);
      const documents = () =>
        db.select().from(inboxItems).where(eq(inboxItems.spaceId, spaceId)).orderBy(inboxItems.id);
      await send(timestamp - 1);
      expect(await documents()).toEqual([]);
      const initial =
        first === "transaction"
          ? await mergePurchase(owner, await postPurchase(doors, owner))
          : null;
      const started = performance.now();
      await send();
      const received = await documents();
      expect(received).toHaveLength(2);
      const receipt = received.find((row) => row.type === "receipt");
      const invoice = received.find((row) => row.type === "invoice");
      if (!receipt || !invoice) throw new Error("Missing recorded pair");
      if (!initial) expect(receipt.status).toBe("pending");
      let transactionId = initial ?? (await postPurchase(doors, owner));
      const id = receipt.id;
      const due = { date: "2026-10-02", dueDate: "2026-10-20" };
      const read = async (door: (typeof DOORS)[number], id: string) =>
        dataOf(await doors.call(door, { procedure: "inbox.get", input: { id }, bearer }));
      const [best] = MATCH_READ.parse(await read("rest", id)).suggestions;
      if (!best) throw new Error("Missing Amex proposal");
      expect(best).toMatchObject({
        transactionId,
        matchType: "high_confidence",
        amountScore: 1000,
      });
      const lines = [{ name: "Repair", amountMinor: 8000 }];
      for (const door of DOORS) {
        expect(await read(door, id)).toMatchObject({
          amountMinor: 1200,
          lineItems: [{ name: "Paper", amountMinor: 1000 }],
          suggestions: [best],
          link: null,
        });
        expect(await read(door, invoice.id)).toMatchObject({
          ...due,
          type: "invoice",
          amountMinor: 9600,
          lineItems: lines,
        });
      }

      expect(extracted).toHaveLength(2);
      expect(extracted).toContainEqual({
        inboxItemId: invoice.id,
        type: "invoice",
        ...due,
        amount: { amountMinor: 9600, currency: "GBP" },
        lineItems: lines,
      });
      expect(await invoicesForBackfill(stores.jobs, spaceId)).toMatchObject([
        {
          inboxItemId: invoice.id,
          ...due,
          invoiceNumber: "INV-8",
          amountMinor: 9600,
          currency: "GBP",
        },
      ]);
      expect(children).toEqual(
        [receipt.id, invoice.id].map((inboxItemId) => ({
          payload: { spaceId, inboxItemId },
          options: {
            idempotencyKey: expect.stringMatching(/^inbox\.match:[a-f0-9-]+:[a-f0-9]{64}$/),
          },
        })),
      );
      const pair = { id, suggestionId: best.id };
      dataOf(
        await doors.call("mcp", {
          procedure: "inbox.declineMatch",
          input: pair,
          bearer,
          requestId: crypto.randomUUID(),
        }),
      );
      expect(await read("cli", id)).toMatchObject({
        status: "pending",
        link: null,
        suggestions: [],
      });
      await undoDecision(doors, owner, id, "receipt_match_declined");
      expect(await read("trpc", id)).toMatchObject({ status: "suggested", suggestions: [best] });
      const decision = dataOf(
        await doors.call("rest", {
          procedure: "inbox.confirmMatch",
          input: pair,
          bearer,
          requestId: crypto.randomUUID(),
        }),
      );
      const { attachmentId } = z.object({ attachmentId: z.guid() }).parse(decision);
      const linked = () => db.select().from(attachments).where(eq(attachments.inboxItemId, id));
      const [file] = await linked();
      if (!file) throw new Error("Missing original receipt");
      expect(file).toMatchObject({
        id: attachmentId,
        inboxItemId: id,
        transactionId,
        path: receipt.filePaths[0],
      });
      if (first === "receipt") transactionId = await mergePurchase(owner, transactionId);
      expect(await linked()).toEqual([{ ...file, transactionId }]);
      const saved = await documents();
      await send();
      expect(
        dataOf(
          await doors.call("rest", {
            procedure: "inbox.upload",
            input: { file: original.bytes.toString("base64") },
            bearer,
          }),
        ),
      ).toEqual({ inboxItemId: id });
      expect(await documents()).toEqual(saved);
      expect(logs).toEqual(
        ["signature", "stored", "repeat"].map((reason) => ({
          level: 30,
          service: "api",
          sender: "resend",
          time: expect.any(String),
          reason,
        })),
      );

      expect(outputs).toEqual([undefined]);
      await checkArrivals(spaceId, emailId, received);
      for (const door of DOORS) {
        expect(await read(door, id)).toMatchObject({
          status: "matched",
          link: { transactionId, attachmentId },
          suggestions: [],
        });
        expect(
          dataOf(
            await doors.call(door, {
              procedure: "transactions.get",
              input: { id: transactionId },
              bearer,
            }),
          ),
        ).toMatchObject({ attachments: [{ id: attachmentId, inboxItemId: id }] });
      }
      dataOf(
        await doors.call("cli", {
          procedure: "inbox.unmatch",
          input: { id },
          bearer,
          requestId: crypto.randomUUID(),
        }),
      );
      expect(await read("trpc", id)).toMatchObject({ status: "pending", link: null });
      await undoDecision(doors, owner, id, "receipt_unmatched");
      expect(await read("mcp", id)).toMatchObject({ status: "matched", link: { transactionId } });
      const path = receipt.filePaths[0];
      if (!path) throw new Error("Missing original");
      expect((await vault.read(path))?.toString("base64") === original.part.data).toBe(true);
      await eraseSpaceDocuments(spaceId);
      expect(await vault.read(path)).toBeNull();
      expect(performance.now() - started).toBeLessThan(60_000);
    } finally {
      stop();
      await eraseSpaceDocuments(spaceId);
      await db
        .delete(providerWebhooksInPrivate)
        .where(eq(providerWebhooksInPrivate.idempotencyKey, "resend:" + messageId));
      await owner.user.drop();
      await doors.close();
    }
  },
  65000,
);
