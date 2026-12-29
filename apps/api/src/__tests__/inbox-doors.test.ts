import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { createHash } from "node:crypto";

import {
  activities,
  inboxBlocklist,
  inboxItems,
  providerWebhooksInPrivate,
} from "@sumdoor/db/schema";
import { and, eq, inArray } from "drizzle-orm";
import { z } from "zod";

import { asService } from "../api/roles";
import { createApp } from "../app";
import { currentInboxAddress } from "../services/access/read-contracts";
import { rotateInboxAddress } from "../services/access/write-contracts";
import { storeProviderCallback } from "../services/connections/write-contracts";
import { callInline } from "../services/jobs/dispatcher-of";
import {
  gps,
  jpeg,
  lossless,
  png,
  taggedPng,
} from "../services/ledger/__tests__/attachment-fixtures";
import { receiptPdf } from "../services/ledger/__tests__/pdf-fixture";
import { attachmentStorage } from "../services/ledger/transaction-attachments";
import { appRouter } from "../trpc/routers/_app";
import { dataOf, DOORS, type FourDoors, openFourDoors, type Person, refusalOf } from "./four-doors";
import { ADMIN_ID, contextFor, loginAs, openDatabase, spaceIdOf, userPrincipal } from "./harness";

const db = openDatabase();
const admin = openDatabase(loginAs("postgres", "postgres"));
const jobs = openDatabase(loginAs("sumdoor_jobs", "sumdoor_jobs"));
const vault = attachmentStorage();
if (!vault) throw new Error("Local storage required");
const objects = new Set<string>();
const keys = new Set<string>();
let doors: FourDoors, owner: Person, other: Person, read: string, write: string;
const home = { homeCountry: "IE", baseCurrency: "EUR" };
const result = z.object({ inboxItemId: z.guid() });
const list = z.object({ items: z.array(z.object({ id: z.guid() })), next: z.guid().nullable() });
const rows = () => admin.select().from(inboxItems).where(eq(inboxItems.spaceId, owner.spaceId));
const audit = () =>
  admin
    .select()
    .from(activities)
    .where(and(eq(activities.spaceId, owner.spaceId), eq(activities.type, "inbox_received")));
const stage = async (bytes: Buffer) => {
  const path = owner.spaceId + "/uploads/" + crypto.randomUUID();
  await vault.store(path, {
    bytes: Buffer.from(bytes),
    ext: "bin",
    mediaType: "application/octet-stream",
  });
  objects.add(path);
  return path;
};

beforeAll(async () => {
  doors = await openFourDoors(db);
  owner = await doors.mintPerson("inbox", home);
  other = await doors.mintPerson("other-inbox", home);
  read = await doors.mintKey(owner, ["inbox.read"]);
  write = await doors.mintKey(owner, ["inbox.write"]);
  await admin
    .insert(inboxBlocklist)
    .values({ spaceId: owner.spaceId, senderPattern: "@blocked.test" });
});
afterAll(async () => {
  try {
    if (owner)
      for (const item of await rows()) for (const path of item.filePaths) objects.add(path);
    for (const path of objects) if (await vault.read(path)) await vault.remove(path);
    await admin
      .delete(providerWebhooksInPrivate)
      .where(inArray(providerWebhooksInPrivate.idempotencyKey, [...keys]));
  } finally {
    await owner?.user.drop();
    await other?.user.drop();
    await doors?.close();
    await Promise.all([db.$client.end(), admin.$client.end(), jobs.$client.end()]);
  }
});

