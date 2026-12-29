import { afterAll, beforeAll, expect, spyOn, test } from "bun:test";

import { failExport, runningExport } from "@sumdoor/db/queries/exports";
import { sql } from "drizzle-orm";
import { strFromU8, unzipSync } from "fflate";
import { z } from "zod";

import openapi from "../__snapshots__/openapi.json" with { type: "json" };
import { refusal } from "../api/errors";
import { rlsContextStatement } from "../api/roles";
import { createApp } from "../app";
import tools from "../mcp/tools.snapshot.json" with { type: "json" };
import { emit } from "../services/emission";
import { createJobDispatcher } from "../services/jobs/dispatch";
import { callInline, jobDispatcherOf } from "../services/jobs/dispatcher-of";
import { openRecomputeStores } from "../services/ledger/__tests__/recompute-commits";
import { insertRow, mintAccount } from "../services/ledger/__tests__/snapshot-fixture";
import { EXPORT_INPUT, selectExport } from "../services/ledger/export";
import { vault } from "../services/ledger/export-storage";
import { JOB_STATUS } from "../services/ledger/job-status";
import { run } from "../services/ledger/jobs/export";
import { router } from "../trpc/init";
import { appRouter } from "../trpc/routers/_app";
import {
  dataOf,
  type DoorName,
  DOORS,
  type FourDoors,
  openFourDoors,
  type Person,
  refusalOf,
} from "./four-doors";
import {
  keepPatReadLastUsed,
  openDatabase,
  OWNER_ID,
  SEED_PAT_READ,
  spaceIdOf,
  userPrincipal,
} from "./harness";

const database = openDatabase();
const stores = openRecomputeStores(2);
const admin = stores.owner;
const db = admin.$client;
const home = { homeCountry: "GB", baseCurrency: "GBP" };
const stack = z
  .object({
    SUPABASE_URL: z.url({ protocol: /^http$/, hostname: /^(?:127\.0\.0\.1|localhost)$/ }),
    SUPABASE_SECRET_KEY: z.string().min(1),
  })
  .parse(process.env);
const files = new Set<string>();
const object = (path: string, init: RequestInit = {}) =>
  fetch(new URL(`/storage/v1/object/vault/${path}`, stack.SUPABASE_URL), {
    ...init,
    headers: { apikey: stack.SUPABASE_SECRET_KEY, ...init.headers },
  });
const zipPath = (id: string) => `${spaceId}/exports/${id}.zip`;
const receiptId = crypto.randomUUID();
const importId = crypto.randomUUID();
const recomputeId = crypto.randomUUID();
const activeId = crypto.randomUUID();
const missingId = crypto.randomUUID();
const receipt = "%PDF-1.7\nSynthetic\n%%EOF\n";
const header =
  "id,effective_date,booked_date,authorized_date,account_id,account_name,display_name,raw_description,counterparty_name,amount_minor,amount,currency,original_amount_minor,original_amount,original_currency,base_amount_minor,base_amount,base_currency,fx_rate,fx_rate_date,status,kind,flow_type,category,tags,notes,splits,attachments,manual,synthetic";
let doors: FourDoors;
let owner: Person;

let spaceId: string;
let bearer: string;

let accountId: string;
let main: string;
let yen: string;
let dinar: string;
let unknown: string;
let removed: string;

async function upload(path: string, body: string, type: string) {
  files.add(path);
  const result = await object(path, { method: "POST", headers: { "content-type": type }, body });
  expect(result.ok).toBe(true);
  await result.body?.cancel();
}

