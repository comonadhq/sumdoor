import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";
import { createHmac } from "node:crypto";

import { inboxBlocklist, inboxItems, providerWebhooksInPrivate as callbacks } from "@sumdoor/db";
import { eq, inArray } from "drizzle-orm";

import {
  loginAs,
  type MintedUser,
  mintUser,
  openDatabase,
  OTHER_ID,
  spaceIdOf,
  userPrincipal,
} from "../../../__tests__/harness";
import { asService, rlsContextStatement } from "../../../api/roles";
import { createApp } from "../../../app";
import { createApiLogger } from "../../../logger";
import { currentInboxAddress } from "../../../services/access/read-contracts";
import { rotateInboxAddress } from "../../../services/access/write-contracts";
import { resendCallbackByEmailId } from "../../../services/connections/read-contracts";
import { appRouter } from "../../../trpc/routers/_app";
import { MAX_CALLBACK_BYTES } from "./resend-inbound";

const path = "/webhook/resend-inbound";
const key = Buffer.from("synthetic-inbound-secret");
const secret = `whsec_${key.toString("base64")}`;
const api = openDatabase();
const maintenance = openDatabase(loginAs("postgres", "postgres"));
const jobs = openDatabase(loginAs("sumdoor_jobs", "sumdoor_jobs"));
const keys = new Set<string>();
let owner: MintedUser;
let spaceId: string;
let slug: string;
let retired: string;

beforeAll(async () => {
  owner = await mintUser(`inbound-${crypto.randomUUID()}@sumdoor.localhost`);
  spaceId = await spaceIdOf(api, owner.id);
  await asService(api, "read write", async (tx) => {
    const initial = await currentInboxAddress(tx, spaceId);
    const current = await rotateInboxAddress(tx, spaceId);
    if (!initial || !current) throw new Error("Missing Inbox addresses");
    retired = initial.inboxSlug;
    slug = current.inboxSlug;
    await tx.insert(inboxBlocklist).values([
      { spaceId, senderPattern: "blocked@example.test" },
      { spaceId, senderPattern: "@refused.test" },
    ]);
  });
});

afterAll(async () => {
  try {
    await maintenance.delete(callbacks).where(inArray(callbacks.idempotencyKey, [...keys]));
    await owner?.drop();
  } finally {
    await Promise.all([api.$client.end(), jobs.$client.end(), maintenance.$client.end()]);
  }
});

function mounted(
  config: string | undefined,
  dispatchInbox: (id: string) => Promise<unknown> = async () => {},
) {
  const logs: string[] = [];
  const app = createApp({
    dispatchInbox,
    database: api,
    router: appRouter,
    env: {
      RESEND_WEBHOOK_SECRET: config,
      RESEND_RECEIVING_API_KEY: "synthetic",
      INTERNAL_API_KEY: "synthetic",
      SUMDOOR_EMAIL_LINK_SECRET: "synthetic",
      SUMDOOR_ENCRYPTION_KEY: "synthetic",
      SUPABASE_URL: "https://auth.example.test",
    },
    logger: createApiLogger({
      write(line) {
        logs.push(line);
      },
    }),
  });
  return { app, logs };
}

const configurationError = {
  sender: "resend",
  reason: "configuration",
  service: "api",
  level: 50,
  time: expect.any(String),
};

test.each([
  ["missing", undefined],
  ["blank", "   "],
  ["malformed", "whsec_bad_secret_value"],
] as const)("log one error at boot for a %s webhook secret", (_, config) => {
  const { logs } = mounted(config);
  if (config) expect(logs.join("")).not.toContain(config);
  expect(logs.map((line) => JSON.parse(line))).toEqual([configurationError]);
});

test("a valid webhook secret produces no boot error", () => {
  expect(mounted(secret).logs).toEqual([]);
});

function recordedEvent() {
  const id = crypto.randomUUID();
  const messageId = `<test:${id}@example.test>`;
  keys.add(`resend:${messageId}`);
  return {
    type: "email.received",
    created_at: "2026-10-20T10:00:01.000Z",
    data: {
      created_at: "2026-10-20T10:00:00.000Z",
      email_id: id,
      message_id: messageId,
      from: "sender@example.test",
      to: [`${slug}@inbox.sumdoor.com`],
      cc: [],
      bcc: [],
      subject: "Synthetic receipt £",
      attachments: [
        {
          id: crypto.randomUUID(),
          filename: "test.pdf",
          content_type: "application/pdf",
          content_disposition: "attachment",
          content_id: null,
        },
      ],
    },
  };
}