test("[control:INGEST-DOORS] both upload forms reuse the checked file and all four Doors read it", async () => {
  const initial = (await audit()).length;
  const contents = { trpc: taggedPng, rest: gps, mcp: lossless, cli: await receiptPdf() };
  for (const door of DOORS) {
    const bytes = contents[door];
    const send = async (input: Record<string, string>) =>
      result.parse(
        dataOf(
          await doors.call(door, {
            procedure: "inbox.upload",
            bearer: write,
            input,
            requestId: crypto.randomUUID(),
          }),
        ),
      );
    const { inboxItemId: id } = await send({ file: bytes.toString("base64") });
    const uploadPath = await stage(bytes);
    expect(await send({ uploadPath })).toEqual({ inboxItemId: id });
    expect(await vault.read(uploadPath)).toBeNull();
    const row = (await rows()).find((item) => item.id === id);
    const path = row?.filePaths[0];
    if (!path) throw new Error("missing original");
    const checked = await vault.read(path);
    if (!checked) throw new Error("missing stored bytes");
    expect(path).toStartWith(
      owner.spaceId + "/inbox/" + createHash("sha256").update(checked).digest("hex") + ".",
    );
    if (door === "rest") expect(checked.equals(jpeg)).toBe(true);
    if (door === "trpc") expect(checked.equals(png)).toBe(true);
    if (door === "cli") expect(checked.includes("PRIVATE-XMP")).toBe(false);
    for (const reader of DOORS) {
      const detail = dataOf(
        await doors.call(reader, { bearer: read, procedure: "inbox.get", input: { id } }),
      );
      expect(detail).toMatchObject({
        id,
        status: "processing",
        source: door === "mcp" ? "mcp" : "upload",
        messageId: null,
        amountMinor: null,
      });
      const { suggestions, link, unavailableReason, ...summary } = z
        .record(z.string(), z.unknown())
        .parse(detail);
      expect({ suggestions, link, unavailableReason }).toEqual({
        suggestions: [],
        link: null,
        unavailableReason: null,
      });
      const page = dataOf(
        await doors.call(reader, {
          bearer: read,
          procedure: "inbox.list",
          input: { status: ["processing", "pending"], limit: 1 },
        }),
      );
      expect(page).toMatchObject({
        items: [summary],
        blocklist: [{ senderPattern: "@blocked.test", reason: null }],
      });
      const { next } = list.parse(page);
      if (next) {
        expect(next).toBe(id);
        const more = list.parse(
          dataOf(
            await doors.call(reader, {
              bearer: read,
              procedure: "inbox.list",
              input: { after: next, limit: 1 },
            }),
          ),
        );
        expect(more.items).toHaveLength(1);
        expect(more.items[0]?.id).not.toBe(id);
      }
    }
  }
  const receipts = await audit();
  expect(receipts).toHaveLength(initial + 4);
  for (const entry of receipts)
    expect(entry).toMatchObject({ band: "audit", priority: 4, undo: null });
}, 30000);

test("[control:INGEST-PERSONAS] other Users and the Platform Admin cannot read the owner's Inbox", async () => {
  const file = (await receiptPdf("Persona")).toString("base64");
  const { inboxItemId: id } = result.parse(
    dataOf(
      await doors.call("rest", { bearer: owner.jwt, procedure: "inbox.upload", input: { file } }),
    ),
  );
  const token = await doors.mintKey(owner, ["read"]);
  for (const door of DOORS) {
    for (const bearer of [token, read]) {
      expect(
        refusalOf(await doors.call(door, { bearer, procedure: "inbox.upload", input: { file } }))
          .code,
      ).toMatch(/SCOPE_REQUIRED|FORBIDDEN/);
    }
    expect(
      refusalOf(await doors.call(door, { bearer: write, procedure: "inbox.get", input: { id } }))
        .code,
    ).toMatch(/SCOPE_REQUIRED|FORBIDDEN/);
    const foreign = async (id: string) =>
      refusalOf(
        await doors.call(door, { bearer: other.jwt, procedure: "inbox.get", input: { id } }),
      );
    expect(await foreign(id)).toEqual(await foreign(crypto.randomUUID()));
    expect(
      dataOf(await doors.call(door, { bearer: other.jwt, procedure: "inbox.list", input: {} })),
    ).toEqual({ items: [], blocklist: [], next: null });
  }
  const principal = userPrincipal(ADMIN_ID, await spaceIdOf(db, ADMIN_ID), "aal2");
  const caller = appRouter.createCaller(contextFor(db, principal));
  await expect(caller.inbox.get({ id })).rejects.toMatchObject({ code: "FORBIDDEN" });
  await expect(db.select().from(inboxItems).execute()).rejects.toMatchObject({
    cause: { code: "42501" },
  });
  expect(
    await jobs.select({ id: inboxItems.id }).from(inboxItems).where(eq(inboxItems.id, id)),
  ).toEqual([{ id }]);
  await expect(caller.inbox.ingestEmail({ emailId: crypto.randomUUID() })).rejects.toMatchObject({
    code: "UNAUTHORIZED",
  });
});

test("[control:INGEST-REFUSE] refuse forged provenance, invalid files, ambiguous uploads and foreign paths", async () => {
  const before = await rows();
  const file = jpeg.toString("base64");
  const uploadPath = await stage(jpeg);
  for (const input of [
    {},
    { file, uploadPath },
    { file, source: "email" },
    { file, subject: "test" },
    { file, spaceId: other.spaceId },
    { file: "AAAA" },
    { file: Buffer.from("%PDF-1.7\n%%EOF").toString("base64") },
    { uploadPath: other.spaceId + "/uploads/" + crypto.randomUUID() },
    { uploadPath: owner.spaceId + "/inbox/" + crypto.randomUUID() },
  ]) {
    expect(
      refusalOf(await doors.call("rest", { procedure: "inbox.upload", bearer: write, input })).code,
    ).toBe("BAD_REQUEST");
  }
  expect(await rows()).toEqual(before);
  expect(await vault.read(uploadPath)).toEqual(jpeg);
});

