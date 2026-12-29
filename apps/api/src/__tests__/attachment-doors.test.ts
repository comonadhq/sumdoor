import { afterAll, afterEach, beforeAll, beforeEach, expect, spyOn, test } from "bun:test";

import * as queries from "@sumdoor/db/queries/attachments";
import { activities, attachments } from "@sumdoor/db/schema";
import { and, eq } from "drizzle-orm";
import superjson from "superjson";
import { z } from "zod";

import { rlsContextStatement } from "../api/roles";
import { createApp } from "../app";
import {
  gps,
  jpeg,
  lossless,
  png,
  taggedPng,
} from "../services/ledger/__tests__/attachment-fixtures";
import { receiptPdf } from "../services/ledger/__tests__/pdf-fixture";
import { checkAttachment, MAX_ATTACHMENT_BYTES } from "../services/ledger/attachment-file";
import { ATTACHMENT_RESULT } from "../services/ledger/transaction-attachments";
import { TRANSACTION_DETAIL } from "../services/ledger/transactions";
import { createCallerFactory } from "../trpc/init";
import { appRouter } from "../trpc/routers/_app";
import { dataOf, type DoorName, DOORS, type FourDoors, openFourDoors } from "./four-doors";
import {
  contextFor,
  loginAs,
  openDatabase,
  OTHER_ID,
  OWNER_ID,
  spaceIdOf,
  userPrincipal,
} from "./harness";

const stack = z
  .object({
    SUPABASE_URL: z.url({ protocol: /^http$/, hostname: /^(?:127\.0\.0\.1|localhost)$/ }),
    SUPABASE_SECRET_KEY: z.string().min(1),
  })
  .parse(process.env);