beforeAll(async () => {
  doors = await openFourDoors(database);
  owner = await doors.mintPerson("export-owner", home);

  bearer = await doors.mintKey(owner, ["transactions.read", "transactions.write"]);

  spaceId = owner.spaceId;
  accountId = await mintAccount(admin, spaceId, "GBP");
  const gbp = { spaceId, accountId, currency: "GBP" };
  main = await insertRow(admin, {
    ...gbp,
    rawDescription: "=Café Needle",
    notes: '@a,"b";\tc\nline',
    amountMinor: -1234,
    baseCurrency: "GBP",
    baseAmountMinor: -1234,
    fxRate: "1.0000000000",
    fxRateDate: "2026-10-30",
    originalCurrency: "JPY",
    originalAmountMinor: -2100,
  });
  yen = await insertRow(admin, {
    spaceId,
    accountId: await mintAccount(admin, spaceId, "JPY"),
    currency: "JPY",
    bookedDate: "2026-10-29",
    status: "excluded",
    amountMinor: -567,
  });
  dinar = await insertRow(admin, {
    spaceId,
    accountId: await mintAccount(admin, spaceId, "KWD"),
    currency: "KWD",
    bookedDate: "2026-10-28",
    amountMinor: 1234,
  });
  unknown = await insertRow(admin, {
    ...gbp,
    bookedDate: "2026-10-27",
    status: "needs_review",
    amountMinor: null,
  });
  removed = await insertRow(admin, { ...gbp, removedAt: new Date().toISOString() });
  await db`update public.transactions set category_id=(select id from public.categories where slug='groceries' and space_id is null) where id=${main}`;
  await db`insert into public.transaction_splits (space_id,transaction_id,amount_minor,currency)
 values (${spaceId},${main},-34,'GBP'),(${spaceId},${main},-1200,'GBP')`;
  await db`with t as (insert into public.tags(space_id,name) values (${spaceId},'Travel') returning id)
 insert into public.transaction_tags(space_id,transaction_id,tag_id) select ${spaceId},${main},id from t`;
  for (const id of [receiptId, crypto.randomUUID()]) {
    const path = `${spaceId}/attachments/${id}.pdf`;
    await db`insert into public.attachments (id,space_id,transaction_id,kind,path) values (${id},${spaceId},${main},'receipt',${path})`;
    if (id === receiptId) await upload(path, receipt, "application/pdf");
  }
  await db`insert into public.import_batches (id,space_id,account_id,source,file_sha256,signage,status,row_count)
 values (${importId},${spaceId},${accountId},'csv',repeat('0',64),'outflow_negative','completed',42)`;
  await db`insert into public.base_currency_runs (id,space_id,from_currency,to_currency,rows_total,rows_recomputed)
 values (${recomputeId},${spaceId},'GBP','EUR',30,7)`;
  await fixture("running", activeId);
}, 15000);

afterAll(async () => {
  try {
    for (const path of files) await (await object(path, { method: "DELETE" })).body?.cancel();

    await owner?.user.drop();
  } finally {
    await doors?.close();
    await stores.close();
    await database.$client.end();
  }
});

async function fixture(status: "pending" | "running" | "failed", id = crypto.randomUUID()) {
  await db`insert into public.exports(id,space_id,kind,delimiter,status,transaction_ids)
 values (${id},${spaceId},'transactions','comma',${status},array[${main}::uuid,${removed}::uuid])`;
  return id;
}

const request = (door: DoorName, input: Record<string, unknown>, key = bearer) =>
  doors.call(door, {
    procedure: "export.transactions",
    input,
    bearer: key,
    requestId: "four-doors",
  });
const status = (door: DoorName, kind: string, id: string, key = bearer) =>
  doors.call(door, {
    procedure: "job.status",
    input: { kind, id },
    bearer: key,
    requestId: "four-doors",
  });
async function finished(door: DoorName, id: string, key = bearer) {
  const result = JOB_STATUS.parse(dataOf(await status(door, "export", id, key)));
  if (result.kind !== "export" || !result.signedUrl) throw new Error("Expected a download");
  const { signedUrl, ...job } = result;
  const url = new URL(signedUrl);
  expect(url.pathname).toBe(`/storage/v1/object/sign/vault/${zipPath(id)}`);
  const token = url.searchParams.get("token")?.split(".")[1];
  if (!token) throw new Error("Missing Storage token");
  const { exp, iat } = z
    .object({ exp: z.number(), iat: z.number() })
    .parse(JSON.parse(Buffer.from(token, "base64url").toString()));
  return { job, signedUrl, exp, iat };
}

async function start(door: DoorName, input: Record<string, unknown>, key = bearer) {
  const { jobId } = z.object({ jobId: z.uuid() }).parse(dataOf(await request(door, input, key)));
  files.add(zipPath(jobId));
  return jobId;
}
const rowsOf = (zip: ReturnType<typeof unzipSync>) =>
  JSON.parse(strFromU8(zip["transactions.json"] ?? new Uint8Array())) as unknown;

