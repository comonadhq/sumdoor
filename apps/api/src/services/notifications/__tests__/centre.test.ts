import { afterAll, beforeAll, expect, test } from "bun:test";

import { enGB, selectClientMessages } from "@sumdoor/i18n";
import { NOTIFICATION_DEFINITIONS } from "@sumdoor/notifications/registry";
import { sql } from "drizzle-orm";
import { z } from "zod";

import {
  dataOf,
  type DoorName,
  DOORS,
  type FourDoors,
  openFourDoors,
  type Person,
  refusalOf,
} from "../../../__tests__/four-doors";
import { loginAs, openDatabase } from "../../../__tests__/harness";

const database = openDatabase();
const admin = openDatabase(loginAs("postgres", "postgres"));
const home = { homeCountry: "DE", baseCurrency: "EUR" };
let doors: FourDoors;
let owner: Person;
let other: Person;
let token: string;
let read: string;
let scoped: string;
let merchants: string;
const transactionId = crypto.randomUUID();

async function notice(person: Person, type: string, group: string | null = null) {
  const id = crypto.randomUUID();
  await admin.execute(sql`insert into public.activities
    (id,space_id,user_id,type,band,priority,actor_kind,door,status,group_id,dedup_key,correlation_id,payload,created_at)
    values (${id},${person.spaceId},${person.user.id},${type},'notify',2,'system','job','unread',${group},${id},${id},
      jsonb_build_object('transactionId',${transactionId}::text,'name','Secret Name','amountMinor',991122),'2026-10-29')`);
  return id;
}

beforeAll(async () => {
  doors = await openFourDoors(database);
  owner = await doors.mintPerson("centre-owner", home);
  other = await doors.mintPerson("centre-other", home);
  token = await doors.mintKey(owner, ["notifications.read", "notifications.write"]);
  read = await doors.mintKey(owner, ["notifications.read"]);
  scoped = await doors.mintKey(owner, ["notifications.read", "transactions.read"]);
  merchants = await doors.mintKey(owner, ["notifications.read", "merchants.read"]);
  const accountId = crypto.randomUUID();
  await admin.execute(sql`insert into public.accounts (id,space_id,name,kind,classification,currency,manual,history_complete_from)
    values (${accountId},${owner.spaceId},'Travel','checking','asset','EUR',true,'2026-10-01')`);
  await admin.execute(sql`insert into public.transactions (id,space_id,account_id,currency,amount_minor,status,booked_date,raw_description,manual)
    values (${transactionId},${owner.spaceId},${accountId},'EUR',-991122,'posted','2026-10-20','Night train',true)`);
});

afterAll(async () => {
  await owner?.user.drop();
  await other?.user.drop();
  await doors?.close();
  await database.$client.end();
  await admin.$client.end();
});

function call(door: DoorName, verb: string, input: Record<string, unknown> = {}, bearer = token) {
  return doors.call(door, {
    procedure: "notifications." + verb,
    input,
    bearer,
    requestId: crypto.randomUUID(),
  });
}

const list = z.object({
  unreadCount: z.number(),
  groups: z.array(
    z.object({
      notices: z.array(
        z.object({
          activityId: z.string(),
          status: z.string(),
          copyKey: z.string(),
          detail: z.unknown().optional(),
        }),
      ),
    }),
  ),
});

test("[control:B16B-SCOPE] a mixed group filters each row before grouping and never reflects the payload", async () => {
  expect(
    refusalOf(await call("rest", "settingsUpdate", { preferences: { quiet_hours: false } }, read)),
  ).toMatchObject({ code: "SCOPE_REQUIRED" });
  const id = await notice(owner, "transaction_needs_review", "Secret Name");
  const profile = await notice(owner, "api_key_created", "Secret Name");
  const single = await notice(owner, "duplicate_found");
  const another = await notice(owner, "duplicate_found");
  const raw = dataOf(await call("rest", "list", {}, read));
  expect(JSON.stringify(raw)).not.toMatch(
    /Secret Name|Night train|991122|transactions|developer|payload/,
  );
  const result = list.parse(raw);
  const mixed = result.groups.find((g) => g.notices.some((n) => n.activityId === id));
  expect(mixed?.notices).toHaveLength(2);
  for (const alone of [single, another])
    expect(
      result.groups.find((g) => g.notices.some((n) => n.activityId === alone))?.notices,
    ).toHaveLength(1);
  const visible = dataOf(await call("rest", "list", {}, scoped));
  expect(JSON.stringify(visible)).not.toMatch(/Secret Name|991122|developer|payload/);
  const rows = list.parse(visible).groups.flatMap((g) => g.notices);
  expect(rows.find((n) => n.activityId === id)?.detail).toMatchObject({
    description: "Night train",
  });
  expect(rows.find((n) => n.activityId === profile)?.detail).toBeUndefined();
  expect(refusalOf(await call("rest", "markRead", { activityIds: [id] }, read))).toMatchObject({
    code: "SCOPE_REQUIRED",
  });
});

