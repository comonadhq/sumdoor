import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";

import * as Sentry from "@sentry/bun";
import { createDatabase, type Database } from "@sumdoor/db";
import { enGB } from "@sumdoor/i18n";
import { NOTIFICATION_DEFINITIONS, requireDefinition } from "@sumdoor/notifications/registry";
import { sql } from "drizzle-orm";
import { z } from "zod";

import {
  asServiceRole,
  DATABASE_URL,
  loginAs,
  type MintedUser,
  mintUser,
  openDatabase,
  serveJwks,
  spaceIdOf,
} from "../../../__tests__/harness";
import { asService } from "../../../api/roles";
import { createApp } from "../../../app";
import { appRouter } from "../../../trpc/routers/_app";
import { emitNotice } from "../../emission";
import { createGuardedExplicitContext, defaultConsoleJobLogger } from "../../jobs/context";
import { createJobDispatcher } from "../../jobs/dispatch";
import { callInline } from "../../jobs/dispatcher-of";
import { dispatch } from "../jobs";
import { send, settleAttempt } from "../send";
import * as transport from "../transport";
import { verifySubscription } from "../unsubscribe";
import { mailpitDatabase } from "./mailpit";

let database: Database;
let user: MintedUser;
let spaceId: string;
const key = crypto.randomUUID();
const env = {
  SUMDOOR_APP_URL: "https://app.example.test",
  SUMDOOR_API_URL: "https://api.example.test",
  RESEND_API_KEY: "test",
  SUMDOOR_EMAIL_LINK_SECRET: crypto.randomUUID(),
  INTERNAL_API_KEY: key,
};
const internal = { "x-internal-key": key };

beforeEach(async () => {
  database = createDatabase(DATABASE_URL, { max: 1 });
  user = await mintUser(`notice-${crypto.randomUUID()}@sumdoor.localhost`);
  spaceId = await spaceIdOf(database, user.id);
  await asServiceRole(
    database,
    sql`update public.spaces set settings='{"notifications":{"quiet_hours":false}}' where id=${spaceId}`,
  );
});
afterEach(async () => {
  await user.drop();
  await database.$client.end();
});

async function enqueue(type = "export_completed", signedUrlExpiresAt?: string) {
  const notice = await asService(database, "read write", (db) =>
    emitNotice(db, {
      spaceId,
      type,
      actorKind: "system",
      door: "job",
      correlationId: crypto.randomUUID(),
      dedupKey: crypto.randomUUID(),
      priority: 2,
      payload: {
        jobId: crypto.randomUUID(),
        ...(signedUrlExpiresAt ? { signedUrlExpiresAt } : {}),
        merchant: "Synthetic Store",
        amount: "£381.12",
      },
    }),
  );
  const [row] = await asServiceRole(
    database,
    sql`select id from public.notification_deliveries where activity_id=${notice.activityId}`,
  );
  return z.uuid().parse(row?.id);
}

async function state(id: string, db = database) {
  const [row] = await asServiceRole(
    db,
    sql`select status,attempts,reason,first_attempt_at::text as first,finished_at is not null as finished,
      sent_at is not null as sent,provider_message_id,combine_key,link_key_version
      from public.notification_deliveries where id=${id}`,
  );
  return row;
}

function routed(
  extra: transport.EmailConfig & {
    SUPABASE_JWKS_URL?: string;
    INTERNAL_API_KEY?: string | undefined;
  } = {},
) {
  const app = createApp({ database, router: appRouter, env: { ...env, ...extra } });
  return (deliveryId: string, headers: Record<string, string> = internal) =>
    app.request("/trpc/notifications.send", {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify({ json: { deliveryId } }),
    });
}

function attempt(id: string, db = database) {
  return send(id, (run) => asService(db, "read write", run), env);
}

test("Mailpit dispatch requires the same local lane and no hosted transport", () => {
  const lane = {
    DATABASE_URL: "postgresql://127.0.0.1:29922/postgres",
    SMTP_URL: "smtp://127.0.0.1:29925",
  };
  expect(mailpitDatabase(lane)).toBe(lane.DATABASE_URL);
  for (const override of [
    { RESEND_API_KEY: "configured" },
    {
      DATABASE_URL: "postgresql://example.test:29922/postgres",
      SMTP_URL: "smtp://example.test:29925",
    },
    { SMTP_URL: "smtp://example.test:29925" },
    { SMTP_URL: "smtp://127.0.0.1:29926" },
    { SMTP_URL: "https://127.0.0.1:29925" },
  ])
    expect(() => mailpitDatabase({ ...lane, ...override })).toThrow("Expected lane Mailpit");
});