test("[control:B09-S7-ARTIFACT] each Door exports selected rows and reads all three job kinds", async () => {
  for (const door of DOORS) {
    expect(dataOf(await status(door, "import", importId))).toEqual({
      kind: "import",
      status: "completed",
      rowCount: 42,
    });
    expect(dataOf(await status(door, "recompute", recomputeId))).toEqual({
      kind: "recompute",
      from: "GBP",
      to: "EUR",
      status: "running",
      rowsTotal: 30,
      rowsRecomputed: 7,
    });
    expect(dataOf(await status(door, "export", activeId))).toMatchObject({
      status: "running",
      rowCount: null,
      signedUrl: null,
    });
    const delimiter = door === "cli" ? "tab" : door === "mcp" ? "semicolon" : "comma";
    const sep = delimiter === "comma" ? "," : delimiter === "tab" ? "\t" : ";";
    const id = await start(door, { ids: [unknown, dinar, main, yen, main], delimiter });
    const { job, signedUrl, iat, exp } = await finished(door, id);
    const [row] = await db`select created_at from public.exports where id=${id}`;
    expect(job).toEqual({
      kind: "export",
      status: "completed",
      rowCount: 4,
      expiresAt: new Date(Date.parse(String(row?.created_at)) + 604800000).toISOString(),
    });
    expect(exp - iat).toBe(86400);
    const response = await fetch(signedUrl);
    expect(response.ok).toBe(true);
    const zip = unzipSync(await response.bytes());
    const filename = `files/${receiptId}.pdf`;
    expect(Object.keys(zip).sort()).toEqual([filename, "transactions.csv", "transactions.json"]);
    expect(strFromU8(zip[filename] ?? new Uint8Array())).toBe(receipt);
    const csv = strFromU8(zip["transactions.csv"] ?? new Uint8Array());
    expect(csv.startsWith(header.replaceAll(",", sep) + "\r\n" + main)).toBe(true);
    expect(csv).toContain(`"'@a,""b"";\tc\nline"`);
    expect(csv).toContain(`'=Café Needle${sep}${sep}-1234${sep}-12.34${sep}GBP`);
    expect(csv).toContain(
      ["", "", "GBP", "", "", "", "", "", "", "", "", "needs_review"].join(sep),
    );
    expect(csv).toContain(["JPY", "", "", "", "", "", "", "", "", "excluded"].join(sep));
    expect(rowsOf(zip)).toMatchObject([
      {
        id: main,
        effective_date: "2026-10-30",
        amount_minor: -1234,
        amount: "-12.34",
        currency: "GBP",
        base_amount_minor: -1234,
        base_amount: "-12.34",
        base_currency: "GBP",
        original_amount: "-2100",
        raw_description: "=Café Needle",
        category: "Groceries",
        account_name: "Snapshot GBP",
        tags: ["Travel"],
        notes: '@a,"b";\tc\nline',
        splits: expect.arrayContaining([
          {
            amount_minor: -34,
            amount: "-0.34",
            currency: "GBP",
            category: null,
            flow_type: null,
            note: null,
          },
          {
            amount_minor: -1200,
            amount: "-12.00",
            currency: "GBP",
            category: null,
            flow_type: null,
            note: null,
          },
        ]),
        attachments: expect.arrayContaining([
          { path: filename, kind: "receipt" },
          { path: null, kind: "receipt" },
        ]),
      },
      {
        id: yen,
        status: "excluded",
        currency: "JPY",
        amount_minor: -567,
        amount: "-567",
        base_amount_minor: null,
        base_amount: null,
        base_currency: null,
        fx_rate: null,
        fx_rate_date: null,
      },
      { id: dinar, currency: "KWD", amount_minor: 1234, amount: "1.234" },
      { id: unknown, status: "needs_review", amount_minor: null, amount: null, currency: "GBP" },
    ]);
  }
}, 30000);

