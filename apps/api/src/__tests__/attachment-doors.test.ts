import { afterAll, afterEach, beforeAll, beforeEach, expect, spyOn, test } from "bun:test";

import * as queries from "@sumdoor/db/queries/attachments";
import { activities, attachments } from "@sumdoor/db/schema";
import { and, eq } from "drizzle-orm";
import { z } from "zod";

import { rlsContextStatement } from "../api/roles";
import { gps, jpeg, lossless, png } from "../services/ledger/__tests__/attachment-fixtures";
import { MAX_ATTACHMENT_BYTES } from "../services/ledger/attachment-file";
import { ATTACHMENT_RESULT } from "../services/ledger/transaction-attachments";
import { TRANSACTION_DETAIL } from "../services/ledger/transactions";
import { createCallerFactory } from "../trpc/init";
import { appRouter } from "../trpc/routers/_app";
import { dataOf, DOORS, type FourDoors, openFourDoors } from "./four-doors";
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
const attach = (uploadPath: string, patch: Record<string, unknown> = {}) =>
  doors.call("rest", {
    procedure: "transactions.attach",
    bearer,
    input: { id: transactionId, uploadPath, ...patch },
    requestId: requestId(),
  });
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
  }
  expect(await readAll()).toEqual(initial);
  expect(await audit()).toEqual(before);
}, 30000);

test("[control:B09-S5-COMPENSATE] the final object exists at INSERT and is removed if that INSERT fails", async () => {
  const initial = await readAll();
  const before = await audit();
  const path = await upload(png);
  const original = queries.createAttachment;
  let final = "";
  let present = false;
  const insert = spyOn(queries, "createAttachment").mockImplementation(async (db, space, input) => {
    final = input.path;
    paths.add(final);
    present = await exists(final);
    const row = await original(db, space, input);
    await db
      .insert(attachments)
      .values({ spaceId: space, transactionId, id: input.id, kind: input.kind, path: input.path });
    return row;
  });
  try {
    expect(await attach(path)).toMatchObject({ status: 500 });
  } finally {
    insert.mockRestore();
  }
  expect(present).toBe(true);
  expect(await exists(final)).toBe(false);
  expect(await exists(path)).toBe(true);
  expect(await readAll()).toEqual(initial);
  expect(await audit()).toEqual(before);
}, 30000);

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

test("[control:B09-S5-FILES] each Door can attach and confirm removal", async () => {
  const initial = await readAll();
  for (const door of DOORS) {
    const pdf = door === "mcp" || door === "cli";
    const kind = pdf ? "invoice" : "statement";
    const bytes = pdf ? Buffer.from("%PDF-1.7\n% metadata\n%%EOF") : lossless;
    const uploadPath = await upload(bytes);
    const result = ATTACHMENT_RESULT.parse(
      dataOf(
        await doors.call(door, {
          procedure: "transactions.attach",
          bearer,
          input: { id: transactionId, uploadPath, kind },
          requestId: requestId(),
        }),
      ),
    );
    const { attachmentId } = result;
    const path = `${spaceId}/attachments/${attachmentId}.${pdf ? "pdf" : "webp"}`;
    paths.add(path);
    expect((await readAll()).find((file) => file.id === attachmentId)).toMatchObject({
      path,
      kind,
    });
    expect(Buffer.from(await (await object(path, owner)).arrayBuffer()).equals(bytes)).toBe(true);
    expect(
      dataOf(
        await doors.confirmed(door, {
          procedure: "transactions.detach",
          bearer,
          input: { id: transactionId, attachmentId },
          requestId: requestId(),
        }),
      ),
    ).toEqual(result);
    expect(await exists(path)).toBe(false);
    expect(await readAll()).toEqual(initial);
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