test("[control:B16B-INTERNAL] only an exact key match can dispatch", async () => {
  const id = await enqueue();
  const jwks = await serveJwks();
  const transmit = spyOn(transport, "transmit").mockResolvedValue({
    status: "sent",
    providerMessageId: "unexpected",
  });
  try {
    const call = routed({ SUPABASE_JWKS_URL: jwks.jwksUrl });
    const cases: Record<string, string>[] = [
      {},
      { "x-internal-key": "" },
      { "x-internal-key": "wrong" },
      { "x-internal-key": `${key.slice(0, -1)}!` },
      { "x-internal-key": `${key.slice(0, -1)}é` },
      { Authorization: `Bearer ${await jwks.sign(user.id)}` },
    ];
    for (const headers of cases) {
      const response = await call(id, headers);
      expect(response.status).toBe(401);
      expect(await response.text()).toContain("UNAUTHORIZED");
    }
    for (const configured of ["", undefined]) {
      expect((await routed({ INTERNAL_API_KEY: configured })(id)).status).toBe(401);
    }
    expect(transmit).not.toHaveBeenCalled();
    expect(await state(id)).toMatchObject({ attempts: 0, status: "pending" });
    expect((await call(id, internal)).status).toBe(200);
    expect(transmit).toHaveBeenCalledTimes(1);
    const source = await Bun.file(new URL("../../../trpc/init.ts", import.meta.url)).text();
    expect(source.match(/\bcreate(?:Hash|Hmac)\s*\(/g)).toBeNull();
  } finally {
    transmit.mockRestore();
    await jwks.stop();
  }
});

test("[control:B16B-CLAIM] routed and inline both commit before transport, then record acceptance", async () => {
  const other = openDatabase();
  const [sender] = await database.execute(sql`select pg_backend_pid() as pid`);
  const calls: unknown[] = [];
  const transmit = spyOn(transport, "transmit").mockImplementation(async (_, input) => {
    const claim = await state(input.deliveryId, other);
    const [activity] = await other.execute(
      sql`select state,xact_start from pg_stat_activity where pid=${sender?.pid}`,
    );
    calls.push({ claim, activity });
    return { status: "sent", providerMessageId: input.deliveryId };
  });
  try {
    const id = await enqueue();
    const inline = await enqueue("oauth_client_authorised");
    expect((await routed()(id)).status).toBe(200);
    await callInline(database, "notifications.send", { deliveryId: inline });
    for (const deliveryId of [id, inline]) {
      expect(await state(deliveryId)).toMatchObject({
        status: "sent",
        sent: true,
        finished: true,
        provider_message_id: deliveryId,
        attempts: 1,
      });
    }
    expect(calls).toHaveLength(2);
    for (const observed of calls)
      expect(observed).toMatchObject({
        claim: { status: "sending", finished: false, attempts: 1, first: expect.any(String) },
        activity: { state: "idle", xact_start: null },
      });
  } finally {
    transmit.mockRestore();
    await other.$client.end();
  }
});

test("Resend gets a trimmed bearer key", async () => {
  const network = spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ id: "accepted" }));
  try {
    const result = await transport.transmit(
      { ...env, RESEND_API_KEY: "  re_test_123  " },
      {
        deliveryId: crypto.randomUUID(),
        spaceId,
        to: "notice@example.test",
        notices: [{ type: "api_key_created" }],
        detail: "minimal",
        firstAttemptAt: new Date().toISOString(),
      },
    );
    expect(result.status).toBe("sent");
    expect(network.mock.calls[0]?.[1]?.headers).toMatchObject({
      Authorization: "Bearer re_test_123",
    });
  } finally {
    network.mockRestore();
  }
});