test("[control:B09-S7-LINK] the signed link is fresh, capped on day seven and absent at expiry", async () => {
  const id = await start("rest", { filter: { query: "Needle" } });
  const first = await finished("rest", id);
  expect(first.job.rowCount).toBe(1);
  expect(rowsOf(unzipSync(await (await fetch(first.signedUrl)).bytes()))).toMatchObject([
    { id: main },
  ]);
  await db`update public.exports set created_at=now()-interval '6 days 12 hours' where id=${id}`;
  const last = await finished("rest", id);
  expect(first.signedUrl === last.signedUrl).toBe(false);
  expect(Math.abs(last.exp - Date.parse(last.job.expiresAt) / 1000)).toBeLessThan(2);
  delete process.env.SUPABASE_SECRET_KEY;
  try {
    expect(await status("rest", "export", id)).toMatchObject({ ok: false, status: 503 });
    await db`update public.exports set created_at=now()-interval '7 days' where id=${id}`;
    expect(await status("rest", "export", id)).toEqual(await status("rest", "export", missingId));
    for (const state of ["pending", "running", "failed"] as const) {
      const stalled = await fixture(state);
      expect(dataOf(await status("rest", "export", stalled))).toMatchObject({
        status: state,
        signedUrl: null,
      });
      await db`update public.exports set created_at=now()-interval '31 minutes' where id=${stalled}`;
      expect(dataOf(await status("rest", "export", stalled))).toMatchObject({
        status: "failed",
        signedUrl: null,
      });
    }
  } finally {
    process.env.SUPABASE_SECRET_KEY = stack.SUPABASE_SECRET_KEY;
  }
});

test("invalid and empty selections return the contract refusals without a row or an Activity", async () => {
  const count =
    () => db`select (select count(*) from public.exports where space_id=${spaceId}) as jobs,
 (select count(*) from public.activities where space_id=${spaceId} and type='export_requested') as requests`;
  const before = await count();
  expect(await request("rest", { filter: { query: "no-match-72589" } })).toMatchObject({
    status: 409,
    refusal: { reason: "nothing_to_export" },
  });
  for (const input of [
    {},
    { ids: [] },
    { filter: {}, ids: [main] },
    { ids: Array.from({ length: 201 }, () => main) },
    { filter: { limit: 1 } },
  ]) {
    expect(await request("rest", input)).toMatchObject({ status: 400 });
  }
  expect(await status("rest", "wrong", missingId)).toMatchObject({ status: 400 });
  expect(await count()).toEqual(before);
});

test("[control:B09-S7-NOTICE] a committed request writes one audit and a replay cannot repeat either Activity", async () => {
  const jobId = await start("trpc", { ids: [main] }, owner.jwt);
  const payload = { jobId, kind: "transactions" };
  const expiry = (await finished("trpc", jobId)).job.expiresAt;
  const completed = { ...payload, signedUrlExpiresAt: expiry };
  const actor = {
    actorKind: "user",
    actorId: owner.user.id,
    spaceId,
    door: "trpc",
    correlationId: "four-doors",
  } as const;
  const audit = await emit(admin, actor, [
    { event: "export.requested", keyParts: [jobId], payload, undo: null },
  ]);
  const notice = await emit(
    stores.jobs,
    { spaceId, actorKind: "system", door: "job", correlationId: "another-run" },
    [{ event: "export.completed", keyParts: [jobId], payload: completed }],
  );
  expect([audit[0]?.written, notice[0]?.written]).toEqual([false, false]);
  const rows =
    await db`select type,band,priority,actor_kind,actor_id,door,payload,undo from public.activities where space_id=${spaceId} and payload->>'jobId'=${jobId} order by priority desc`;
  expect([...rows]).toEqual([
    {
      type: "export_requested",
      band: "audit",
      priority: 4,
      actor_kind: "user",
      actor_id: owner.user.id,
      door: "trpc",
      payload,
      undo: null,
    },
    {
      type: "export_completed",
      band: "notify",
      priority: 2,
      actor_kind: "system",
      actor_id: null,
      door: "job",
      payload: completed,
      undo: null,
    },
  ]);
});

test("an app without the export router has no export.build procedure", async () => {
  const app = createApp({ database, router: router({}), env: {} });
  const response = await app.request("/trpc/export.build", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ json: { exportId: activeId } }),
  });
  expect(response.status).toBe(404);
});