test("the dashboard receives every notice title, body and action", () => {
  const messages = selectClientMessages(enGB);
  for (const { copyKey } of NOTIFICATION_DEFINITIONS.values()) {
    for (const key of [copyKey.title, copyKey.body, copyKey.action])
      expect(messages).toHaveProperty(key, expect.any(String));
  }
});

test("recurring notices link to the calendar or series only with recurring.read", async () => {
  const recurring = await doors.mintKey(owner, ["notifications.read", "recurring.read"]);
  const links = new Map<string, string>();
  for (const type of ["bill_due", "invoice_due"]) links.set(await notice(owner, type), "/calendar");
  for (const type of ["series_amount_changed", "series_account_changed", "series_missed"])
    links.set(await notice(owner, type), "/recurring");
  for (const bearer of [read, recurring, owner.jwt]) {
    const result = list.parse(dataOf(await call("rest", "list", {}, bearer)));
    const rows = result.groups.flatMap((group) => group.notices);
    for (const [activityId, href] of links) {
      const row = rows.find((n) => n.activityId === activityId);
      expect(row?.activityId).toBe(activityId);
      if (bearer === read) expect(row?.detail).toBeUndefined();
      else expect(row?.detail).toMatchObject({ href });
    }
  }
});

test.each(["approved", "rejected"])(
  "merchant review %s links to Transactions only with merchants.read",
  async (outcome) => {
    const id = await notice(owner, `merchant_${outcome}`);
    const review = async (bearer: string) => {
      const result = list.parse(dataOf(await call("rest", "list", {}, bearer)));
      return result.groups.flatMap((group) => group.notices).find((row) => row.activityId === id);
    };
    const redacted = await review(read);
    expect(redacted?.activityId).toBe(id);
    expect(redacted?.detail).toBeUndefined();
    for (const bearer of [merchants, owner.jwt]) {
      expect((await review(bearer))?.detail).toEqual({
        href: "/transactions",
        actionKey: `ui.merchants.notice.${outcome}.action`,
      });
    }
  },
);

test("[control:B16B-ISOLATION] foreign and audit IDs refuse the whole batch, including for an outside Platform Admin", async () => {
  const id = await notice(owner, "export_completed");
  const foreign = await notice(other, "export_completed");
  const [audit] = await admin.execute(
    sql`select id from public.activities where space_id=${owner.spaceId} and band='audit' limit 1`,
  );
  const missing = crypto.randomUUID();
  const requestId = crypto.randomUUID();
  const mark = (activityIds: string[]) => ({
    procedure: "notifications.markRead",
    bearer: token,
    requestId,
    input: { activityIds },
  });
  const denied = await doors.call("rest", mark([foreign]));
  for (const rejected of [foreign, missing, z.uuid().parse(audit?.id)]) {
    for (const activityIds of [[rejected], [id, rejected]]) {
      const result = await doors.call("rest", mark(activityIds));
      const { exitCode } = await doors.cli(token, [
        "notifications",
        "mark-read",
        "--activity-ids",
        JSON.stringify(activityIds),
      ]);
      expect({ result, exitCode }).toMatchObject({
        result: { status: 403, refusal: { code: "FORBIDDEN" } },
        exitCode: 3,
      });
      expect(result).toEqual(denied);
      expect(refusalOf(await doors.call("cli", mark(activityIds)))).toEqual({ code: "FORBIDDEN" });
    }
  }
  for (const elevated of [false, true]) {
    if (elevated)
      await admin.execute(
        sql`insert into private.platform_admin (user_id,capabilities) values (${other.user.id},array['governance'])`,
      );
    const seen = JSON.stringify(dataOf(await call("trpc", "list", {}, other.jwt)));
    expect(seen).toContain(foreign);
    expect(seen).not.toContain(id);
    expect(refusalOf(await call("trpc", "markRead", { activityIds: [id] }, other.jwt)).code).toBe(
      "FORBIDDEN",
    );
  }
  expect(
    await admin.execute(sql`select status from public.activities where id=${id}`),
  ).toMatchObject([{ status: "unread" }]);
});