test("a retryable email failure returns 503 without an unhandled error", async () => {
  const id = await enqueue();
  const request = routed();
  const transmit = spyOn(transport, "transmit").mockResolvedValue({
    status: "pending",
    reason: "provider_5xx",
  });
  const capture = spyOn(Sentry, "captureException").mockImplementation(() => "event-id");
  const log = spyOn(console, "error").mockImplementation(() => {});
  try {
    const response = await request(id);
    expect({
      status: response.status,
      body: await response.json(),
      unhandled: log.mock.calls.filter(([line]) => String(line).includes("unhandled_error")).length,
      reports: capture.mock.calls.length,
    }).toMatchObject({
      status: 503,
      body: { error: { json: { data: { code: "SERVICE_UNAVAILABLE", reason: "provider_5xx" } } } },
      unhandled: 0,
      reports: 0,
    });
    expect(await state(id)).toMatchObject({ status: "pending", attempts: 1, finished: false });
  } finally {
    log.mockRestore();
    capture.mockRestore();
    transmit.mockRestore();
  }
});

test("[control:B16B-RETRY] a concurrent 409 releases a frozen group and a conflicting 409 stops it", async () => {
  const id = await enqueue();
  await asServiceRole(
    database,
    sql`update public.notification_deliveries set combine_key='test' where id=${id}`,
  );
  const follower = await enqueue();
  await asServiceRole(
    database,
    sql`update public.notification_deliveries set status='combined',finished_at=now(),combined_into_id=${id} where id=${follower}`,
  );
  const network = spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(
      Response.json({ name: "concurrent_idempotent_requests" }, { status: 409 }),
    )
    .mockResolvedValueOnce(Response.json({ name: "invalid_idempotent_request" }, { status: 409 }));
  try {
    await expect(attempt(id)).rejects.toThrow("Service unavailable");
    const first = await state(id);
    expect(first).toMatchObject({
      status: "pending",
      finished: false,
      attempts: 1,
      combine_key: null,
    });
    const later = await enqueue();
    await asServiceRole(
      database,
      sql`update public.notification_deliveries set combine_key='test' where id=${later}`,
    );
    await attempt(id);
    await attempt(id);
    expect(await state(later)).toMatchObject({ status: "pending", attempts: 0 });
    expect(await state(follower)).toMatchObject({ status: "combined", attempts: 0 });
    expect(await state(id)).toMatchObject({
      status: "failed",
      reason: "idempotency_conflict",
      attempts: 2,
      first: first?.first,
      finished: true,
    });
    expect(network).toHaveBeenCalledTimes(2);
    const options = network.mock.calls.map((call) => call[1]);
    expect(options[0]?.body).toBe(options[1]?.body);
    const body = z.object({ text: z.string() }).parse(JSON.parse(String(options[0]?.body)));
    expect(body.text.match(/sheet=export/g)).toHaveLength(2);
    for (const request of options) {
      expect(new Headers(request?.headers).get("Idempotency-Key")).toBe(id);
      expect(request?.body).not.toContain("Synthetic Store");
      expect(request?.body).not.toContain("£381.12");
    }
  } finally {
    network.mockRestore();
  }
});

test("[control:B16B-ROTATED-RETRY] a retry after rotation sends identical bytes under the same delivery ID", async () => {
  const id = await enqueue();
  const dual = "2:newsecret,1:oldsecret";
  const network = spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(Response.json({ id: "accepted" }));
  try {
    expect((await routed({ SUMDOOR_EMAIL_LINK_SECRET: "1:oldsecret" })(id)).status).toBe(503);
    expect(await state(id)).toMatchObject({ status: "pending", attempts: 1, link_key_version: 1 });
    expect((await routed({ SUMDOOR_EMAIL_LINK_SECRET: dual })(id)).status).toBe(200);
    expect(network).toHaveBeenCalledTimes(2);
    const [first, retry] = network.mock.calls.map(([, request]) => request);
    expect(new Headers(first?.headers).get("Idempotency-Key")).toBe(id);
    expect(new Headers(retry?.headers).get("Idempotency-Key")).toBe(id);
    expect(retry?.body).toBe(first?.body);
    const { headers } = z
      .object({ headers: z.object({ "List-Unsubscribe": z.string() }) })
      .parse(JSON.parse(String(retry?.body)));
    const url = new URL(headers["List-Unsubscribe"].slice(1, -1));
    expect(verifySubscription(dual, url.searchParams.get("t") ?? "")).toEqual({
      v: 1,
      spaceId,
      types: ["export_completed"],
    });
    expect(await state(id)).toMatchObject({ status: "sent", attempts: 2, link_key_version: 1 });
  } finally {
    network.mockRestore();
  }
});