test("[control:B09-S7-RUN] a running job replaces an incomplete zip, skips hidden rows and stops after completion", async () => {
  const exportId = await fixture("running");
  const key = crypto.randomUUID();
  const app = createApp({
    database,
    router: appRouter,
    env: { INTERNAL_API_KEY: key, SUPABASE_URL: stack.SUPABASE_URL },
  });
  const call = (headers: Record<string, string>) =>
    app.request("/trpc/export.build", {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify({ json: { exportId } }),
    });
  expect((await call({})).status).toBe(401);
  await upload(zipPath(exportId), "interrupted", "application/zip");
  let calls = 0;
  const ctx = {
    ...stores.jobContext("run_export"),
    callApi: async (procedure: string, input: unknown) => {
      calls++;
      expect({ procedure, input }).toEqual({ procedure: "export.build", input: { exportId } });
      const response = await call({ "x-internal-key": key });
      expect(response.status).toBe(200);
      const { result } = z
        .object({ result: z.object({ data: z.object({ json: z.unknown() }) }) })
        .parse(await response.json());
      expect(result.data.json).toEqual({ rowCount: 1 });
      return result.data.json;
    },
  };
  expect(await run({ exportId }, ctx)).toEqual({ rowCount: 1 });
  expect(rowsOf(unzipSync(await (await object(zipPath(exportId))).bytes()))).toMatchObject([
    { id: main },
  ]);
  expect(await run({ exportId }, ctx)).toEqual({ rowCount: 1 });
  expect(calls).toBe(1);
});

async function exportOutcome(id: string) {
  const [row] = await db`select status,
    exists(select from storage.objects where bucket_id='vault' and name=${zipPath(id)}) as uploaded,
    exists(select from public.activities where space_id=${spaceId} and type='export_completed'
      and payload->>'jobId'=${id}) as notified
    from public.exports where id=${id}`;
  return row;
}

test("a stale pending export stays failed without a zip or a completion notice", async () => {
  const exportId = await fixture("pending");
  files.add(zipPath(exportId));
  await db`update public.exports set created_at=now()-interval '31 minutes' where id=${exportId}`;
  const read = async () => dataOf(await status("rest", "export", exportId));
  expect(await read()).toMatchObject({ status: "failed", signedUrl: null });
  let calls = 0;
  await run(
    { exportId },
    {
      ...stores.jobContext("late_export"),
      callApi: async (procedure, input) => {
        calls++;
        return callInline(database, procedure, input);
      },
    },
  );
  expect(await exportOutcome(exportId)).toEqual({
    status: "failed",
    uploaded: false,
    notified: false,
  });
  expect(calls).toBe(0);
  expect(await read()).toMatchObject({ status: "failed", signedUrl: null });
});

test("a stale running export cannot upload or complete at the deadline", async () => {
  const exportId = await fixture("running");
  files.add(zipPath(exportId));
  await run(
    { exportId },
    {
      ...stores.jobContext("expiring_export"),
      callApi: async () => {
        await db`update public.exports set created_at=now()-interval '30 minutes' where id=${exportId}`;
        await expect(callInline(database, "export.build", { exportId })).rejects.toThrow();
        return { rowCount: 1 };
      },
    },
  );
  expect(await exportOutcome(exportId)).toEqual({
    status: "failed",
    uploaded: false,
    notified: false,
  });
});

test("a cancellation can fail the export while the build transaction stays open", async () => {
  const id = await fixture("running");
  await database.transaction(async (reader) => {
    await reader.execute(sql`set local role sumdoor_service`);
    expect(await runningExport(reader, id)).toMatchObject({ id });
    await stores.jobs.transaction(async (writer) => {
      await writer.execute(sql`set local lock_timeout = '200ms'`);
      await failExport(writer, id);
    });
    expect(await runningExport(reader, id)).toBeUndefined();
  });
  expect(await exportOutcome(id)).toEqual({ status: "failed", uploaded: false, notified: false });
});

for (const method of ["GET", "POST"]) {
  test(`an aborted export.build request stops the Storage ${method} before it responds`, async () => {
    const exportId = await fixture("running");
    const key = crypto.randomUUID();
    const app = createApp({
      database,
      router: appRouter,
      env: { INTERNAL_API_KEY: key, SUPABASE_URL: stack.SUPABASE_URL },
    });
    const controller = new AbortController();
    const held = Promise.withResolvers<void>();
    let responded = false;
    const requests: string[] = [];
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(request) {
        requests.push(request.method);
        if (request.method !== method) return new Response(receipt);
        controller.abort();
        return held.promise.then(() => {
          responded = true;
          return new Response(receipt);
        });
      },
    });
    process.env.SUPABASE_URL = server.url.href;
    const timer = setTimeout(held.resolve, 1500);
    try {
      const result = await app.request("/trpc/export.build", {
        method: "POST",
        headers: { "content-type": "application/json", "x-internal-key": key },
        body: JSON.stringify({ json: { exportId } }),
        signal: controller.signal,
      });
      expect(responded).toBe(false);
      expect(requests).toEqual(method === "GET" ? ["GET"] : ["GET", "GET", "POST"]);
      expect(result.ok).toBe(false);
    } finally {
      clearTimeout(timer);
      held.resolve();
      process.env.SUPABASE_URL = stack.SUPABASE_URL;
      await server.stop(true);
    }
  });
}

