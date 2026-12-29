import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { createHash, createHmac } from "node:crypto";

import {
  activities,
  inboxBlocklist,
  inboxItems,
  notificationDeliveries,
  providerWebhooksInPrivate,
} from "@sumdoor/db/schema";
import { requireDefinition } from "@sumdoor/notifications/registry";
import { and, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";

import { CONFIRM_TOKEN_TTL_MS } from "../api/confirm";
import { asService } from "../api/roles";
import { createApp } from "../app";
import { currentInboxAddress } from "../services/access/read-contracts";
import { rotateInboxAddress } from "../services/access/write-contracts";
import { storeProviderCallback } from "../services/connections/write-contracts";
import * as documents from "../services/inbox/documents";
import { run as sweep } from "../services/inbox/jobs/no-match-sweep";
import { getInboxItem, ownsDocumentPath } from "../services/inbox/read-contracts";
import { createRecordedTransaction } from "../services/jobs/context";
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
import { mailpitDatabase } from "../services/notifications/__tests__/mailpit";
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
  expect(await getInboxItem(jobs, owner.spaceId, id)).toMatchObject({ id });
  expect(await getInboxItem(jobs, other.spaceId, id)).toBeNull();
  await expect(
    jobs.execute(sql`select 1 from private.inbox_address_reservations`).execute(),
  ).rejects.toMatchObject({
    cause: { code: "42501" },
  });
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

const original = async (person: Person, status: "pending" | "matched" = "pending") => {
  const id = crypto.randomUUID();
  const path = person.spaceId + "/inbox/" + id + ".png";
  await vault.store(path, { bytes: png, mediaType: "image/png", ext: "png" });
  objects.add(path);
  await admin.insert(inboxItems).values({
    spaceId: person.spaceId,
    id,
    source: "upload",
    filePaths: [path],
    receivedAt: "2026-10-31T10:00:00.000Z",
    type: "receipt",
    status,
  });
  return { id, path };
};

test("[control:DOCUMENT-PATH] an Inbox path must stay inside the caller's Space", () => {
  const prefix = owner.spaceId + "/inbox/";
  expect(ownsDocumentPath(owner.spaceId, prefix + "preview/page.png")).toBe(true);
  for (const path of [
    other.spaceId + "/inbox/x",
    prefix + "../x",
    prefix + "%2e%2e/x",
    prefix + "/x",
    prefix + "x?token",
    owner.spaceId + "/uploads/file",
  ]) {
    expect(ownsDocumentPath(owner.spaceId, path)).toBe(false);
  }
});

test("[control:DOCUMENT-DOORS] the original has identical non-text bytes on REST and three signed reads", async () => {
  await original(owner);
  const { id } = await original(owner);
  const page = await doors.cli(owner.jwt, ["inbox", "list-documents", "--limit", "1", "--json"]);
  expect(page.exitCode).toBe(0);
  const firstPage = list.parse(JSON.parse(page.stdout));
  expect(firstPage.items).toHaveLength(1);
  const first = firstPage.items[0];
  if (!first) throw new Error("Missing document");
  expect(firstPage.next).toBe(first.id);
  const token = await doors.mintKey(owner, ["documents.read"]);
  for (const door of DOORS) {
    expect(
      refusalOf(await doors.call(door, { bearer: token, procedure: "inbox.get", input: { id } }))
        .code,
    ).toMatch(/SCOPE_REQUIRED|FORBIDDEN/);
    const get = { bearer: owner.jwt, procedure: "documents.get", input: { id } };
    const detail = dataOf(await doors.call(door, get));
    expect(detail).toMatchObject({ id, type: "receipt", status: "pending", amountMinor: null });
    for (const key of ["filePaths", "sender", "subject", "messageId", "spaceId", "signedUrl"])
      expect(detail).not.toHaveProperty(key);
    const page = dataOf(
      await doors.call(door, {
        bearer: owner.jwt,
        procedure: "documents.list",
        input: { limit: 200 },
      }),
    );
    expect(page).toMatchObject({ items: expect.arrayContaining([detail]) });
    const request = { ...get, procedure: "documents.download" };
    for (const bearer of [owner.jwt, token]) {
      const answer = await doors.call(door, { ...request, bearer });
      const file = dataOf(answer);
      if (door === "rest") {
        expect(file).toEqual(new Uint8Array(png));
        if (!answer.ok) throw new Error("Expected file");
        expect(answer.headers?.get("content-type")).toStartWith("image/png");
        expect(answer.headers?.get("content-disposition")).toBe("attachment");
        expect(answer.headers?.get("cache-control")).toBe("no-store");
        expect(answer.headers?.get("x-content-type-options")).toBe("nosniff");
      } else {
        const { signedUrl } = z.object({ signedUrl: z.url() }).parse(file);
        const response = await fetch(signedUrl);
        expect(response.status).toBe(200);
        expect(new Uint8Array(await response.arrayBuffer())).toEqual(new Uint8Array(png));
      }
    }
    for (const procedure of ["documents.get", "documents.download", "inbox.delete"]) {
      const foreign = (id: string) =>
        doors.call(door, { bearer: other.jwt, procedure, input: { id } });
      const refusal = refusalOf(await foreign(id));
      expect(refusal.code).toBe("FORBIDDEN");
      expect(refusal).toEqual(refusalOf(await foreign(crypto.randomUUID())));
    }
    const foreign = list.parse(
      dataOf(await doors.call(door, { bearer: other.jwt, procedure: "documents.list", input: {} })),
    );
    expect(foreign.items.some((item) => item.id === id)).toBe(false);
    for (const bearer of [read, write]) {
      for (const procedure of ["documents.list", "documents.get", "documents.download"])
        expect(
          refusalOf(
            await doors.call(door, {
              bearer,
              procedure,
              input: procedure === "documents.list" ? {} : { id },
            }),
          ).code,
        ).toMatch(/SCOPE_REQUIRED|FORBIDDEN/);
    }
    for (const bearer of [read, token]) {
      expect(
        refusalOf(await doors.call(door, { bearer, procedure: "inbox.delete", input: { id } }))
          .code,
      ).toMatch(/SCOPE_REQUIRED|FORBIDDEN/);
    }
  }
  const principal = userPrincipal(ADMIN_ID, await spaceIdOf(db, ADMIN_ID), "aal2");
  const caller = appRouter.createCaller(contextFor(db, principal));
  for (const get of [caller.documents.get, caller.documents.download, caller.inbox.delete]) {
    await expect(get({ id })).rejects.toMatchObject({ code: "FORBIDDEN" });
  }
}, 30000);

test("[control:INBOX-DELETE] only a confirmed unmatched item loses its objects and row on each Door", async () => {
  const matched = await original(owner, "matched");
  const mismatch = await original(owner);
  for (const door of DOORS) {
    const { id, path } = await original(owner);
    const request = {
      procedure: "inbox.delete",
      bearer: owner.jwt,
      input: { id },
      requestId: crypto.randomUUID(),
    };
    const challenge = await doors.call(door, request);
    expect(refusalOf(challenge)).toMatchObject({
      code: "CONFIRM_REQUIRED",
      reason: "Permanently delete this Inbox item and all its files?",
    });
    if (challenge.ok || !challenge.confirmToken) throw new Error("Missing challenge");
    const replay = { ...request, confirmToken: challenge.confirmToken };
    expect(refusalOf(await doors.call(door, { ...replay, input: { id: mismatch.id } })).code).toBe(
      "CONFIRM_REQUIRED",
    );
    const clock = spyOn(Date, "now").mockReturnValue(Date.now() + CONFIRM_TOKEN_TTL_MS + 1);
    try {
      expect(refusalOf(await doors.call(door, replay)).code).toBe("CONFIRM_REQUIRED");
    } finally {
      clock.mockRestore();
    }
    expect(
      refusalOf(await doors.call(door, { ...request, input: { id: matched.id } })).reason,
    ).toBe("unmatch_required");
    expect(await vault.read(matched.path)).toEqual(png);
    expect(await vault.read(path)).toEqual(png);
    expect(dataOf(await doors.confirmed(door, request))).toEqual({ inboxItemId: id });
    expect(await vault.read(path)).toBeNull();
    for (const reader of DOORS) {
      expect(
        refusalOf(await doors.call(reader, { ...request, procedure: "documents.get" })).code,
      ).toBe("FORBIDDEN");
    }
    const deleted = await admin
      .select()
      .from(activities)
      .where(
        and(
          eq(activities.spaceId, owner.spaceId),
          eq(activities.type, "inbox_deleted"),
          sql`${activities.payload}->>'inboxItemId'=${id}`,
        ),
      );
    expect(deleted).toMatchObject([
      { band: "audit", priority: 4, undo: null, payload: { inboxItemId: id } },
    ]);
  }
}, 30000);

test("[control:INBOX-RETRY] refuse foreign and shared paths before deletion, then retry after partial Storage failure", async () => {
  const { id, path } = await original(owner);
  const otherFile = await original(other);
  const shared = await original(owner);
  const request = { bearer: write, procedure: "inbox.delete", input: { id } };
  const update = (filePaths: string[]) =>
    admin.update(inboxItems).set({ filePaths }).where(eq(inboxItems.id, id));
  for (const bad of [otherFile.path, shared.path, owner.spaceId + "/inbox/../uploads/forged"]) {
    await update([path, bad]);
    expect(
      refusalOf(
        await doors.call("rest", {
          ...request,
          bearer: owner.jwt,
          procedure: "documents.download",
        }),
      ).code,
    ).toBe("FORBIDDEN");
    expect(refusalOf(await doors.call("rest", request)).code).toBe("FORBIDDEN");
    expect(await vault.read(path)).toEqual(png);
  }
  const preview = path + ".preview";
  await vault.store(preview, { bytes: png, mediaType: "image/png", ext: "png" });
  objects.add(preview);
  await update([path, preview]);
  const remove = documents.removeDocumentFiles;
  const fault = spyOn(documents, "removeDocumentFiles").mockImplementationOnce(async (paths) => {
    await remove(paths.slice(0, 1));
    throw new Error("Storage failure");
  });
  try {
    expect(refusalOf(await doors.confirmed("rest", request)).code).toBe("SERVICE_UNAVAILABLE");
  } finally {
    fault.mockRestore();
  }
  expect((await rows()).find((item) => item.id === id)?.filePaths).toEqual([path, preview]);
  expect(await vault.read(preview)).toBeNull();
  expect(await vault.read(path)).toEqual(png);
  expect(dataOf(await doors.confirmed("rest", request))).toEqual({ inboxItemId: id });
  expect(await vault.read(path)).toBeNull();
  expect(await vault.read(otherFile.path)).toEqual(png);
  expect(await vault.read(shared.path)).toEqual(png);
});

test("[control:INBOX-ERASURE] [control:inbox_vault_erasure] retry a partial Vault removal before the Space cascade and keep both reservations", async () => {
  const person = await doors.mintPerson("erase-inbox", home);
  const { spaceId } = person;
  let erased = false;
  try {
    const before = await asService(db, "read only", (tx) => currentInboxAddress(tx, spaceId));
    const after = await asService(db, "read write", (tx) => rotateInboxAddress(tx, spaceId));
    if (!before || !after) throw new Error("Missing rotation");
    const reservations = async () => {
      const [row] = await admin.execute(sql`select count(*)::int as n
        from private.inbox_address_reservations
        where slug_hash in (extensions.digest(${before.inboxSlug}, 'sha256'), extensions.digest(${after.inboxSlug}, 'sha256'))`);
      return row?.n;
    };
    expect(await reservations()).toBe(2);
    const { id, path } = await original(person);
    const nested = spaceId + "/overrides/logos/a.png";
    const neighbour = await original(owner);
    const neighbourRow = await getInboxItem(admin, owner.spaceId, neighbour.id);
    expect(neighbourRow).toMatchObject({ id: neighbour.id });
    await vault.store(nested, { bytes: png, mediaType: "image/png", ext: "png" });
    objects.add(nested);
    let deletes = 0;
    const request = globalThis.fetch;
    const fault = spyOn(globalThis, "fetch").mockImplementation(
      Object.assign(
        async (...[url, init]: Parameters<typeof fetch>) => {
          if (init?.method === "DELETE" && ++deletes === 2)
            return Response.json({ message: "Synthetic failure" }, { status: 503 });
          return request(url, init);
        },
        { preconnect: request.preconnect },
      ),
    );
    try {
      await expect(documents.eraseSpaceDocuments(spaceId)).rejects.toThrow("Vault removal failed");
    } finally {
      fault.mockRestore();
    }
    const remaining = () => Promise.all([vault.read(path), vault.read(nested)]);
    expect((await remaining()).filter(Boolean)).toEqual([png]);
    expect(await getInboxItem(admin, spaceId, id)).toMatchObject({ filePaths: [path] });
    await documents.eraseSpaceDocuments(spaceId);
    await documents.eraseSpaceDocuments(spaceId);
    expect(await remaining()).toEqual([null, null]);
    expect(await getInboxItem(admin, spaceId, id)).toMatchObject({ id });
    await person.user.drop();
    erased = true;
    expect(await getInboxItem(admin, spaceId, id)).toBeNull();
    expect(await reservations()).toBe(2);
    expect(await getInboxItem(admin, owner.spaceId, neighbour.id)).toEqual(neighbourRow);
    expect(await vault.read(neighbour.path)).toEqual(png);
  } finally {
    if (!erased) {
      await documents.eraseSpaceDocuments(spaceId);
      await person.user.drop();
    }
  }
});

test("[control:INBOX-SWEEP] only pending items at least 90 days old change, once, under the job role", async () => {
  const now = new Date("2025-07-30T00:00:00.000Z");
  const cutoff = Date.parse("2025-05-01T00:00:00.000Z");
  const cases = [
    ["pending", 1, "pending"],
    ["pending", 0, "no_match"],
    ["pending", -1, "no_match"],
    ["processing", -1, "processing"],
    ["suggested", -1, "suggested"],
    ["matched", -1, "matched"],
    ["archived", -1, "archived"],
    ["no_match", -1, "no_match"],
  ] as const;
  const inputs = cases.map(([status, offset, expected]) => ({
    id: crypto.randomUUID(),
    status,
    expected,
    receivedAt: new Date(cutoff + offset).toISOString(),
  }));
  const { spaceId } = owner;
  await admin.insert(inboxItems).values(
    inputs.map<typeof inboxItems.$inferInsert>(({ status, id, receivedAt }) => ({
      spaceId,
      id,
      receivedAt,
      status,
      type: status === "processing" ? null : "receipt",
      source: "upload",
      filePaths: [spaceId + "/inbox/" + id + ".png"],
    })),
  );
  const run = () =>
    sweep(
      {},
      {
        signal: new AbortController().signal,
        withTransaction: createRecordedTransaction({
          correlationId: crypto.randomUUID(),
          transact: (work) => jobs.transaction(work),
        }),
      },
      now,
    );
  const lockedId = inputs[2]?.id;
  if (!lockedId) throw new Error("Missing lock fixture");
  await admin.transaction(async (tx) => {
    await tx.select().from(inboxItems).where(eq(inboxItems.id, lockedId)).for("update");
    await run();
    expect((await rows()).find((item) => item.id === lockedId)?.status).toBe("pending");
  });
  await run();
  await run();
  const items = await rows();
  const history = await admin
    .select()
    .from(activities)
    .where(and(eq(activities.spaceId, spaceId), eq(activities.type, "inbox_no_match")));
  expect(history).toHaveLength(2);
  for (const { id, status, expected } of inputs) {
    expect(items.find((item) => item.id === id)?.status).toBe(expected);
    if (status !== expected)
      expect(history).toContainEqual(
        expect.objectContaining({
          band: "audit",
          priority: 4,
          undo: null,
          actorKind: "system",
          door: "job",
          payload: { inboxItemId: id },
        }),
      );
  }
});

test("[control:INBOX-NOTICES] receipt and security channels match their event policies", () => {
  expect(requireDefinition("receipt_match_suggested")).toMatchObject({
    event: "receipt.match_suggested",
    class: "service",
    priority: 3,
    email: "off",
    push: "off",
    combine: { wait: 1440 },
    entityScope: "inbox.read",
  });
  expect(requireDefinition("receipt_matched")).toMatchObject({
    event: "receipt.match_confirmed",
    class: "service",
    priority: 3,
    email: "never",
    push: "never",
    combine: null,
    entityScope: "inbox.read",
  });
  expect(requireDefinition("inbox_address_rotated")).toMatchObject({
    event: "inbox.address_rotated",
    class: "security",
    priority: 2,
    email: "locked_on",
    push: "off",
    combine: null,
    entityScope: "inbox.read",
  });
});

async function postReceipt(address: string) {
  const key = Buffer.from("synthetic-inbound-key");
  const emailId = crypto.randomUUID();
  const messageId = "receipt-" + emailId;
  keys.add("resend:" + messageId);
  const app = createApp({
    database: db,
    router: appRouter,
    env: {
      RESEND_WEBHOOK_SECRET: "whsec_" + key.toString("base64"),
      RESEND_RECEIVING_API_KEY: "synthetic",
    },
    dispatchInbox: async (id) =>
      callInline(
        db,
        "inbox.ingestEmail",
        { emailId: id },
        {
          key: "synthetic",
          request: async (url) => {
            if (url.endsWith(emailId))
              return Response.json({ id, html: "<p>Synthetic receipt</p>" });
            if (url.endsWith("/attachments")) return Response.json({ data: [] });
            throw new Error("Unexpected receiving request");
          },
        },
      ),
  });
  const body = JSON.stringify({
    type: "email.received",
    data: {
      email_id: emailId,
      message_id: messageId,
      from: "receipt@example.test",
      to: [address],
    },
  });
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = createHmac("sha256", key)
    .update(`${emailId}.${timestamp}.${body}`)
    .digest("base64");
  const res = await app.request("/webhook/resend-inbound", {
    method: "POST",
    body,
    headers: {
      "content-type": "application/json",
      "svix-id": emailId,
      "svix-timestamp": String(timestamp),
      "svix-signature": "v1," + signature,
    },
  });
  expect(res.status).toBe(200);
  const callbacks = await admin
    .select({ id: providerWebhooksInPrivate.idempotencyKey })
    .from(providerWebhooksInPrivate)
    .where(eq(providerWebhooksInPrivate.idempotencyKey, "resend:" + messageId));
  const documents = (await rows()).filter((row) => row.messageId === messageId);
  return [callbacks.length, documents.length];
}

function expectPrivate(value: unknown, addresses: string[]) {
  const encoded = JSON.stringify(value);
  expect(encoded.includes("@inbox.sumdoor.com")).toBe(false);
  for (const address of addresses) {
    const [slug] = address.split("@");
    if (!slug) throw new Error("Missing slug");
    for (const part of [slug, address]) {
      const digest = createHash("sha256").update(part).digest();
      expect(
        [part, digest.toString("hex"), digest.toString("base64")].some((s) => encoded.includes(s)),
      ).toBe(false);
    }
  }
}

async function checkMailpit(ids: string[], addresses: string[]) {
  const dbUrl = new URL(mailpitDatabase(process.env));
  const origin = "http://127.0.0.1:" + (Number(dbUrl.port) + 2);
  const key = crypto.randomUUID();
  const app = createApp({
    database: db,
    router: appRouter,
    env: {
      INTERNAL_API_KEY: key,
      SUMDOOR_EMAIL_LINK_SECRET: crypto.randomUUID(),
      SMTP_URL: process.env.SMTP_URL,
      SUMDOOR_APP_URL: "https://app.example.test",
      SUMDOOR_API_URL: "https://api.example.test",
    },
  });
  for (const deliveryId of ids) {
    const response = await app.request("/trpc/notifications.send", {
      method: "POST",
      headers: { "content-type": "application/json", "x-internal-key": key },
      body: JSON.stringify({ json: { deliveryId } }),
    });
    expect(response.status).toBe(200);
  }
  const [user] = await admin.execute(sql`select email from auth.users where id=${owner.user.id}`);
  const search = new URL("/api/v1/search", origin);
  search.searchParams.set("query", "to:" + z.email().parse(user?.email));
  const { messages } = z
    .object({ messages: z.array(z.object({ ID: z.string(), Subject: z.string() })) })
    .parse(await (await fetch(search)).json());
  const sent = messages.filter((message) => message.Subject === "Your Inbox address changed");
  expect(sent).toHaveLength(ids.length);
  for (const message of sent) {
    const url = new URL("/api/v1/message/" + message.ID, origin);
    const mail = await (await fetch(url)).json();
    const headers = await (await fetch(url.href + "/headers")).json();
    expect(headers).not.toHaveProperty("List-Unsubscribe");
    expectPrivate([mail, headers], addresses);
  }
}

test("[control:INBOX-ROTATION-MAIL] retirement stops delivery permanently and two locked notices omit both addresses", async () => {
  const bearer = owner.jwt;
  const address = z.object({ address: z.email() });
  const current = async () =>
    address.parse(dataOf(await doors.call("rest", { bearer, procedure: "inbox.address" }))).address;
  const rotate = async () =>
    address.parse(
      dataOf(
        await doors.confirmed("trpc", {
          bearer,
          procedure: "inbox.rotateAddress",
          requestId: crypto.randomUUID(),
        }),
      ),
    ).address;
  const history = () =>
    admin
      .select()
      .from(activities)
      .where(
        and(eq(activities.spaceId, owner.spaceId), eq(activities.type, "inbox_address_rotated")),
      );
  const old = await current();
  const first = await rotate();
  expect(await postReceipt(old)).toEqual([0, 0]);
  expect(await postReceipt(first)).toEqual([1, 1]);
  const audit = (await history()).find((row) => row.band === "audit");
  if (!audit) throw new Error("Missing rotation audit");
  for (const door of DOORS) {
    expect(
      refusalOf(
        await doors.call(door, { bearer, procedure: "activities.undo", input: { id: audit.id } }),
      ).reason,
    ).toBe("not_undoable");
  }
  expect((await current()) === first).toBe(true);
  const second = await rotate();
  const addresses = [old, first, second];
  expect(new Set(addresses).size).toBe(3);
  expect(await postReceipt(first)).toEqual([0, 0]);
  expect(await postReceipt(old)).toEqual([0, 0]);
  const rotated = await history();
  expect(rotated).toHaveLength(4);
  const retained = await admin
    .select()
    .from(activities)
    .where(eq(activities.spaceId, owner.spaceId));
  const snapshots = await admin.execute(
    sql`select * from private.platform_audit where space_id=${owner.spaceId} and door='inbox.rotateAddress'`,
  );
  expectPrivate([retained, snapshots], addresses);
  expect(snapshots).toHaveLength(2);
  expect(retained.filter((row) => row.type === "space_created").map((row) => row.payload)).toEqual([
    {},
  ]);
  const notices = rotated.filter((row) => row.band === "notify");
  expect(notices).toHaveLength(2);
  for (const row of rotated) {
    expect(row.undo).toBeNull();
    expect(row.payload).toEqual({ rotatedAt: expect.any(String) });
    expect(row.priority).toBe(row.band === "audit" ? 4 : 2);
    expect(notices.filter((notice) => notice.dedupKey === row.dedupKey)).toHaveLength(1);
  }
  const deliveries = await admin
    .select()
    .from(notificationDeliveries)
    .where(
      inArray(
        notificationDeliveries.activityId,
        notices.map((notice) => notice.id),
      ),
    );
  expect(deliveries.map((row) => row.channel)).toEqual(["email", "email"]);
  if (process.env.SMTP_URL)
    await checkMailpit(
      deliveries.map((row) => row.id),
      addresses,
    );
}, 30000);