function signed(body: string, offset = 0) {
  const timestamp = Math.floor(Date.now() / 1000) + offset;
  const id = `msg_${crypto.randomUUID()}`;
  const mac = createHmac("sha256", key).update(`${id}.${timestamp}.${body}`).digest("base64");
  return new Headers({
    "content-type": "application/json",
    "svix-id": id,
    "svix-timestamp": String(timestamp),
    "svix-signature": `v1,${mac}`,
    "x-request-id": "private-request-header",
  });
}

async function documents() {
  return maintenance
    .select({ id: inboxItems.id })
    .from(inboxItems)
    .where(eq(inboxItems.spaceId, spaceId));
}

test("[control:INBOUND-ONCE] concurrent deliveries commit one callback for S3 and no document", async () => {
  const dispatched: string[] = [];
  const { app, logs } = mounted(secret, async (emailId) => {
    const callback = await asService(api, "read only", (db) =>
      resendCallbackByEmailId(db, emailId),
    );
    if (callback) dispatched.push(emailId);
  });
  const event = recordedEvent();
  const body = JSON.stringify(event, null, 2);
  const deliver = () => app.request(path, { method: "POST", body, headers: signed(body) });
  const responses = await Promise.all([deliver(), deliver()]);
  expect(responses.map((r) => r.status)).toEqual([200, 200]);
  expect(dispatched).toEqual([event.data.email_id]);
  expect(logs.map((line) => JSON.parse(line).reason).sort()).toEqual(["repeat", "stored"]);
  const idempotencyKey = `resend:${event.data.message_id}`;
  const rows = await asService(api, "read only", (tx) =>
    tx.select().from(callbacks).where(eq(callbacks.idempotencyKey, idempotencyKey)),
  );
  expect(rows).toEqual([
    {
      provider: "resend",
      eventType: event.type,
      payload: event,
      idempotencyKey,
      subjectRef: slug,
      receivedAt: expect.any(String),
    },
  ]);
  expect(
    await asService(api, "read only", (tx) => resendCallbackByEmailId(tx, event.data.email_id)),
  ).toMatchObject({ idempotencyKey, payload: event, subjectRef: slug });
  expect(await documents()).toEqual([]);
});

async function send(
  body: NonNullable<RequestInit["body"]>,
  headers: Headers,
  reason: string,
  status = 200,
  config = secret,
) {
  const { app, logs } = mounted(config);
  const response = await app.request(path, { method: "POST", body, headers });
  expect(response.status).toBe(status);
  expect(await response.text()).toBe("");
  expect(logs.map((line) => JSON.parse(line))).toEqual([
    ...(reason === "configuration" ? [configurationError] : []),
    {
      sender: "resend",
      reason,
      service: "api",
      level: 30,
      time: expect.any(String),
    },
  ]);
  expect(await documents()).toEqual([]);
}

async function expectUnstored(event: ReturnType<typeof recordedEvent>) {
  expect(
    await asService(api, "read only", (tx) => resendCallbackByEmailId(tx, event.data.email_id)),
  ).toBeNull();
  expect(
    await maintenance
      .select()
      .from(callbacks)
      .where(eq(callbacks.idempotencyKey, `resend:${event.data.message_id}`)),
  ).toEqual([]);
}

async function expectDelivery(fields: Record<string, unknown>, reason: "stored" | "invalid") {
  const event = recordedEvent();
  const payload = { ...event, data: { ...event.data, ...fields } };
  const body = JSON.stringify(payload);
  await send(body, signed(body), reason);
  if (reason === "invalid") return expectUnstored(event);
  const rows = await maintenance
    .select({ subjectRef: callbacks.subjectRef, payload: callbacks.payload })
    .from(callbacks)
    .where(eq(callbacks.idempotencyKey, `resend:${event.data.message_id}`));
  expect(rows).toEqual([{ subjectRef: slug, payload: JSON.parse(body) }]);
}

for (const field of ["cc", "bcc", "received_for"]) {
  for (const to of [["reader@example.test"], [], undefined]) {
    test(`store one callback for ${field} with to = ${JSON.stringify(to)}`, async () => {
      await expectDelivery({ to, [field]: [`${slug}@inbox.sumdoor.com`] }, "stored");
    });
  }
}

test("store a callback with spaces inside the recipient brackets", async () => {
  await expectDelivery({ to: [`Receipts < ${slug}@inbox.sumdoor.com >`] }, "stored");
});

test("store a callback with a null to field and one blind copy", async () => {
  await expectDelivery({ to: null, bcc: [`${slug}@inbox.sumdoor.com`] }, "stored");
});