const cell = { type: "export_completed", channel: "email" };
test.each([
  { currency: "XXX", amountMinor: 100 },
  { currency: "ZZZ", amountMinor: 100 },
  { currency: "EUR", amountMinor: 1.5 },
])(
  "an invalid spend threshold %o leaves preferences, cells and audits unchanged",
  async (threshold) => {
    const stored = () =>
      admin.execute(sql`select settings,
    (select count(*)::int from public.notification_settings where space_id=${owner.spaceId}) as cells,
    (select count(*)::int from public.activities where space_id=${owner.spaceId} and band='audit') as audits
    from public.spaces where id=${owner.spaceId}`);
    const before = await stored();
    const preferences = { large_spend_threshold: threshold };
    for (const patch of [{ preferences, cells: [{ ...cell, enabled: false }] }, { preferences }]) {
      const result = await call("rest", "settingsUpdate", patch);
      expect(result).toMatchObject({ status: 400, refusal: { code: "BAD_REQUEST" } });
      if (Number.isInteger(threshold.amountMinor))
        expect(refusalOf(result).reason).toBe("unknown_currency");
      expect(await stored()).toEqual(before);
    }
  },
);

test("a valid spend threshold keeps its currency even outside the Base currency", async () => {
  for (const currency of ["GBP", "EUR"]) {
    const preferences = { large_spend_threshold: { amountMinor: 100, currency } };
    expect(dataOf(await call("rest", "settingsUpdate", { preferences }, other.jwt))).toEqual({
      changed: true,
    });
    expect(dataOf(await call("rest", "settingsGet", {}, other.jwt))).toMatchObject({ preferences });
  }
});

test("[control:B16B-LOCKS] the entire patch is checked before changing a preference or cell", async () => {
  for (const type of ["api_key_created", "import_completed", "duplicate_found"]) {
    const bad = await call("rest", "settingsUpdate", {
      cells: [
        { ...cell, enabled: false },
        { type, channel: "email", enabled: false },
      ],
      preferences: { email_detail: "full" },
    });
    expect(refusalOf(bad)).toMatchObject({ code: "BAD_REQUEST", reason: "locked" });
  }
  expect(dataOf(await call("rest", "settingsGet"))).toMatchObject({
    preferences: { email_detail: "minimal", quiet_hours: { start: "22:00", end: "07:00" } },
    cells: expect.arrayContaining([
      { ...cell, enabled: true, lock: null },
      { type: "api_key_created", channel: "email", enabled: true, lock: "locked_on" },
      { type: "import_completed", channel: "email", enabled: false, lock: "never" },
    ]),
  });
});

for (const door of DOORS)
  test(`[control:B16B-DOORS] ${door} records one change per write and reads back both resets and read status`, async () => {
    const bearer = door === "trpc" ? owner.jwt : token;
    const invoke = async (verb: string, input: Record<string, unknown> = {}) =>
      dataOf(await call(door, verb, input, bearer));
    const a = await notice(owner, "export_completed");
    const b = await notice(owner, "import_completed");
    const before = list.parse(await invoke("list"));
    expect(await invoke("markRead", { activityIds: [a, b, a] })).toEqual({ activityIds: [a, b] });
    expect(await invoke("markRead", { activityIds: [a, b] })).toEqual({ activityIds: [] });
    const after = list.parse(await invoke("list"));
    expect(after.unreadCount).toBe(before.unreadCount - 2);
    expect(
      after.groups
        .flatMap((g) => g.notices)
        .filter((n) => n.activityId === a || n.activityId === b),
    ).toMatchObject([{ status: "read" }, { status: "read" }]);
    for (const enabled of [false, null]) {
      const patch = { cells: [{ ...cell, enabled }] };
      await invoke("settingsUpdate", patch);
      await invoke("settingsUpdate", patch);
      expect(await invoke("settingsGet")).toMatchObject({
        cells: expect.arrayContaining([{ ...cell, enabled: enabled ?? true, lock: null }]),
      });
    }
    expect(
      await admin.execute(
        sql`select * from public.notification_settings where space_id=${owner.spaceId}`,
      ),
    ).toHaveLength(0);
    const audit =
      await admin.execute(sql`select type,door,actor_kind,actor_id,priority,undo,payload,dedup_key,correlation_id from public.activities
    where space_id=${owner.spaceId} and band='audit' and door=${door} and type in ('notification_marked_read','notification_settings_changed') order by created_at`);
    expect(audit).toHaveLength(3);
    for (const row of audit)
      expect(row).toMatchObject({
        door,
        actor_kind: door === "trpc" ? "user" : "agent",
        actor_id: owner.user.id,
        priority: 4,
        undo: null,
      });
    expect(audit[0]).toMatchObject({
      type: "notification_marked_read",
      payload: { activityIds: [a, b] },
      dedup_key: owner.spaceId + ":" + audit[0]?.correlation_id,
    });
    expect(audit.slice(1)).toMatchObject([
      { payload: { ...cell, enabled: false } },
      { payload: { ...cell, enabled: true } },
    ]);
  });