test("[control:B16B-RETIRED] a retry without its signing key fails before a second request", async () => {
  const id = await enqueue();
  const network = spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(Response.json({ id: "unexpected" }));
  try {
    expect((await routed({ SUMDOOR_EMAIL_LINK_SECRET: "1:oldsecret" })(id)).status).toBe(503);
    expect((await routed({ SUMDOOR_EMAIL_LINK_SECRET: "2:newsecret" })(id)).status).toBe(200);
    expect(network).toHaveBeenCalledTimes(1);
    expect(await state(id)).toMatchObject({
      status: "failed",
      reason: "provider_4xx",
      attempts: 2,
      link_key_version: 1,
    });
  } finally {
    network.mockRestore();
  }
});

test("[control:B16B-NO-PIN] security and legal notices reserve no unsubscribe version", async () => {
  const security = await enqueue("api_key_created");
  const legal = await enqueue("oauth_client_authorised");
  const original = new Map(NOTIFICATION_DEFINITIONS);
  const row = {
    ...requireDefinition("oauth_client_authorised"),
    class: "legal",
    priority: 1,
  } as const;
  const lookup = spyOn(NOTIFICATION_DEFINITIONS, "get").mockImplementation((type) =>
    type === row.type ? row : original.get(type),
  );
  const network = spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(Response.json({ id: security }))
    .mockResolvedValueOnce(Response.json({ id: legal }));
  try {
    for (const id of [security, legal]) {
      await attempt(id);
      expect(await state(id)).toMatchObject({ status: "sent", link_key_version: null });
    }
  } finally {
    network.mockRestore();
    lookup.mockRestore();
  }
});

test("[control:B16B-STALE] no send at 23 hours or after five retries", async () => {
  const stale = await enqueue();
  const exhausted = await enqueue();
  await asServiceRole(
    database,
    sql`update public.notification_deliveries set first_attempt_at=now()-interval '23 hours' where id=${stale}`,
  );
  const network = spyOn(globalThis, "fetch").mockResolvedValue(new Response(null, { status: 503 }));
  try {
    await attempt(stale);
    expect(await state(stale)).toMatchObject({
      status: "failed",
      reason: "stale",
      attempts: 0,
      finished: true,
    });
    for (let n = 0; n < 5; n++)
      await expect(attempt(exhausted)).rejects.toThrow("Service unavailable");
    await attempt(exhausted);
    await attempt(exhausted);
    expect(await state(exhausted)).toMatchObject({
      status: "failed",
      reason: "provider_5xx",
      attempts: 6,
      finished: true,
    });
    expect(network).toHaveBeenCalledTimes(6);
  } finally {
    network.mockRestore();
  }
});

test("[control:B16B-RECHECK] relevance, pause and preferences are checked again before transport", async () => {
  const id = await enqueue();
  const changed = await enqueue();
  const paused = await enqueue("api_key_created");
  const original = new Map(NOTIFICATION_DEFINITIONS);
  const row = { ...requireDefinition("export_completed"), stillRelevant: () => false };
  const lookup = spyOn(NOTIFICATION_DEFINITIONS, "get").mockImplementation((type) =>
    type === row.type ? row : original.get(type),
  );
  const network = spyOn(globalThis, "fetch").mockRejectedValue(new Error("unexpected"));
  try {
    await attempt(id);
    expect(await state(id)).toMatchObject({
      status: "skipped",
      reason: "resolved",
      finished: true,
    });
    await asServiceRole(
      database,
      sql`insert into public.notification_settings values (${spaceId},'export_completed','email',false)`,
    );
    await attempt(changed);
    expect(await state(changed)).toMatchObject({ status: "skipped", reason: "setting_off" });
    await asServiceRole(
      database,
      sql`update public.spaces set settings='{"notifications":{"email_paused":{"reason":"bounced","at":"2026-10-31T08:00:00Z"}}}' where id=${spaceId}`,
    );
    await attempt(paused);
    expect(await state(paused)).toMatchObject({ status: "skipped", reason: "paused" });
    expect(network).not.toHaveBeenCalled();
  } finally {
    lookup.mockRestore();
    network.mockRestore();
  }
});