for (const fields of [
  { cc: null, bcc: null, received_for: null, attachments: null },
  { attachments: [{ id: "receipt", content_type: null }] },
  { cc: ["undisclosed-recipients:;"] },
]) {
  test(`store a callback with ${JSON.stringify(fields)}`, async () => {
    await expectDelivery(fields, "stored");
  });
}

test("[control:INBOUND-SIGNATURE] unsigned, stale and altered requests stop before parsing or database access", async () => {
  const event = recordedEvent();
  const body = JSON.stringify(event);
  const transaction = spyOn(api, "transaction");
  try {
    for (const field of ["svix-id", "svix-timestamp", "svix-signature"]) {
      const headers = signed(body);
      headers.delete(field);
      await send(body, headers, "signature");
    }
    for (const offset of [-600, 600]) await send(body, signed(body, offset), "signature");
    const tampered = signed(body);
    tampered.set("svix-signature", `v1,${Buffer.alloc(32).toString("base64")}`);
    await send(body, tampered, "signature");
    await send(body.replace("receipt", "receipT"), signed(body), "signature");
    await send("{", signed(body), "signature");
    await send("{", signed("{"), "invalid");
    const wrongType = signed(body);
    wrongType.set("content-type", "text/plain");
    await send(body, wrongType, "media_type");
    expect(transaction).not.toHaveBeenCalled();
  } finally {
    transaction.mockRestore();
  }
  await expectUnstored(event);
});

test("[control:INBOUND-SIZE] refuse oversized lengths before reading and cancel a stream at the first excess byte", async () => {
  const event = recordedEvent();
  const body = JSON.stringify(event);
  const declared = signed(body);
  declared.set("content-length", String(MAX_CALLBACK_BYTES + 1));
  await send(body, declared, "invalid_body");
  const bytes = Buffer.from(body);
  const full = Buffer.concat([bytes, Buffer.alloc(MAX_CALLBACK_BYTES - bytes.length, 32)]);
  let cancelled = false;
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(full);
      controller.enqueue(Buffer.from(" "));
    },
    cancel() {
      cancelled = true;
    },
  });
  await send(stream, signed(full.toString() + " "), "invalid_body");
  expect(cancelled).toBe(true);
  await expectUnstored(event);
  await send(full, signed(full.toString()), "stored");
});

test("[control:INBOUND-DROP] invalid events, unknown slugs and retired addresses leave no callback", async () => {
  const event = recordedEvent();
  const { data } = event;
  const otherId = await spaceIdOf(api, OTHER_ID);
  const other = await asService(api, "read only", (tx) => currentInboxAddress(tx, otherId));
  if (!other) throw new Error("Missing second Space");
  const otherAddress = `${other.inboxSlug}@inbox.sumdoor.com`;
  for (const value of [
    `Copies: ${otherAddress};`,
    `${otherAddress}, Copy <reader@example.test>`,
    `"Copy <${otherAddress}> <reader@example.test>`,
    `"Copy" <${otherAddress}> <reader@example.test>`,
    `Copy <reader@example.test>\r\nBcc: ${otherAddress}`,
  ]) {
    await expectDelivery({ cc: [value] }, "invalid");
  }
  const fields = ["to", "cc", "bcc", "received_for"];
  for (const [index, field] of fields.entries()) {
    for (const next of fields.slice(index + 1)) {
      await expectDelivery({ to: [], [field]: data.to, [next]: [otherAddress] }, "invalid");
    }
  }
  await expectDelivery({ to: [] }, "invalid");
  for (const bad of [
    { ...event, type: "email.sent" },
    { ...event, data: { ...data, email_id: "invalid" } },
    { ...event, data: { ...data, from: "bad" } },
    { ...event, data: { ...data, to: [`${slug}@inbox.sumdoor.com.example.test`] } },
    { ...event, data: { ...data, to: [...data.to, otherAddress] } },
  ]) {
    const body = JSON.stringify(bad);
    await send(body, signed(body), "invalid");
  }
  for (const local of ["zzzzzzzzzz", retired]) {
    const body = JSON.stringify({
      ...event,
      data: { ...data, to: [`${local}@inbox.sumdoor.com`] },
    });
    await send(body, signed(body), "unknown");
  }
  await expectUnstored(event);
});