test("a refused Storage signature releases the error body", async () => {
  let cancelled = false;
  const body = new ReadableStream<Uint8Array>({
    cancel() {
      cancelled = true;
    },
  });
  const storage = vault();
  if (!storage) throw new Error("Missing test Storage");
  const fetch = spyOn(globalThis, "fetch").mockResolvedValue(new Response(body, { status: 503 }));
  try {
    await expect(storage.sign(zipPath(activeId), 60)).rejects.toThrow("Export signing failed");
    expect(cancelled).toBe(true);
  } finally {
    fetch.mockRestore();
  }
});

test("[control:B09-S7-FAIL] a throw, refused upload or cancellation ends the run without a notice or retry", async () => {
  for (const reason of ["throw", "upload", "cancel"]) {
    const exportId = await fixture("pending");
    const abort = new AbortController();
    let calls = 0;
    const ctx = {
      ...stores.jobContext("run_export"),
      signal: abort.signal,
      callApi: async (procedure: string, input: unknown) => {
        calls++;
        if (reason === "cancel") {
          abort.abort();
          return { rowCount: 1 };
        }
        if (reason === "throw") throw new Error("Procedure stopped");
        process.env.SUPABASE_SECRET_KEY = "refused";
        try {
          return await callInline(database, procedure, input);
        } finally {
          process.env.SUPABASE_SECRET_KEY = stack.SUPABASE_SECRET_KEY;
        }
      },
    };
    await expect(run({ exportId }, ctx)).rejects.toThrow();
    await expect(run({ exportId }, ctx)).rejects.toThrow("Export unavailable");
    expect(calls).toBe(1);
    const [row] =
      await db`select status,row_count,completed_at from public.exports where id=${exportId}`;
    expect(row).toEqual({ status: "failed", row_count: null, completed_at: null });
    expect(
      (
        await db`select id from public.activities where space_id=${spaceId} and payload->>'jobId'=${exportId}`
      ).length,
    ).toBe(0);
  }
});

test("production refuses an unavailable route before commit and reports a lost dispatch after commit", async () => {
  const snapshot = () =>
    db`select id,status from public.exports where space_id=${spaceId} order by created_at`;
  const before = await snapshot();
  const hooks = spyOn(jobDispatcherOf(database), "triggerAfterCommit");
  try {
    const disabled = createJobDispatcher({ database, env: { NODE_ENV: "production" } });
    hooks.mockImplementation(disabled.triggerAfterCommit);
    expect(await request("rest", { ids: [main] })).toMatchObject({ status: 503 });
    expect(await snapshot()).toEqual(before);
    const sent: unknown[] = [];
    const lost = createJobDispatcher({
      database,
      env: { NODE_ENV: "production", TRIGGER_SECRET_KEY: "test" },
      triggerSender: async (id, payload, options) => {
        sent.push({ id, payload, key: options?.idempotencyKey });
        throw new Error("Dispatch failed");
      },
    });
    hooks.mockImplementation(lost.triggerAfterCommit);
    expect(await request("rest", { ids: [main] })).toMatchObject({ status: 503 });
    const after = await snapshot();
    expect(after.length).toBe(before.length + 1);
    const row = after.at(-1);
    expect(row?.status).toBe("pending");
    expect(sent).toEqual([
      {
        id: "ledger.export",
        payload: { exportId: row?.id },
        key: `ledger.export:${row?.id}:transactions`,
      },
    ]);
  } finally {
    hooks.mockRestore();
  }
});

