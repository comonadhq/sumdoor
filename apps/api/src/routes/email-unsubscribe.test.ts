import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";

import * as Sentry from "@sentry/bun";
import type { Database } from "@sumdoor/db";
import { sql } from "drizzle-orm";

import {
  asServiceRole,
  loginAs,
  type MintedUser,
  mintUser,
  openDatabase,
  spaceIdOf,
} from "../__tests__/harness";
import { ADDRESS_CALLS_PER_WINDOW } from "../api/rate-limit";
import { asService } from "../api/roles";
import { createApp } from "../app";
import { emitNotice } from "../services/emission";
import { signSubscription } from "../services/notifications/unsubscribe";
import { appRouter } from "../trpc/routers/_app";

const secret = crypto.randomUUID();
let database: Database;
let owner: MintedUser;
let other: MintedUser;
let space: string;
let foreign: string;

beforeEach(async () => {
  database = openDatabase();
  owner = await mintUser(`owner-${crypto.randomUUID()}@sumdoor.localhost`);
  other = await mintUser(`other-${crypto.randomUUID()}@sumdoor.localhost`);
  space = await spaceIdOf(database, owner.id);
  foreign = await spaceIdOf(database, other.id);
  await asServiceRole(
    database,
    sql`insert into public.notification_settings (space_id,type,channel,enabled) values
    (${space},'export_completed','push',true),(${space},'base_currency_recomputed','email',false),(${foreign},'export_completed','email',false)`,
  );
});
afterEach(async () => {
  await owner.drop();
  await other.drop();
  await database.$client.end();
});

function route() {
  const app = createApp({
    database,
    router: appRouter,
    env: { SUMDOOR_EMAIL_LINK_SECRET: secret },
  });
  return (token: string, body?: string) =>
    app.request(
      `/email/unsubscribe?t=${token}`,
      body === undefined
        ? {}
        : {
            method: "POST",
            body,
            headers: { "content-type": "application/x-www-form-urlencoded" },
          },
    );
}
async function settings() {
  return [
    ...(await asServiceRole(
      database,
      sql`select space_id,type,channel,enabled from public.notification_settings where space_id in (${space},${foreign}) order by space_id,type,channel`,
    )),
  ];
}
async function audits() {
  return [
    ...(await asServiceRole(
      database,
      sql`select space_id,payload,door,priority,band,dedup_key,correlation_id from public.activities
    where space_id in (${space},${foreign}) and type='notification_settings_changed' order by created_at`,
    )),
  ];
}

const unsubscribe = "List-Unsubscribe=One-Click";
const undo = "action=undo";

test("excessive requests from one address stop before a signed POST changes settings", async () => {
  const app = createApp({
    database,
    router: appRouter,
    env: { SUMDOOR_EMAIL_LINK_SECRET: secret },
  });
  const path = "/email/unsubscribe";
  const token = signSubscription(secret, space, ["export_completed"]);
  const baseline = await settings();
  const headers = { "Fly-Client-IP": "203.0.113.10" };
  const clock = spyOn(Date, "now").mockReturnValue(Date.now());
  try {
    for (let n = 0; n < ADDRESS_CALLS_PER_WINDOW; n++) {
      expect((await app.request(path, { headers })).status).toBe(400);
    }
    const blocked = await app.request(`${path}?t=${token}`, {
      method: "POST",
      headers: { ...headers, "content-type": "application/x-www-form-urlencoded" },
      body: unsubscribe,
    });
    expect(blocked.status).toBe(429);
    expect(await blocked.json()).toMatchObject({ code: "RATE_LIMITED" });
    expect(Number(blocked.headers.get("retry-after"))).toBeGreaterThan(0);
    expect(
      (await app.request(`${path}?t=${token}`, { headers: { "Fly-Client-IP": "203.0.113.11" } }))
        .status,
    ).toBe(200);
  } finally {
    clock.mockRestore();
  }
  expect(await settings()).toEqual(baseline);
  expect(await audits()).toEqual([]);
});

test("one click and Undo are inert after Space erasure", async () => {
  const token = signSubscription(secret, space, ["export_completed"]);
  const request = route();
  const maintenance = openDatabase(loginAs("postgres", "postgres"));
  try {
    const removed = await maintenance.execute(
      sql`delete from public.spaces where id=${space} returning id`,
    );
    expect(removed).toHaveLength(1);
  } finally {
    await maintenance.$client.end();
  }
  const baseline = await settings();
  const capture = spyOn(Sentry, "captureException").mockImplementation(() => "event-id");
  try {
    const disable = await request(token, unsubscribe);
    const restore = await request(token, undo);
    expect([disable.status, restore.status]).toEqual([200, 200]);
    expect(capture).not.toHaveBeenCalled();
    expect(await settings()).toEqual(baseline);
    expect(await audits()).toEqual([]);
  } finally {
    capture.mockRestore();
  }
});