test("[control:INBOUND-RETRY] configuration, unusable sender keys and storage failures request retry without leaking details", async () => {
  const event = recordedEvent();
  const body = JSON.stringify(event);
  for (const config of ["", "  ", "whsec_%%%"]) {
    await send(body, signed(body), "configuration", 503, config);
  }
  for (const message_id of [undefined, null, 42, " ", "key\0"]) {
    const missing = JSON.stringify({ ...event, data: { ...event.data, message_id } });
    await send(missing, signed(missing), "missing_key", 503);
  }
  const transaction = spyOn(api, "transaction").mockRejectedValueOnce(new Error(body));
  try {
    await send(body, signed(body), "storage", 503);
  } finally {
    transaction.mockRestore();
  }
  await expectUnstored(event);
  await send(body, signed(body), "stored");
});

test("[control:INBOUND-BOOT] the API boots without the Fly secret and only the webhook refuses delivery", () => {
  const result = Bun.spawnSync({
    cmd: [
      process.execPath,
      "--no-env-file",
      "-e",
      `
      const { default: api } = await import("../../../index.ts");
      console.log("ready");
      const health = await api.fetch(new Request("http://localhost/health"));
      const callback = await api.fetch(new Request("http://localhost${path}", {method: "POST"}));
      console.log(health.status, callback.status);
    `,
    ],
    cwd: import.meta.dir,
    env: { DATABASE_URL: loginAs("sumdoor_api", "sumdoor_api") },
  });
  expect(result.exitCode).toBe(0);
  const lines = result.stdout.toString().trim().split("\n");
  expect(lines.at(-1)).toBe("200 503");
  const ready = lines.indexOf("ready");
  expect(ready).toBeGreaterThan(0);
  expect(lines.slice(0, ready).map((line) => JSON.parse(line))).toContainEqual(configurationError);
});

test("[control:INBOUND-BLOCK] an address or domain block keeps just one verified callback", async () => {
  for (const from of [
    "Test <BLOCKED@Example.Test>",
    "Sender@Refused.test",
    '"Support <Billing>" <blocked@example.test>',
  ]) {
    const event = recordedEvent();
    event.data.from = from;
    const body = JSON.stringify(event);
    await send(body, signed(body), "blocked");
    await send(body, signed(body), "repeat");
    const rows = await maintenance
      .select()
      .from(callbacks)
      .where(eq(callbacks.idempotencyKey, `resend:${event.data.message_id}`));
    expect(rows).toEqual([
      {
        provider: "resend",
        eventType: event.type,
        subjectRef: slug,
        payload: event,
        idempotencyKey: `resend:${event.data.message_id}`,
        receivedAt: expect.any(String),
      },
    ]);
  }
});

test("[control:INBOUND-PRIVATE] only the service can read the callback, including during key rotation", async () => {
  const event = recordedEvent();
  event.data.to.push(`<${slug.toUpperCase()}@INBOX.SUMDOOR.COM>`, "copy@example.test");
  const body = JSON.stringify(event);
  const headers = signed(body);
  headers.set("svix-signature", `v1,other ${headers.get("svix-signature")}`);
  headers.set("content-type", "application/vnd.test+json; charset=utf-8");
  await send(body, headers, "stored", 200, `whsec_bmV3, ${secret}`);
  const condition = eq(callbacks.idempotencyKey, `resend:${event.data.message_id}`);
  const denied = { cause: { code: "42501" } };
  for (const id of [owner.id, OTHER_ID]) {
    const principal = userPrincipal(id, await spaceIdOf(api, id));
    await expect(
      api.transaction(async (tx) => {
        await tx.execute(rlsContextStatement(principal));
        return tx.select().from(callbacks).where(condition);
      }),
    ).rejects.toMatchObject(denied);
  }
  await expect(jobs.select().from(callbacks).where(condition).execute()).rejects.toMatchObject(
    denied,
  );
  expect(
    await asService(api, "read only", (tx) =>
      tx.select({ subject: callbacks.subjectRef }).from(callbacks).where(condition),
    ),
  ).toEqual([{ subject: slug }]);
});

test("[control:INGEST-DISPATCH] a lost dispatch leaves the committed callback and a repeat does not dispatch", async () => {
  const event = recordedEvent();
  const body = JSON.stringify(event);
  const attempts: string[] = [];
  const { app } = mounted(secret, async (emailId) => {
    attempts.push(emailId);
    throw new Error("unavailable");
  });
  const deliver = (text: string) =>
    app.request(path, { method: "POST", body: text, headers: signed(text) });
  expect((await deliver(body)).status).toBe(503);
  expect((await deliver(body)).status).toBe(200);
  const blocked = recordedEvent();
  blocked.data.from = "blocked@example.test";
  expect((await deliver(JSON.stringify(blocked))).status).toBe(200);
  expect(attempts).toEqual([event.data.email_id]);
  const saved = await asService(api, "read only", (tx) =>
    resendCallbackByEmailId(tx, event.data.email_id),
  );
  expect(saved?.subjectRef).toBe(slug);
});

