import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";

import type { Database } from "@sumdoor/db";
import { NOTIFICATION_DEFINITIONS, requireDefinition } from "@sumdoor/notifications/registry";
import { sql } from "drizzle-orm";

import {
  asServiceRole,
  type MintedUser,
  mintUser,
  openDatabase,
  spaceIdOf,
} from "../../../__tests__/harness";
import { asService } from "../../../api/roles";
import type { Transaction } from "../../../trpc/context";
import { emitNotice, type EmitNoticeInput } from "../../emission";
import { createRecordedTransaction } from "../../jobs/context";
import { registerActivityConsumer } from "../events";
import { defaultActivityRegistry } from "../registry";

let database: Database;
let person: MintedUser;
let spaceId: string;

beforeEach(async () => {
  database = openDatabase();
  person = await mintUser(`notice-${crypto.randomUUID()}@sumdoor.localhost`);
  spaceId = await spaceIdOf(database, person.id);
});

afterEach(async () => {
  await person.drop();
  await database.$client.end();
});

const notice = (key: string): EmitNoticeInput => ({
  spaceId,
  actorKind: "system",
  door: "job",
  correlationId: "outbox",
  type: "export_completed",
  priority: 2,
  dedupKey: key,
  payload: {},
});
const write = (input: EmitNoticeInput) =>
  asService(database, "read write", (db) => emitNotice(db, input));

async function totals() {
  const [counts] = await asServiceRole(
    database,
    sql`select
    (select count(*)::int from public.activities where space_id=${spaceId} and band='notify') as notices,
    (select count(*)::int from public.notification_deliveries where space_id=${spaceId}) as deliveries,
    (select count(*)::int from public.activities where space_id=${spaceId} and band='audit' and correlation_id='outbox') as audits`,
  );
  return counts;
}

test("[control:B16B-MATRIX] the loaded Activity registry and matrix agree in both directions", () => {
  const registered = defaultActivityRegistry
    .list()
    .flatMap(({ event, activities }) =>
      activities
        .filter((a) => a.band === "notify")
        .map(({ type, priority }) => ({ event, type, priority })),
    );
  const matrix = Array.from(NOTIFICATION_DEFINITIONS.values(), ({ event, type, priority }) => ({
    event,
    type,
    priority,
  }));
  expect(registered).toHaveLength(matrix.length);
  expect(registered).toEqual(expect.arrayContaining(matrix));
});

test("[control:B16B-MISSING] an unknown definition throws before either write even when the caller catches it", async () => {
  await asService(database, "read write", async (db) => {
    await expect(emitNotice(db, { ...notice("missing"), type: "missing" })).rejects.toThrow(
      "missing notification definition",
    );
  });
  expect(await totals()).toEqual({ notices: 0, deliveries: 0, audits: 0 });
});

test("a JSON null for notification settings queues the notice with minimal email detail", async () => {
  await asServiceRole(
    database,
    sql`update public.spaces set settings='{"notifications":null}' where id=${spaceId}`,
  );
  const result = await write(notice("null-settings"));
  expect(result.written).toBe(true);
  const deliveries = await asServiceRole(
    database,
    sql`select channel, detail from public.notification_deliveries where activity_id=${result.activityId}`,
  );
  expect([...deliveries]).toEqual([{ channel: "email", detail: "minimal" }]);
});

test("[control:B16B-REPLAY] replay cannot enqueue twice or backfill a newly enabled channel", async () => {
  await asServiceRole(
    database,
    sql`update public.spaces set settings='{"notifications":{"quiet_hours":false,"email_detail":"full"}}' where id=${spaceId}`,
  );
  const first = await write(notice("one"));
  expect(first.written).toBe(true);
  await asServiceRole(
    database,
    sql`insert into public.notification_settings (space_id,type,channel,enabled) values
    (${spaceId},'export_completed','push',true)`,
  );
  expect((await write(notice("one"))).written).toBe(false);
  const second = await write(notice("two"));
  const rows = await asServiceRole(
    database,
    sql`select activity_id, channel, status, detail from public.notification_deliveries where space_id=${spaceId}`,
  );
  expect([...rows]).toHaveLength(3);
  expect([...rows]).toEqual(
    expect.arrayContaining([
      { activity_id: first.activityId, channel: "email", status: "pending", detail: "full" },
      { activity_id: second.activityId, channel: "email", status: "pending", detail: "full" },
      { activity_id: second.activityId, channel: "push", status: "pending", detail: "full" },
    ]),
  );
  await asServiceRole(
    database,
    sql`insert into public.notification_settings (space_id,type,channel,enabled)
    values (${spaceId},'export_completed','email',false)`,
  );
  await write(notice("three"));
  expect(await totals()).toEqual({ notices: 3, deliveries: 4, audits: 0 });
  await asServiceRole(
    database,
    sql`delete from public.notification_settings where space_id=${spaceId} and channel='push'`,
  );
  expect((await write(notice("four"))).written).toBe(true);
  expect(await totals()).toEqual({ notices: 4, deliveries: 4, audits: 0 });
});