test("a filter with 50,001 visible rows stops before creating an export", async () => {
  const rollback = new Error("discard the 50,001 row fixture");
  const attempt = admin.transaction(async (tx) => {
    const account = await mintAccount(tx, spaceId, "GBP");
    await tx.execute(sql`insert into public.transactions(space_id,account_id,booked_date,currency,amount_minor,status)
      select ${spaceId},${account},date '2026-10-30','GBP',-i,'posted' from generate_series(1,50001) i`);
    await tx.execute(rlsContextStatement(userPrincipal(owner.user.id, spaceId)));
    const count = () =>
      tx.execute(sql`select count(*) from public.exports where space_id=${spaceId}`);
    const before = await count();
    const result = await selectExport(
      tx,
      spaceId,
      EXPORT_INPUT.parse({ filter: { accountId: [account] } }),
    );
    if (result.ok) throw new Error("The oversized filter created an export");
    expect(refusal(result.refusal, "export-ceiling")).toMatchObject({
      status: 409,
      body: { reason: "selection_too_large" },
    });
    expect(await count()).toEqual(before);
    throw rollback;
  });
  await expect(attempt).rejects.toBe(rollback);
}, 120000);

test("[control:B09-S7-PERSONA] the other User sees a missing id on both Doors and cannot read the object", async () => {
  const other = await doors.mintPerson("export-other", home);
  try {
    const otherKey = await doors.mintKey(other, ["transactions.read", "transactions.write"]);
    const writeOnly = await doors.mintKey(owner, ["transactions.write"]);
    const completed = await start("rest", { ids: [main] }, writeOnly);
    expect((await finished("rest", completed)).job.rowCount).toBe(1);
    const reads = (person: Person) =>
      db.begin(async (tx) => {
        await tx`set local role authenticated`;
        await tx`select set_config('request.jwt.claims',${JSON.stringify({ sub: person.user.id, role: "authenticated" })},true)`;
        return (
          await tx`select name from storage.objects where bucket_id='vault' and name=${zipPath(completed)}`
        ).length;
      });
    expect(await reads(owner)).toBe(1);
    expect(await reads(other)).toBe(0);
    const foreign = await insertRow(admin, {
      spaceId: other.spaceId,
      accountId: await mintAccount(admin, other.spaceId, "GBP"),
      currency: "GBP",
    });
    for (const door of DOORS) {
      const missing = await request(door, { ids: [main, missingId] });
      expect(refusalOf(missing)).toMatchObject({ code: "FORBIDDEN" });
      if (door === "rest" || door === "trpc") expect(missing).toMatchObject({ status: 403 });
      expect(await request(door, { ids: [main, removed] })).toEqual(missing);
      expect(await request(door, { ids: [main, foreign] })).toEqual(missing);
      expect(await request(door, { ids: [main] }, otherKey)).toEqual(missing);
      for (const [kind, id] of [
        ["export", completed],
        ["recompute", recomputeId],
        ["import", importId],
      ] as const) {
        const absent = await status(door, kind, missingId, otherKey);
        expect(refusalOf(absent)).toMatchObject({ code: "FORBIDDEN" });
        if (door === "rest" || door === "trpc") expect(absent).toMatchObject({ status: 403 });
        expect(await status(door, kind, id, otherKey)).toEqual(absent);
      }
    }
  } finally {
    await other.user.drop();
  }
}, 15000);

test("pat-read reads the owner's job but cannot request an export", async () => {
  const restore = await keepPatReadLastUsed(database);
  const id = crypto.randomUUID();
  try {
    const seededSpace = await spaceIdOf(database, OWNER_ID);
    await db`insert into public.exports(id,space_id,kind,delimiter,status,transaction_ids)
 values (${id},${seededSpace},'transactions','comma','pending',array[${missingId}::uuid])`;
    for (const door of DOORS) {
      const refused = await request(door, { filter: {} }, SEED_PAT_READ);
      expect(refusalOf(refused)).toMatchObject({
        code: "SCOPE_REQUIRED",
        requiredScope: "transactions.write",
      });
      if (door === "rest" || door === "trpc") expect(refused).toMatchObject({ status: 403 });
      expect(dataOf(await status(door, "export", id, SEED_PAT_READ))).toMatchObject({
        kind: "export",
        status: "pending",
        signedUrl: null,
      });
    }
  } finally {
    await db`delete from public.exports where id=${id}`;
    await restore();
  }
});