test.each([undefined, "  "])(
  "[control:INGEST-BOOT] missing or blank receiving key leaves health up and the Fly fetch unavailable (%j)",
  (value) => {
    const result = Bun.spawnSync({
      cmd: [
        process.execPath,
        "--no-env-file",
        "-e",
        `
 const {default:api}=await import("../../../index.ts");
 console.log("ready");
 const health=await api.fetch(new Request("http://localhost/health"));
 const inbound=await api.fetch(new Request("http://localhost/trpc/inbox.ingestEmail",{method:"POST",headers:{"content-type":"application/json","x-internal-key":"synthetic"},body:JSON.stringify({json:{emailId:crypto.randomUUID()}})}),{timeout(){}});
 console.log(health.status,inbound.status);
 `,
      ],
      cwd: import.meta.dir,
      env: {
        DATABASE_URL: loginAs("sumdoor_api", "sumdoor_api"),
        INTERNAL_API_KEY: "synthetic",
        RESEND_API_KEY: "outbound-only-test",
        ...(value ? { RESEND_RECEIVING_API_KEY: value } : {}),
      },
    });
    expect(result.exitCode).toBe(0);
    const output = result.stdout.toString();
    const boot = output.split("ready")[0] ?? "";
    expect(
      boot
        .split("\n")
        .filter((line) => line.includes("RESEND_RECEIVING_API_KEY"))
        .map((line) => JSON.parse(line)),
    ).toEqual([
      {
        level: 50,
        time: expect.any(String),
        service: "api",
        event: "missing_env",
        variable: "RESEND_RECEIVING_API_KEY",
      },
    ]);
    expect(output + result.stderr.toString()).not.toContain("outbound-only-test");
    expect(output.trim().split("\n").at(-1)).toBe("200 503");
  },
);

test("[control:INGEST-TIMEOUT] the real Fly procedure can wait past ten seconds and ordinary routes retain the idle timeout", async () => {
  const event = recordedEvent();
  const body = JSON.stringify(event);
  await send(body, signed(body), "stored");
  const child = Bun.spawn({
    cmd: [
      process.execPath,
      "--no-env-file",
      "-e",
      `
 const local=fetch;
 globalThis.fetch=async url=>{
 if(url.endsWith("/attachments"))return Response.json({data:[]});
 if(!url.startsWith("https://api.resend.com/emails/receiving/"))throw new Error("unexpected fetch");
 await Bun.sleep(14500);
 return Response.json({id:process.env.EMAIL_ID});
 };
 const {default:api}=await import("../../../index.ts");
 const server=Bun.serve({hostname:"127.0.0.1",port:0,idleTimeout:10,async fetch(request,server){
 const response=await api.fetch(request,{timeout(req,seconds){console.log("extend",new URL(req.url).pathname,seconds);server.timeout(req,seconds);}});
 if(new URL(request.url).pathname==="/health")await Bun.sleep(14500);
 return response;
 }});
 try{
 const [ingest,health]=await Promise.all([
 local(new URL("/trpc/inbox.ingestEmail",server.url),{method:"POST",headers:{"content-type":"application/json","x-internal-key":"synthetic"},body:JSON.stringify({json:{emailId:process.env.EMAIL_ID}})}),
 local(new URL("/health",server.url)).then(r=>r.status,()=>"timeout"),
 ]);
 console.log(ingest.status,health);
 }finally{server.stop(true);}
 process.exit(0);
 `,
    ],
    cwd: import.meta.dir,
    env: {
      DATABASE_URL: loginAs("sumdoor_api", "sumdoor_api"),
      EMAIL_ID: event.data.email_id,
      RESEND_RECEIVING_API_KEY: "test",
      SUPABASE_URL: "http://localhost",
      SUPABASE_SECRET_KEY: "test",
      INTERNAL_API_KEY: "synthetic",
    },
    stdout: "pipe",
    stderr: "pipe",
  });
  const output = await new Response(child.stdout).text();
  expect(await child.exited).toBe(0);
  expect(output.split("\n").filter((line) => line.startsWith("extend"))).toEqual([
    "extend /trpc/inbox.ingestEmail 0",
  ]);
  expect(output.trim().split("\n").at(-1)).toBe("200 timeout");
}, 25000);