test("[control:B16B-UNDO] GET is inert, one click and Undo affect only the signed email cell and audit each change once", async () => {
  const token = signSubscription(secret, space, ["export_completed"]);
  const request = route();
  const baseline = await settings();
  const get = await request(token);
  expect(get.status).toBe(200);
  expect(get.headers.get("referrer-policy")).toBe("no-referrer");
  expect(await get.text()).toContain('name="action" value="undo"');
  expect(await settings()).toEqual(baseline);
  expect(await audits()).toEqual([]);
  for (let i = 0; i < 2; i++) {
    const response = await request(token, unsubscribe);
    expect(response.status).toBe(200);
    expect(response.headers.has("location")).toBe(false);
    expect(response.headers.has("set-cookie")).toBe(false);
  }
  expect(await settings()).toHaveLength(baseline.length + 1);
  expect(await settings()).toContainEqual({
    space_id: space,
    type: "export_completed",
    channel: "email",
    enabled: false,
  });
  expect((await request(token)).status).toBe(200);
  expect(await audits()).toHaveLength(1);
  for (let i = 0; i < 2; i++) expect((await request(token, undo)).status).toBe(200);
  expect(await settings()).toEqual(baseline);
  const history = await audits();
  expect(history).toHaveLength(2);
  for (const [index, row] of history.entries()) {
    expect(row).toMatchObject({
      space_id: space,
      band: "audit",
      door: "email",
      priority: 4,
      payload: { type: "export_completed", channel: "email", enabled: index === 1 },
      dedup_key: `export_completed:email:${row.correlation_id}`,
    });
  }
});

test("[control:B16B-SIGNED] reject a tampered or locked group and require an explicit action", async () => {
  const request = route();
  const baseline = await settings();
  const token = signSubscription(secret, space, ["export_completed"]);
  const locked = signSubscription(secret, space, ["export_completed", "api_key_created"]);
  for (const body of [unsubscribe, undo]) {
    for (const invalid of [token + "x", locked, token.slice(1)])
      expect((await request(invalid, body)).status).toBe(400);
  }
  for (const body of ["", "action=wrong", unsubscribe + "&" + undo])
    expect((await request(token, body)).status).toBe(400);
  expect(await settings()).toEqual(baseline);
  expect(await audits()).toEqual([]);
});

test("unsubscribe and Undo audit only effective changes for a service with email off by default", async () => {
  const type = "base_currency_recomputed";
  const token = signSubscription(secret, space, [type]);
  const request = route();
  await asServiceRole(
    database,
    sql`delete from public.notification_settings where space_id=${space} and type=${type} and channel='email'`,
  );
  const baseline = await settings();
  expect((await request(token, unsubscribe)).status).toBe(200);
  const disabled = await settings();
  expect((await request(token, undo)).status).toBe(200);
  expect(await audits()).toEqual([]);
  expect(disabled).toEqual(baseline);
  expect(await settings()).toEqual(baseline);

  await asServiceRole(
    database,
    sql`insert into public.notification_settings values (${space},${type},'email',true)`,
  );
  expect((await request(token, unsubscribe)).status).toBe(200);
  expect((await request(token, undo)).status).toBe(200);
  expect(await settings()).toEqual(baseline);
  expect(await audits()).toMatchObject([{ payload: { type, channel: "email", enabled: false } }]);
});

test("links survive the outbox sweep and Undo preserves an enabled override", async () => {
  const request = route();
  const token = signSubscription(secret, space, ["export_completed"]);
  const notice = await asService(database, "read write", (db) =>
    emitNotice(db, {
      type: "export_completed",
      spaceId: space,
      door: "job",
      actorKind: "system",
      priority: 2,
      correlationId: crypto.randomUUID(),
      dedupKey: crypto.randomUUID(),
      payload: { jobId: crypto.randomUUID() },
    }),
  );
  const maintenance = openDatabase(loginAs("postgres", "postgres"));
  try {
    const removed = await maintenance.execute(
      sql`delete from public.notification_deliveries where activity_id=${notice.activityId} and channel='email' returning id`,
    );
    expect(removed).toHaveLength(1);
  } finally {
    await maintenance.$client.end();
  }
  expect((await request(token, unsubscribe)).status).toBe(200);
  expect(await audits()).toHaveLength(1);
  await asServiceRole(
    database,
    sql`update public.notification_settings set enabled=true where space_id=${space} and type='export_completed' and channel='email'`,
  );
  const before = await settings();
  expect((await request(token, undo)).status).toBe(200);
  expect(await settings()).toEqual(before);
  expect(await audits()).toHaveLength(1);
});