test("[control:B16B-GROUP] concurrent notices elect one open leader and a claim freezes its group", async () => {
  const original = new Map(NOTIFICATION_DEFINITIONS);
  const combined = {
    ...requireDefinition("export_completed"),
    combine: { key: () => "day", wait: 10 },
  };
  const lookup = spyOn(NOTIFICATION_DEFINITIONS, "get").mockImplementation((type) =>
    type === combined.type ? combined : original.get(type),
  );
  try {
    await Promise.all(["one", "two", "three", "one"].map((k) => write(notice(k))));
    const group = await asServiceRole(
      database,
      sql`select l.id, count(f.id)::int as followers
      from public.notification_deliveries l join public.notification_deliveries f on f.combined_into_id=l.id
      where l.space_id=${spaceId} and l.status='held' and f.status='combined' and f.finished_at is not null group by l.id`,
    );
    expect([...group]).toEqual([{ id: expect.any(String), followers: 2 }]);
    await asServiceRole(
      database,
      sql`update public.notification_deliveries set status='sending' where space_id=${spaceId} and status='held'`,
    );
    await write(notice("four"));
    const next = await asServiceRole(
      database,
      sql`select status from public.notification_deliveries where space_id=${spaceId} order by status`,
    );
    expect(next.map((r) => r.status)).toEqual(["combined", "combined", "held", "sending"]);
  } finally {
    lookup.mockRestore();
  }
});

test("[control:B16B-ATOMIC] an enqueue constraint failure preserves job audit, rolls back both notices and stops dispatch until commit", async () => {
  const recorded = createRecordedTransaction<Transaction>({
    correlationId: "outbox",
    transact: (work) => asService(database, "read write", work),
  });
  const attempt = () =>
    recorded(async (_, record) => {
      record(spaceId, [
        { event: "api_key.created", keyParts: ["key"], payload: {} },
        { event: "oauth.client_authorised", keyParts: ["app"], payload: {} },
      ]);
    });
  const observed: unknown[] = [];
  const unregister = registerActivityConsumer({
    event: "api_key.created",
    id: "test.outbox",
    kind: "inline",
    run: async ({ idempotencyKey }) => {
      observed.push({ idempotencyKey, totals: await totals() });
    },
  });
  const original = new Map(NOTIFICATION_DEFINITIONS);
  const invalid = {
    ...requireDefinition("oauth_client_authorised"),
    combine: { key: () => "", wait: 0 },
  };
  const lookup = spyOn(NOTIFICATION_DEFINITIONS, "get").mockImplementation((type) =>
    type === invalid.type ? invalid : original.get(type),
  );
  try {
    try {
      await expect(attempt()).rejects.toMatchObject({ cause: { code: "23514" } });
      expect(await totals()).toEqual({ audits: 2, notices: 0, deliveries: 0 });
      expect(observed).toEqual([]);
    } finally {
      lookup.mockRestore();
    }
    await attempt();
    await attempt();
    expect(observed).toHaveLength(2);
    expect(observed[0]).toEqual({
      idempotencyKey: expect.any(String),
      totals: { audits: 2, notices: 2, deliveries: 2 },
    });
    expect(observed[1]).toEqual(observed[0]);
  } finally {
    unregister();
  }
});

test("[control:B21-NOTICE] only live events make a daily in-app notice per type", async () => {
  for (const type of ["duplicate_found", "transaction_needs_review"]) {
    const input = { ...notice("first"), priority: 3, type } as const;
    for (const origin of ["import", "relink", "first_sync", "base_currency_recompute"] as const) {
      expect((await write({ ...input, source: { origin } })).written).toBe(false);
    }
    const live = { ...input, source: { origin: "live" } } as const;
    expect((await write(live)).written).toBe(true);
    expect((await write({ ...live, dedupKey: "second" })).written).toBe(false);
  }
  expect(await totals()).toEqual({ notices: 2, deliveries: 0, audits: 0 });
});