test("CLI flags select ids and search text, then read the export", async () => {
  for (const selection of [
    ["--id", yen, "--id", dinar],
    ["--query", "Needle"],
  ]) {
    const result = await doors.cli(bearer, [
      "--json",
      "export",
      "transactions",
      ...selection,
      "--delimiter",
      "tab",
    ]);
    expect(result.exitCode).toBe(0);
    const { jobId } = z.object({ jobId: z.uuid() }).parse(JSON.parse(result.stdout));
    files.add(zipPath(jobId));
    const read = await doors.cli(bearer, [
      "--json",
      "job",
      "status",
      "--kind",
      "export",
      "--id",
      jobId,
    ]);
    expect(read.exitCode).toBe(0);
    const answer = JOB_STATUS.parse(JSON.parse(read.stdout));
    if (answer.kind !== "export") throw new Error("Expected an export");
    expect(answer.rowCount).toBe(selection[0] === "--id" ? 2 : 1);
  }
});

test("export filter Category ids are UUID arrays on both published schemas", () => {
  const schema = {
    properties: {
      filter: {
        properties: { categoryId: { type: "array", items: { type: "string", format: "uuid" } } },
      },
    },
  };
  expect(
    openapi.paths["/v1/transactions/export"].post.requestBody.content["application/json"].schema,
  ).toMatchObject(schema);
  expect(tools.find((tool) => tool.name === "export_transactions")?.inputSchema).toMatchObject(
    schema,
  );
});

test("[control:S4-CATEGORY] list, search and export select the same parents across all Doors", async () => {
  const other = await doors.mintPerson("category-other", home);
  const named = async (space: string) => {
    const [row] =
      await db`insert into public.categories(space_id,slug,name,flow_type_default) values (${space},'s4-market','Market','discretionary_irregular') returning id`;
    return z.guid().parse(row?.id);
  };
  try {
    const foreign = await named(other.spaceId);
    const market = await named(spaceId);
    const [row] = await db`select category_id from public.transactions where id=${main}`;
    const groceries = z.guid().parse(row?.category_id);
    const split = await insertRow(admin, {
      accountId,
      spaceId,
      currency: "GBP",
      bookedDate: "2026-10-26",
      rawDescription: "Needle Market",
      amountMinor: -200,
    });
    await db`insert into public.transaction_splits(space_id,transaction_id,category_id,amount_minor,currency)
    values (${spaceId},${split},${market},-80,'GBP'),(${spaceId},${split},${market},-120,'GBP')`;
    const read = await doors.mintKey(owner, ["transactions.read"]);
    const write = await doors.mintKey(owner, ["transactions.write"]);
    const idsOf = (value: unknown) =>
      z
        .array(z.object({ id: z.guid() }))
        .parse(value)
        .map((r) => r.id)
        .sort();
    for (const query of [undefined, "Needle"]) {
      for (const categoryId of [undefined, [market], [groceries, market], [foreign]]) {
        const filter = { ...(query ? { query } : {}), ...(categoryId ? { categoryId } : {}) };
        const expected = categoryId?.includes(foreign)
          ? []
          : categoryId?.length === 1
            ? [split]
            : categoryId || query
              ? [main, split]
              : [main, yen, dinar, unknown, split];
        for (const door of DOORS) {
          const result = dataOf(
            await doors.call(door, {
              bearer: read,
              procedure: query ? "transactions.search" : "transactions.list",
              input: filter,
            }),
          );
          const page = z
            .object({ data: z.object({ items: z.array(z.unknown()) }).optional() })
            .parse(result);
          expect(idsOf(page.data?.items ?? [])).toEqual(expected.sort());
          if (!expected.length) {
            expect(refusalOf(await request(door, { filter }, write))).toMatchObject({
              reason: "nothing_to_export",
            });
            continue;
          }
          const jobId = await start(door, { filter }, write);
          const { signedUrl } = await finished(door, jobId, read);
          const zip = unzipSync(await (await fetch(signedUrl)).bytes());
          expect(idsOf(rowsOf(zip))).toEqual(expected);
        }
      }
    }
    const cli = await doors.cli(write, [
      "export",
      "transactions",
      "--category-id",
      market,
      "--category-id",
      groceries,
      "--json",
    ]);
    expect(cli.exitCode).toBe(0);
    const { jobId } = z.object({ jobId: z.uuid() }).parse(JSON.parse(cli.stdout));
    files.add(zipPath(jobId));
    const [selection] = await db`select transaction_ids from public.exports where id=${jobId}`;
    expect(z.array(z.guid()).parse(selection?.transaction_ids).sort()).toEqual(
      [main, split].sort(),
    );
  } finally {
    await other.user.drop();
  }
}, 45000);