test("[control:B16B-SLOT] an expired export never reserves the last email slot", async () => {
  const expired = await enqueue("export_completed", new Date(0).toISOString());
  const valid = await enqueue();
  await asServiceRole(
    database,
    sql`insert into public.notification_deliveries(space_id,channel,status,sent_at,finished_at)
    select ${spaceId},'email','sent',now(),now() from generate_series(1,9)`,
  );
  const transmit = spyOn(transport, "transmit").mockResolvedValue({
    status: "sent",
    providerMessageId: valid,
  });
  let commits = 0;
  try {
    await send(
      expired,
      async (run) => {
        const result = await asService(database, "read write", run);
        if (++commits === 1) await attempt(valid);
        return result;
      },
      env,
    );
    expect({ expired: await state(expired), valid: await state(valid), commits }).toMatchObject({
      expired: { status: "skipped", reason: "resolved", attempts: 0, first: null, finished: true },
      valid: { status: "sent", reason: null, attempts: 1 },
      commits: 1,
    });
    expect(transmit).toHaveBeenCalledTimes(1);
  } finally {
    transmit.mockRestore();
  }
});

test("Sentry preserves the email cap error name and only the delivery and Space IDs", async () => {
  const id = await enqueue();
  await asServiceRole(
    database,
    sql`insert into public.notification_deliveries(space_id,channel,status,sent_at,finished_at)
    select ${spaceId},'email','sent',now(),now() from generate_series(1,10)`,
  );
  const capture = spyOn(Sentry, "captureException").mockImplementation(() => "event-id");
  try {
    await attempt(id);
    expect(await state(id)).toMatchObject({ status: "skipped", reason: "cap", attempts: 0 });
    expect(capture).toHaveBeenCalledTimes(1);
    expect(capture.mock.calls[0]).toEqual([
      expect.objectContaining({
        name: "EmailDeliveryCapError",
        message: "Unhandled internal error",
      }),
      { tags: { requestId: id, spaceId } },
    ]);
  } finally {
    capture.mockRestore();
  }
});

test("[control:B16B-RACE] concurrent dispatchers claim once and reserve only one remaining slot", async () => {
  const other = openDatabase();
  const a = await enqueue();
  const b = await enqueue();
  await asServiceRole(
    database,
    sql`insert into public.notification_deliveries(space_id,channel,status,sent_at,finished_at)
    select ${spaceId},'email','sent',now(),now() from generate_series(1,9)`,
  );
  const network = spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ id: "accepted" }));
  try {
    await Promise.all([attempt(a), attempt(a, other), attempt(b, other)]);
    const states = await Promise.all([state(a), state(b)]);
    expect(states.map((s) => s?.status).sort()).toEqual(["sent", "skipped"]);
    expect(states.find((s) => s?.status === "skipped")?.reason).toBe("cap");
    expect(network).toHaveBeenCalledTimes(1);
  } finally {
    network.mockRestore();
    await other.$client.end();
  }
});