const database = openDatabase();
const admin = openDatabase(loginAs("postgres", "postgres"));
const paths = new Set<string>();
const api = async (route: string, body: object) => {
  const response = await fetch(new URL(route, stack.SUPABASE_URL), {
    method: "POST",
    headers: { apikey: stack.SUPABASE_SECRET_KEY, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!response.ok) throw new Error(`Local test auth: ${response.status}`);
  return response.json();
};
async function session(email: string) {
  const link = await api("/auth/v1/admin/generate_link", { type: "magiclink", email });
  const { hashed_token } = z.object({ hashed_token: z.string() }).parse(link);
  const result = await api("/auth/v1/verify", { type: "magiclink", token_hash: hashed_token });
  return z.object({ access_token: z.string() }).parse(result).access_token;
}

let owner: string,
  other: string,
  spaceId: string,
  otherSpace: string,
  transactionId: string,
  bearer: string;
let doors: FourDoors;
let revoke: () => Promise<unknown>;
const object = (path: string, token?: string, init?: RequestInit) =>
  fetch(new URL(`/storage/v1/object/vault/${path}`, stack.SUPABASE_URL), {
    ...init,
    headers: {
      apikey: stack.SUPABASE_SECRET_KEY,
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...init?.headers,
    },
  });
const upload = async (
  bytes: Buffer,
  path = `${spaceId}/uploads/${crypto.randomUUID()}`,
  token = owner,
) => {
  const result = await object(path, token, {
    method: "POST",
    body: new Uint8Array(bytes),
    headers: { "content-type": "application/octet-stream" },
  });
  expect(result.status).toBe(200);
  paths.add(path);
  await result.body?.cancel();
  return path;
};
const exists = async (path: string, token?: string) => {
  const result = await object(path, token);
  await result.body?.cancel();
  return result.ok;
};
const requestId = () => crypto.randomUUID();
const attachInput = (input: Record<string, unknown>) =>
  doors.call("rest", {
    procedure: "transactions.attach",
    bearer,
    input: { id: transactionId, ...input },
    requestId: requestId(),
  });
const attach = (uploadPath: string, patch: Record<string, unknown> = {}) =>
  attachInput({ uploadPath, ...patch });
const audit = () =>
  admin
    .select()
    .from(activities)
    .where(and(eq(activities.spaceId, spaceId), eq(activities.type, "transaction_updated")))
    .orderBy(activities.createdAt);
const readAll = async () => {
  const details = await Promise.all(
    DOORS.map(async (door) =>
      dataOf(
        await doors.call(door, {
          bearer,
          procedure: "transactions.get",
          input: { id: transactionId },
        }),
      ),
    ),
  );
  const first = TRANSACTION_DETAIL.parse(details[0]);
  for (const detail of details) expect(detail).toEqual(first);
  return first.attachments;
};
beforeAll(async () => {
  doors = await openFourDoors(database);
  spaceId = await spaceIdOf(database, OWNER_ID);
  otherSpace = await spaceIdOf(database, OTHER_ID);
  const [row] =
    await admin.$client`select id from public.transactions where space_id=${spaceId} and removed_at is null order by effective_date asc limit 1`;
  transactionId = z.guid().parse(row?.id);
  owner = await session("owner@sumdoor.localhost");
  other = await session("other@sumdoor.localhost");
});
beforeEach(async () => {
  const caller = createCallerFactory(appRouter)(
    contextFor(database, userPrincipal(OWNER_ID, spaceId, "aal2")),
  );
  const key = await caller.developer.apiKeys.create({
    name: "Attachment test",
    scopes: ["transactions.read", "transactions.write", "notifications.write"],
  });
  bearer = key.secret;
  revoke = () => caller.developer.apiKeys.revoke({ id: key.key.id });
});
afterEach(async () => {
  await revoke?.();
});
afterAll(async () => {
  for (const path of paths)
    await (await object(path, undefined, { method: "DELETE" })).body?.cancel();
  await doors.close();
  await admin.$client.end();
  await database.$client.end();
});

test("[control:B09-S5-VAULT] signed-in owner upload, metadata stripping, isolation, confirm before removal and four-Door read-back", async () => {
  const initial = await readAll();
  const before = (await audit()).length;
  const forbidden = `${spaceId}/attachments/${crypto.randomUUID()}.jpg`;
  const denied = await object(forbidden, owner, { method: "POST", body: new Uint8Array(jpeg) });
  await denied.body?.cancel();
  expect(denied.ok).toBe(false);
  const uploaded = await upload(gps);
  const result = ATTACHMENT_RESULT.parse(dataOf(await attach(uploaded)));
  const { attachmentId } = result;
  const path = `${spaceId}/attachments/${attachmentId}.jpg`;
  paths.add(path);
  expect(await exists(uploaded)).toBe(false);
  const stored = await object(path, owner);
  expect(stored.headers.get("content-type")).toContain("image/jpeg");
  expect(Buffer.from(await stored.arrayBuffer()).equals(jpeg)).toBe(true);
  expect(await exists(path, other)).toBe(false);
  const otherCaller = createCallerFactory(appRouter)(
    contextFor(database, userPrincipal(OTHER_ID, otherSpace)),
  );
  await expect(otherCaller.transactions.get({ id: transactionId })).rejects.toMatchObject({
    code: "FORBIDDEN",
  });
  const rows = await readAll();
  expect(rows.find((row) => row.id === attachmentId)).toMatchObject({ path, kind: "receipt" });
  expect(JSON.stringify(rows)).not.toContain("token=");
  const attached = await audit();
  expect(attached).toHaveLength(before + 1);
  expect(attached.at(-1)?.undo).toMatchObject({
    attachments: {
      door: "transactions_detach",
      remove: [{ id: attachmentId, path, kind: "receipt" }],
    },
  });
  const call = {
    procedure: "transactions.detach",
    bearer,
    input: { id: transactionId, attachmentId },
    requestId: requestId(),
  };
  const mint = await doors.call("rest", call);
  expect(mint).toMatchObject({
    status: 412,
    refusal: { code: "CONFIRM_REQUIRED", reason: expect.stringContaining("receipt") },
  });
  if (mint.ok || !mint.confirmToken) throw new Error("expected a token");
  expect(await readAll()).toEqual(rows);
  expect(await exists(path)).toBe(true);
  expect(await audit()).toEqual(attached);
  try {
    delete process.env.SUPABASE_SECRET_KEY;
    expect(await doors.call("rest", call)).toMatchObject({
      status: 503,
      refusal: { code: "SERVICE_UNAVAILABLE" },
    });
    expect(await attach(uploaded)).toMatchObject({
      status: 503,
      refusal: { code: "SERVICE_UNAVAILABLE" },
    });
    expect(await attachInput({ file: gps.toString("base64") })).toMatchObject({
      status: 503,
      refusal: { code: "SERVICE_UNAVAILABLE" },
    });
  } finally {
    process.env.SUPABASE_SECRET_KEY = stack.SUPABASE_SECRET_KEY;
  }
  expect(dataOf(await doors.call("rest", { ...call, confirmToken: mint.confirmToken }))).toEqual(
    result,
  );
  expect(await exists(path)).toBe(false);
  expect(await readAll()).toEqual(initial);
  expect(await doors.call("rest", call)).toMatchObject({
    status: 403,
    refusal: { code: "FORBIDDEN" },
  });
  const removed = await audit();
  expect(removed).toHaveLength(before + 2);
  expect(removed.at(-1)).toMatchObject({ band: "audit", undo: null });
}, 30000);

test("attach requires exactly one source before looking up a Transaction or consuming an upload", async () => {
  const initial = await readAll();
  const before = await audit();
  const uploadPath = await upload(png);
  for (const id of [transactionId, crypto.randomUUID()]) {
    for (const input of [{ id }, { id, uploadPath, file: png.toString("base64") }]) {
      for (const door of ["rest", "trpc", "mcp"] as const) {
        const answer = await doors.call(door, { procedure: "transactions.attach", bearer, input });
        expect(answer).toMatchObject({
          ok: false,
          refusal: { code: "BAD_REQUEST", reason: "provide exactly one of file and uploadPath" },
        });
        if (door !== "mcp") expect(answer).toMatchObject({ status: 400 });
      }
    }
  }
  expect(await exists(uploadPath)).toBe(true);
  expect(await readAll()).toEqual(initial);
  expect(await audit()).toEqual(before);
});

test.each(["", "   "])(
  "attach rejects a blank uploadPath (%j) before Transaction lookup",
  async (uploadPath) => {
    const input = { id: crypto.randomUUID(), uploadPath };
    for (const door of ["rest", "trpc"] as const) {
      const answer = await doors.call(door, { procedure: "transactions.attach", bearer, input });
      expect(answer).toMatchObject({
        status: 400,
        refusal: { code: "BAD_REQUEST", reason: expect.stringContaining("uploadPath:") },
      });
    }
  },
);

test("attach rejects malformed or oversized base64 without a write", async () => {
  const initial = await readAll();
  const before = await audit();
  const pdf = Buffer.from("%PDF-1.7\n%%EOF").toString("base64");
  for (const file of [
    null,
    1,
    "",
    "    ",
    pdf.slice(0, -1),
    pdf + "====",
    pdf + "!!!!",
    pdf.slice(0, -2) + "Z=",
    pdf.slice(0, 4) + "    " + pdf.slice(4),
    Buffer.alloc(MAX_ATTACHMENT_BYTES + 1).toString("base64"),
    Buffer.alloc(MAX_ATTACHMENT_BYTES + 3).toString("base64"),
  ]) {
    expect(await attachInput({ id: crypto.randomUUID(), file })).toMatchObject({
      status: 400,
      refusal: { code: "BAD_REQUEST", reason: expect.stringContaining("file:") },
    });
  }
  expect(await readAll()).toEqual(initial);
  expect(await audit()).toEqual(before);
}, 30000);

test("[control:B09-S5-REJECT] invalid files are removed, foreign and unrelated paths are untouched", async () => {
  const initial = await readAll();
  const before = await audit();
  const foreign = await upload(gps, `${otherSpace}/uploads/${crypto.randomUUID()}`, other);
  const good = await upload(png);
  const named = await upload(png, `${spaceId}/uploads/not-a-uuid.png`);
  expect(await attach(named)).toMatchObject({ status: 400, refusal: { code: "BAD_REQUEST" } });
  expect(await exists(named)).toBe(true);
  const name = good.split("/").at(-1);
  for (const path of [
    foreign,
    good.replace("/uploads/", "/attachments/"),
    `${spaceId}/uploads/../uploads/${name}`,
    good + "/extra",
    "/" + good,
    good + "/..",
    good + "%2F",
    good + "?x",
    good + "-absent",
    `${spaceId}/uploads/${crypto.randomUUID()}`,
  ]) {
    expect(await attach(path)).toMatchObject({ status: 400, refusal: { code: "BAD_REQUEST" } });
  }
  expect(await attach(good, { kind: "image" })).toMatchObject({
    status: 400,
    refusal: { code: "BAD_REQUEST" },
  });
  expect(await attach(good, { id: crypto.randomUUID() })).toMatchObject({
    status: 403,
    refusal: { code: "FORBIDDEN" },
  });
  expect(await exists(good)).toBe(true);
  expect(await exists(foreign)).toBe(true);
  const wide = Buffer.from(lossless);
  wide.writeUInt32LE(8192, 21);
  for (const bytes of [
    Buffer.from("<svg/>"),
    Buffer.from("0000ftypheic"),
    Buffer.from("unknown"),
    Buffer.from("%PDF-spoof"),
    Buffer.alloc(MAX_ATTACHMENT_BYTES + 1),
    wide,
  ]) {
    const path = await upload(bytes);
    expect(await attach(path)).toMatchObject({ status: 400, refusal: { code: "BAD_REQUEST" } });
    expect(await exists(path)).toBe(false);
    expect(await attachInput({ file: bytes.toString("base64") })).toMatchObject({
      status: 400,
      refusal: { code: "BAD_REQUEST" },
    });
  }
  expect(await readAll()).toEqual(initial);
  expect(await audit()).toEqual(before);
}, 30000);

test.each(["file", "uploadPath"])(
  "[control:B09-S5-COMPENSATE] %s creates the final object before INSERT and removes it if INSERT fails",
  async (source) => {
    const initial = await readAll();
    const before = await audit();
    const value = source === "file" ? png.toString("base64") : await upload(png);
    const original = queries.createAttachment;
    let final = "";
    let present = false;
    const insert = spyOn(queries, "createAttachment").mockImplementation(
      async (db, space, input) => {
        final = input.path;
        paths.add(final);
        present = await exists(final);
        const row = await original(db, space, input);
        await db.insert(attachments).values({
          spaceId: space,
          transactionId,
          id: input.id,
          kind: input.kind,
          path: input.path,
        });
        return row;
      },
    );
    try {
      expect(await attachInput({ [source]: value })).toMatchObject({ status: 500 });
    } finally {
      insert.mockRestore();
    }
    expect(present).toBe(true);
    expect(await exists(final)).toBe(false);
    if (source === "uploadPath") expect(await exists(value)).toBe(true);
    expect(await readAll()).toEqual(initial);
    expect(await audit()).toEqual(before);
  },
  30000,
);

test("[control:B09-S5-DELETE] authenticated DELETE sees only the owner's Attachment", async () => {
  const id = crypto.randomUUID();
  await database.transaction(async (tx) => {
    const remove = () =>
      tx.delete(attachments).where(eq(attachments.id, id)).returning({ id: attachments.id });
    await tx.execute(rlsContextStatement(userPrincipal(OWNER_ID, spaceId)));
    await tx.insert(attachments).values({
      spaceId,
      id,
      transactionId,
      kind: "receipt",
      path: `${spaceId}/attachments/${id}.jpg`,
    });
    await tx.execute(rlsContextStatement(userPrincipal(OTHER_ID, otherSpace)));
    expect(await remove()).toEqual([]);
    await tx.execute(rlsContextStatement(userPrincipal(OWNER_ID, spaceId)));
    expect(await remove()).toEqual([{ id }]);
  });
});

const removeAttachment = async (door: DoorName, attachmentId: string) =>
  dataOf(
    await doors.confirmed(door, {
      procedure: "transactions.detach",
      bearer,
      input: { id: transactionId, attachmentId },
      requestId: requestId(),
    }),
  );

test("transactions_attach stores an upright JPEG without metadata for orientation 6", async () => {
  const orientation6 = Buffer.from(
    "ffe1002245786966000049492a0008000000010012010300010000000600000000000000",
    "hex",
  );
  const input = Buffer.concat([
    jpeg.subarray(0, 2),
    orientation6,
    Buffer.from("\xff\xfe\x00\x09private", "latin1"),
    jpeg.subarray(2),
  ]);
  const uploaded = await upload(input);
  const result = ATTACHMENT_RESULT.parse(dataOf(await attach(uploaded)));
  const path = `${spaceId}/attachments/${result.attachmentId}.jpg`;
  paths.add(path);
  try {
    expect(await exists(uploaded)).toBe(false);
    expect(await readAll()).toContainEqual(
      expect.objectContaining({ id: result.attachmentId, path }),
    );
    const stored = await object(path, owner);
    expect(stored.headers.get("content-type")).toContain("image/jpeg");
    const bytes = Buffer.from(await stored.arrayBuffer());
    expect(await new Bun.Image(bytes, { autoOrient: false }).metadata()).toMatchObject({
      width: 3,
      height: 2,
    });
    expect(bytes.toString("latin1")).not.toMatch(/\xff[\xe0-\xef\xfe]/);
  } finally {
    expect(await removeAttachment("rest", result.attachmentId)).toEqual(result);
  }
});

test.each(["file", "uploadPath"])(
  "[control:B09-S5-FILES] each Door can attach via %s and confirm removal",
  async (source) => {
    const initial = await readAll();
    const pdf = await receiptPdf();
    const expectedPdf = await checkAttachment(pdf);
    if (!expectedPdf) throw new Error("missing PDF");
    const samples = {
      trpc: [gps, jpeg, "jpg", "image/jpeg"],
      rest: [lossless, lossless, "webp", "image/webp"],
      mcp: [taggedPng, png, "png", "image/png"],
      cli: [pdf, expectedPdf.bytes, "pdf", "application/pdf"],
    } as const;
    for (const door of DOORS) {
      const [bytes, expected, ext, mediaType] = samples[door];
      const kind = ext === "pdf" ? "invoice" : "statement";
      const value = source === "file" ? bytes.toString("base64") : await upload(bytes);
      const reply = dataOf(
        await doors.call(door, {
          procedure: "transactions.attach",
          bearer,
          input: { id: transactionId, [source]: value, kind },
          requestId: requestId(),
        }),
      );
      const result = ATTACHMENT_RESULT.parse(reply);
      expect(reply).toEqual(result);
      const { attachmentId } = result;
      const name = `${attachmentId}.${ext}`;
      const path = `${spaceId}/attachments/${name}`;
      paths.add(path);
      expect((await readAll()).find((file) => file.id === attachmentId)).toEqual({
        id: attachmentId,
        inboxItemId: null,
        name,
        path,
        kind,
      });
      if (source === "uploadPath") expect(await exists(value)).toBe(false);
      expect((await audit()).at(-1)).toMatchObject({
        band: "audit",
        door,
        undo: {
          attachments: { door: "transactions_detach", remove: [{ id: attachmentId, path, kind }] },
        },
      });
      const stored = await object(path, owner);
      expect(stored.headers.get("content-type")).toContain(mediaType);
      expect(Buffer.from(await stored.arrayBuffer()).equals(expected)).toBe(true);
      expect(await removeAttachment(door, attachmentId)).toEqual(result);
      expect(await exists(path)).toBe(false);
      expect(await readAll()).toEqual(initial);
    }
  },
  30000,
);

test.each(["uploadPath", "file"])(
  "tRPC superjson accepts %s: undefined with the other source",
  async (missing) => {
    const app = createApp({ database, env: {}, router: appRouter });
    const input =
      missing === "uploadPath"
        ? { id: transactionId, file: png.toString("base64"), uploadPath: undefined }
        : { id: transactionId, uploadPath: await upload(png), file: undefined };
    const response = await app.request("/trpc/transactions.attach", {
      method: "POST",
      headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json" },
      body: JSON.stringify(superjson.serialize(input)),
    });
    expect(response.status).toBe(200);
    const result = z
      .object({ result: z.object({ data: z.object({ json: ATTACHMENT_RESULT }) }) })
      .parse(await response.json()).result.data.json;
    const path = `${spaceId}/attachments/${result.attachmentId}.png`;
    paths.add(path);
    try {
      expect(result.transactionId).toBe(transactionId);
      const stored = await object(path, owner);
      expect(Buffer.from(await stored.arrayBuffer()).equals(png)).toBe(true);
      if (input.uploadPath !== undefined) expect(await exists(input.uploadPath)).toBe(false);
    } finally {
      expect(await removeAttachment("trpc", result.attachmentId)).toEqual(result);
    }
  },
);

test("all four Doors accept a 10 MiB PDF as base64", async () => {
  const pdf = await receiptPdf("Receipt", MAX_ATTACHMENT_BYTES);
  const cleaned = await checkAttachment(pdf);
  if (!cleaned) throw new Error("missing PDF");
  const file = pdf.toString("base64");
  for (const door of DOORS) {
    const result = ATTACHMENT_RESULT.parse(
      dataOf(
        await doors.call(door, {
          bearer,
          procedure: "transactions.attach",
          input: { id: transactionId, file },
          requestId: requestId(),
        }),
      ),
    );
    const path = `${spaceId}/attachments/${result.attachmentId}.pdf`;
    paths.add(path);
    const stored = await object(path, owner);
    expect(Buffer.from(await stored.arrayBuffer()).equals(cleaned.bytes)).toBe(true);
    expect(await removeAttachment(door, result.attachmentId)).toEqual(result);
  }
}, 30000);

test("[control:B09-S5-CLEANUP] upload cleanup failure preserves the committed Attachment and reports only ids", async () => {
  const initial = await readAll();
  const path = await upload(png);
  const original = globalThis.fetch;
  const errors = spyOn(console, "error").mockImplementation(() => {});
  const cleanupFailure = async (...[input, init]: Parameters<typeof fetch>) => {
    if (init?.method === "DELETE" && String(input).endsWith(`/vault/${path}`))
      return new Response(null, { status: 503 });
    return original(input, init);
  };
  const storage = spyOn(globalThis, "fetch").mockImplementation(
    Object.assign(cleanupFailure, { preconnect: original.preconnect }),
  );
  const attempt = async () => {
    try {
      return { reply: await attach(path), reports: [...errors.mock.calls] };
    } finally {
      storage.mockRestore();
      errors.mockRestore();
    }
  };
  const { reply, reports } = await attempt();
  const files = await readAll();
  const added = files.find((file) => !initial.some((before) => file.id === before.id));
  if (!added) throw new Error("missing committed Attachment");
  paths.add(added.path);
  try {
    expect(await exists(path)).toBe(true);
    expect(await exists(added.path, owner)).toBe(true);
    expect(reply).toMatchObject({ ok: true, data: { transactionId, attachmentId: added.id } });
    expect(reports).toEqual([
      [
        JSON.stringify({
          level: "error",
          event: "attachment_upload_cleanup_failed",
          spaceId,
          transactionId,
          attachmentId: added.id,
        }),
      ],
    ]);
  } finally {
    dataOf(
      await doors.confirmed("rest", {
        procedure: "transactions.detach",
        bearer,
        input: { id: transactionId, attachmentId: added.id },
        requestId: requestId(),
      }),
    );
  }
}, 30000);

test("[control:B09-S6-VAULT] undo of attach keeps the file until confirmed, rolls back on 503 and removes the object before its row", async () => {
  const initial = await readAll();
  const result = ATTACHMENT_RESULT.parse(dataOf(await attach(await upload(png))));
  const path = `${spaceId}/attachments/${result.attachmentId}.png`;
  const source = (await audit()).at(-1);
  if (!source) throw new Error("no source Activity");
  const call = {
    procedure: "activities.undo",
    bearer,
    input: { id: source.id },
    requestId: requestId(),
  };
  const ask = await doors.call("rest", call);
  if (ask.ok || !ask.confirmToken) throw new Error("missing token");
  const replay = { ...call, confirmToken: ask.confirmToken };
  try {
    delete process.env.SUPABASE_SECRET_KEY;
    for (const request of [call, replay])
      expect(await doors.call("rest", request)).toMatchObject({
        status: 503,
        refusal: { code: "SERVICE_UNAVAILABLE" },
      });
  } finally {
    process.env.SUPABASE_SECRET_KEY = stack.SUPABASE_SECRET_KEY;
  }
  expect(await exists(path)).toBe(true);
  const original = queries.deleteAttachment;
  let present = true;
  const removal = spyOn(queries, "deleteAttachment").mockImplementation(async (...args) => {
    present = await exists(path);
    return original(...args);
  });
  try {
    expect(dataOf(await doors.call("rest", replay))).toEqual({
      id: source.id,
      type: "transaction_updated",
    });
  } finally {
    removal.mockRestore();
  }
  expect(present).toBe(false);
  expect(await readAll()).toEqual(initial);
  expect(await exists(path)).toBe(false);
});