async function expectIngestFailure(
  run: () => Promise<unknown>,
  id: { emailId: string } | { inboxItemId: string },
) {
  const log = spyOn(console, "error").mockImplementation(() => {});
  try {
    await expect(run()).rejects.toMatchObject({
      code: "SERVICE_UNAVAILABLE",
      cause: { doorError: { reason: "ingest_unavailable" } },
    });
    expect(log.mock.calls).toEqual([
      [
        JSON.stringify({
          level: "error",
          event: "inbox_ingest_failed",
          reason: "ingest_unavailable",
          ...id,
        }),
      ],
    ]);
  } finally {
    log.mockRestore();
  }
}

test("a missing upload logs only the Inbox item ID and a fixed reason", async () => {
  const inboxItemId = crypto.randomUUID();
  await expectIngestFailure(
    () => callInline(db, "inbox.ingestEmail", { spaceId: owner.spaceId, inboxItemId }),
    { inboxItemId },
  );
});

test("[control:INGEST-REPLAY] recover a committed callback, promote an upload and reuse the first file on retry", async () => {
  const address = await asService(db, "read only", (tx) => currentInboxAddress(tx, owner.spaceId));
  if (!address) throw new Error("missing address");
  const emailId = crypto.randomUUID();
  const messageId = "receipt-" + emailId;
  const key = "synthetic";
  const from = "mail@example.test";
  const input = { file: (await receiptPdf("First")).toString("base64") };
  const { inboxItemId } = result.parse(
    dataOf(await doors.call("rest", { procedure: "inbox.upload", bearer: write, input })),
  );
  const [before] = await admin
    .update(inboxItems)
    .set({ type: "invoice", status: "pending", extracted: { ready: true } })
    .where(eq(inboxItems.id, inboxItemId))
    .returning();
  if (!before) throw new Error("missing upload");
  keys.add("resend:" + messageId);
  await asService(db, "read write", (tx) =>
    storeProviderCallback(tx, {
      provider: "resend",
      subjectRef: address.inboxSlug,
      eventType: "email.received",
      senderKey: messageId,
      payload: {
        type: "email.received",
        data: {
          email_id: emailId,
          message_id: messageId,
          from,
          subject: "Receipt",
          to: [address.inboxSlug + "@inbox.sumdoor.com"],
        },
      },
    }),
  );
  const first = await receiptPdf("First");
  const second = await receiptPdf("Second");
  const files = [first, second].map((file, i) => ({
    id: crypto.randomUUID(),
    content_type: "application/pdf",
    size: file.length,
    download_url: "https://cdn.resend.app/" + i,
  }));
  let fail = true;
  const retry = () =>
    callInline(
      db,
      "inbox.ingestEmail",
      { emailId },
      {
        key,
        request: async (url) => {
          if (url.endsWith(emailId))
            return Response.json({ id: emailId, authentication: { spf: "pass", dkim: "fail" } });
          if (url.endsWith("/attachments")) return Response.json({ data: files });
          if (url.endsWith("/1") && fail) return new Response(null, { status: 503 });
          return new Response(new Uint8Array(url.endsWith("/1") ? second : first), {
            headers: { "content-type": "application/pdf" },
          });
        },
      },
    );
  await expectIngestFailure(retry, { emailId });
  const received = async () => (await rows()).filter((row) => row.messageId === messageId);
  expect(await received()).toEqual([
    {
      ...before,
      source: "email",
      subject: "Receipt",
      messageId,
      sender: from,
      authVerdict: { spf: "pass", dkim: "fail" },
    },
  ]);
  fail = false;
  await retry();
  await retry();
  const saved = await received();
  expect(saved).toHaveLength(2);
  for (const row of saved) expect(await vault.read(row.filePaths[0] ?? "")).not.toBeNull();
  const events = (await audit()).filter((event) => event.correlationId === emailId);
  expect(events).toHaveLength(2);
  expect(new Set(events.map((event) => event.dedupKey)).size).toBe(2);
  expect((await received()).find((row) => row.id === inboxItemId)?.filePaths).toEqual(
    before.filePaths,
  );
  const app = createApp({ database: db, router: appRouter, env: { INTERNAL_API_KEY: key } });
  const response = await app.request("/trpc/inbox.ingestEmail", {
    method: "POST",
    headers: { "content-type": "application/json", "x-internal-key": key },
    body: JSON.stringify({ json: { emailId } }),
  });
  expect(response.status).toBe(503);
});