test("[control:B16B-FAIL] production copy and link secret must be available before any send", async () => {
  const missing = await enqueue();
  const unconfigured = await enqueue("api_key_created");
  const network = spyOn(globalThis, "fetch").mockRejectedValue(new Error("unexpected"));
  const log = spyOn(console, "error").mockImplementation(() => {});
  const envBefore = process.env.NODE_ENV;
  const copy = enGB.export.notice.completed;
  const body = copy.body;
  try {
    process.env.NODE_ENV = "production";
    Reflect.deleteProperty(copy, "body");
    await attempt(missing);
    expect((await routed({ SUMDOOR_EMAIL_LINK_SECRET: undefined })(unconfigured)).status).toBe(200);
    expect(log).toHaveBeenCalledWith(
      JSON.stringify({
        level: "error",
        event: "missing_env",
        variable: "SUMDOOR_EMAIL_LINK_SECRET",
      }),
    );
    for (const id of [missing, unconfigured])
      expect(await state(id)).toMatchObject({ status: "failed", finished: true });
    expect(network).not.toHaveBeenCalled();
  } finally {
    log.mockRestore();
    Reflect.set(copy, "body", body);
    if (envBefore === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = envBefore;
    network.mockRestore();
  }
});

test("[control:B16B-DISPATCH] two job callers fan out only due email leaders after commit", async () => {
  const leader = await enqueue();
  const follower = await enqueue();
  const future = await enqueue();
  const jobs = openDatabase(loginAs("sumdoor_jobs", "sumdoor_jobs"));
  const fixture = new Set([leader, follower, future]);
  await asServiceRole(
    database,
    sql`update public.notification_deliveries set status='combined',finished_at=now(),combined_into_id=${leader} where id=${follower}`,
  );
  await asServiceRole(
    database,
    sql`update public.notification_deliveries set status='held',scheduled_for=now()+interval '1 hour' where id=${future}`,
  );
  const transportCall = spyOn(transport, "transmit").mockResolvedValue({
    status: "sent",
    providerMessageId: "test",
  });
  const sent: string[] = [];
  const worker = createJobDispatcher({
    database,
    env: {},
    callApi: (procedure, input) => callInline(database, procedure, input),
  });
  const cycle = () =>
    dispatch(
      {},
      createGuardedExplicitContext({
        correlationId: crypto.randomUUID(),
        signal: new AbortController().signal,
        log: defaultConsoleJobLogger(),
        runTransaction: (work) => jobs.transaction((tx) => work(tx, () => {})),
        triggerTask: worker.dispatchNow,
        callApi: async () => {
          throw new Error("Unexpected API call from dispatch");
        },
        triggerChildrenAndWait: (children) => {
          const ours = children.filter((c) => fixture.has(c.entityId));
          for (const child of ours) {
            expect(child.payload).toEqual({ deliveryId: leader });
            sent.push(child.entityId);
          }
          return worker.triggerChildrenAndWait(ours);
        },
      }),
    );
  try {
    await Promise.all([cycle(), cycle()]);
    expect(sent).toContain(leader);
    const count = sent.length;
    await cycle();
    expect(sent).toHaveLength(count);
    expect(transportCall).toHaveBeenCalledTimes(1);
    expect(await state(leader)).toMatchObject({ status: "sent", attempts: 1 });
  } finally {
    transportCall.mockRestore();
    await jobs.$client.end();
  }
});

test("settleAttempt keeps the last acceptance and stops retrying after the sixth attempt", () => {
  const accepted = { status: "sent", providerMessageId: crypto.randomUUID() } as const;
  const pending = { status: "pending", reason: "provider_5xx" } as const;
  expect(settleAttempt({ attempt: 6, outcome: accepted })).toEqual(accepted);
  expect(settleAttempt({ attempt: 5, outcome: pending })).toEqual(pending);
  expect(settleAttempt({ attempt: 6, outcome: pending })).toEqual({
    status: "failed",
    reason: "provider_5xx",
  });
});

test("a lost claim can recover once its reservation expires without a seventh attempt", async () => {
  const recover = await enqueue();
  const exhausted = await enqueue();
  const network = spyOn(globalThis, "fetch").mockResolvedValue(Response.json({ id: "recovered" }));
  try {
    await asServiceRole(
      database,
      sql`update public.notification_deliveries
      set status='sending', attempts=case when id=${recover} then 1 else 6 end,
          first_attempt_at=now()-interval '6 minutes', scheduled_for=now()+interval '1 minute'
      where space_id=${spaceId}`,
    );
    await attempt(recover);
    expect(network).not.toHaveBeenCalled();
    await asServiceRole(
      database,
      sql`update public.notification_deliveries set scheduled_for=now() where space_id=${spaceId}`,
    );
    await attempt(recover);
    await attempt(exhausted);
    expect(await state(recover)).toMatchObject({
      status: "sent",
      attempts: 2,
      provider_message_id: "recovered",
    });
    expect(await state(exhausted)).toMatchObject({ status: "failed", attempts: 6, finished: true });
    expect(network).toHaveBeenCalledTimes(1);
  } finally {
    network.mockRestore();
  }
});