test("[control:B16B-SIBLINGS] concurrent updates preserve siblings and untouched preferences", async () => {
  const preferences = {
    quiet_hours: false,
    digest: { weekday: 3, hour: 9 },
    large_spend_threshold: { amountMinor: 900, currency: "EUR" },
  };
  await Promise.all([
    admin.execute(
      sql`update public.spaces set settings=jsonb_set(settings,'{sibling}','true') where id=${owner.spaceId}`,
    ),
    call("rest", "settingsUpdate", { preferences }).then(dataOf),
    call("rest", "settingsUpdate", { preferences: { email_detail: "full" } }).then(dataOf),
  ]);
  expect(dataOf(await call("rest", "settingsGet"))).toMatchObject({
    preferences: { ...preferences, email_detail: "full" },
  });
  expect(
    await admin.execute(sql`select settings from public.spaces where id=${owner.spaceId}`),
  ).toMatchObject([{ settings: { sibling: true } }]);
});

test("a reset restores the local digest day and preserves a delivery pause", async () => {
  await admin.execute(sql`update public.users set locale='en-US' where id=${owner.user.id}`);
  const pause = { reason: "bounced", at: "2026-10-31T00:00:00Z" };
  dataOf(
    await call("rest", "settingsUpdate", { preferences: { digest: { weekday: 2, hour: 11 } } }),
  );
  await admin.execute(
    sql`update public.spaces set settings=jsonb_set(settings,'{notifications,email_paused}',${JSON.stringify(pause)}::jsonb) where id=${owner.spaceId}`,
  );
  const preferences = { digest: null, large_spend_threshold: null, quiet_hours: null };
  expect(dataOf(await call("rest", "settingsUpdate", { preferences }))).toEqual({ changed: true });
  expect(dataOf(await call("rest", "settingsUpdate", { preferences }))).toEqual({ changed: false });
  const current = dataOf(await call("rest", "settingsGet"));
  expect(current).toMatchObject({
    preferences: {
      digest: { weekday: 7, hour: 8 },
      quiet_hours: { start: "22:00", end: "07:00" },
      email_paused: pause,
    },
  });
  expect(JSON.stringify(current)).not.toContain("large_spend_threshold");
  expect(
    refusalOf(await call("rest", "settingsUpdate", { preferences: { email_paused: null } })).code,
  ).toBe("BAD_REQUEST");
});

test("the export sheet link needs the transaction scope and a completed export in the same Space", async () => {
  const jobId = crypto.randomUUID();
  const id = await notice(owner, "export_completed");
  await admin.execute(sql`insert into public.exports (id,space_id,kind,status,row_count,completed_at,delimiter,transaction_ids,created_at)
    values (${jobId},${owner.spaceId},'transactions','completed',1,'2026-10-29','comma',array[${transactionId}::uuid],'2026-10-29')`);
  const add = async (person: Person) => {
    const noticeId = crypto.randomUUID();
    await admin.execute(sql`insert into public.activities(id,space_id,user_id,type,band,priority,actor_kind,door,status,dedup_key,correlation_id,payload,created_at)
    values (${noticeId},${person.spaceId},${person.user.id},'export_completed','notify',2,'system','job','unread',${noticeId},${noticeId},
    jsonb_build_object('jobId',${jobId}::text),'2026-10-29')`);
  };
  await add(owner);
  await add(other);
  for (const bearer of [read, other.jwt])
    expect(JSON.stringify(dataOf(await call("rest", "list", {}, bearer)))).not.toContain(jobId);
  const rows = list
    .parse(dataOf(await call("rest", "list", {}, scoped)))
    .groups.flatMap((group) => group.notices);
  expect(rows.find((row) => row.activityId === id)?.detail).toBeUndefined();
  expect(
    rows.some((row) =>
      JSON.stringify(row.detail ?? {}).includes("/transactions?sheet=export&id=" + jobId),
    ),
  ).toBe(true);
});