test("[control:INGEST-LARGE] MCP accepts a 10 MiB Inbox file and reuses its cleaned original", async () => {
  const contents = await receiptPdf("Large", 10 * 1024 * 1024);
  const upload = async (file: Buffer) =>
    result.parse(
      dataOf(
        await doors.call("mcp", {
          procedure: "inbox.upload",
          bearer: write,
          input: { file: file.toString("base64") },
        }),
      ),
    );
  const first = await upload(contents);
  expect(await upload(await receiptPdf("Large"))).toEqual(first);
}, 15000);

test("[control:INGEST-CURRENT] late sender blocks and retired addresses stop fetch", async () => {
  const address = await asService(db, "read only", (tx) => currentInboxAddress(tx, other.spaceId));
  if (!address) throw new Error("missing address");
  const emailId = crypto.randomUUID();
  const messageId = "late-" + emailId;
  keys.add("resend:" + messageId);
  await asService(db, "read write", (tx) =>
    storeProviderCallback(tx, {
      provider: "resend",
      subjectRef: address.inboxSlug,
      eventType: "email.received",
      senderKey: messageId,
      payload: {
        type: "email.received",
        data: {
          email_id: emailId,
          message_id: messageId,
          from: "late@example.test",
          to: [address.inboxSlug + "@inbox.sumdoor.com"],
        },
      },
    }),
  );
  const retry = () =>
    callInline(
      db,
      "inbox.ingestEmail",
      { emailId },
      {
        key: "synthetic",
        request: async () => {
          throw new Error("unexpected fetch");
        },
      },
    );
  await admin
    .insert(inboxBlocklist)
    .values({ spaceId: other.spaceId, senderPattern: "@example.test" });
  await retry();
  await admin.delete(inboxBlocklist).where(eq(inboxBlocklist.spaceId, other.spaceId));
  await asService(db, "read write", (tx) => rotateInboxAddress(tx, other.spaceId));
  await retry();
});

test("[control:INGEST-RACE] simultaneous uploads of the same bytes yield one file and one audit", async () => {
  const input = { file: (await receiptPdf("Race")).toString("base64") };
  const send = async () =>
    result.parse(
      dataOf(
        await doors.call("rest", {
          procedure: "inbox.upload",
          bearer: write,
          input,
          requestId: crypto.randomUUID(),
        }),
      ),
    );
  const count = (await audit()).length;
  const [first, second] = await Promise.all([send(), send()]);
  expect(first).toEqual(second);
  expect(await audit()).toHaveLength(count + 1);
});

test("[control:INGEST-PREVIEW] the jobs-only Door stores safe HTML receipt text in the owner's Vault", async () => {
  const address = await asService(db, "read only", (tx) => currentInboxAddress(tx, owner.spaceId));
  if (!address) throw new Error("missing address");
  const emailId = crypto.randomUUID();
  const messageId = "preview-" + emailId;
  keys.add("resend:" + messageId);
  await asService(db, "read write", (tx) =>
    storeProviderCallback(tx, {
      provider: "resend",
      subjectRef: address.inboxSlug,
      eventType: "email.received",
      senderKey: messageId,
      payload: {
        type: "email.received",
        data: {
          email_id: emailId,
          message_id: messageId,
          from: "mail@example.test",
          to: [address.inboxSlug + "@inbox.sumdoor.com"],
        },
      },
    }),
  );
  const app = createApp({
    database: db,
    router: appRouter,
    env: { INTERNAL_API_KEY: "test", RESEND_RECEIVING_API_KEY: "receive" },
    receiveRequest: async (url) => {
      if (url.endsWith(emailId))
        return Response.json({
          id: emailId,
          html: '<p>Tea &amp; coffee</p><script>hidden()</script><img src="https://example.test/image">',
        });
      if (url.endsWith("/attachments")) return Response.json({ data: [] });
      throw new Error("unexpected request");
    },
  });
  const run = (headers: Record<string, string>) =>
    app.request("/trpc/inbox.ingestEmail", {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify({ json: { emailId } }),
    });
  expect((await run({ authorization: "Bearer " + owner.jwt })).status).toBe(401);
  expect((await run({ "x-internal-key": "test" })).status).toBe(200);
  const saved = (await rows()).find((row) => row.messageId === messageId);
  expect(saved?.authVerdict).toEqual({ spf: "unknown", dkim: "unknown" });
  const path = saved?.filePaths[0];
  if (!path) throw new Error("missing preview");
  expect((await vault.read(path))?.toString()).toBe("Tea & coffee");
});
