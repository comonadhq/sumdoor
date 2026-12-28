import { afterAll, beforeAll, expect, test } from "bun:test";

import type { Db } from "@sumdoor/db/queries/db";
import { sql } from "drizzle-orm";

import {
  loginAs,
  type MintedUser,
  mintUser,
  openDatabase,
  spaceIdOf,
  userPrincipal,
} from "../../__tests__/harness";
import { asService, rlsContextStatement } from "../../api/roles";
import { currentInboxAddress } from "./read-contracts";
import { rotateInboxAddress } from "./write-contracts";

const api = openDatabase();
const jobs = openDatabase(loginAs("sumdoor_jobs", "sumdoor_jobs"));
const maintenance = openDatabase(loginAs("postgres", "postgres"));
const fixtures: MintedUser[] = [];
const fixtureSlugs = new Set<string>();
let owner: MintedUser;
let first: string;
let second: string;
let other: MintedUser;

async function makeOwner() {
  const user = await mintUser(`inbox-${crypto.randomUUID()}@sumdoor.localhost`);
  fixtures.push(user);
  const space = await spaceIdOf(api, user.id);
  const current = await asService(api, "read only", (tx) => currentInboxAddress(tx, space));
  if (!current) throw new Error("Missing fixture Space");
  fixtureSlugs.add(current.inboxSlug);
  return { user, space };
}

beforeAll(async () => {
  ({ user: owner, space: first } = await makeOwner());
  ({ user: other, space: second } = await makeOwner());
});

afterAll(async () => {
  try {
    for (const user of fixtures) await user.drop();
    for (const slug of fixtureSlugs) {
      await maintenance.execute(sql`delete from private.inbox_address_reservations
        where slug_hash = extensions.digest(${slug}::text, 'sha256')`);
    }
  } finally {
    await Promise.all([api.$client.end(), jobs.$client.end(), maintenance.$client.end()]);
  }
});

async function reserved(db: Db, slug: string) {
  const [row] = await db.execute(sql`select exists (select from private.inbox_address_reservations
    where slug_hash = extensions.digest(${slug}::text, 'sha256')) as reserved`);
  return row?.reserved;
}

async function rotate(tx: Db, spaceId: string) {
  const result = await rotateInboxAddress(tx, spaceId);
  if (!result) throw new Error("Missing rotation result");
  return result;
}

test("[control:T42-READ] only the owner can read the address through RLS", async () => {
  await api.transaction(async (tx) => {
    await tx.execute(rlsContextStatement(userPrincipal(owner.id, first)));
    expect(await currentInboxAddress(tx, second)).toBeNull();
  });
  await api.transaction(async (tx) => {
    await tx.execute(rlsContextStatement(userPrincipal(other.id, second)));
    const address = await currentInboxAddress(tx, second);
    expect(address?.inboxSlug).toMatch(/^[0-9a-hjkmnp-tv-z]{10}$/);
    expect(address?.rotatedAt).toBeNull();
    expect(await currentInboxAddress(tx, first)).toBeNull();
  });
});

test("[control:T42-DENY] the owner and jobs cannot rotate", async () => {
  await expect(
    api.transaction(async (tx) => {
      await tx.execute(rlsContextStatement(userPrincipal(owner.id, first)));
      return rotateInboxAddress(tx, first);
    }),
  ).rejects.toMatchObject({ cause: { code: "42501" } });
  await expect(jobs.transaction((tx) => rotateInboxAddress(tx, first))).rejects.toMatchObject({
    cause: { code: "42501" },
  });
});

test("an unknown Space makes no reservation", async () => {
  await asService(api, "read write", async (tx) => {
    expect(await rotateInboxAddress(tx, crypto.randomUUID())).toBeNull();
    const [writes] =
      await tx.execute(sql`select n_tup_ins::int as reservations from pg_stat_xact_user_tables
      where schemaname = 'private' and relname = 'inbox_address_reservations'`);
    expect(writes?.reservations).toBe(0);
  });
});

test("[control:T42-EVENT] rotationEvent retains only the Space and rotation time", async () => {
  const before = await asService(api, "read only", (tx) => currentInboxAddress(tx, first));
  if (!before) throw new Error("Missing initial address");
  const changes = await asService(api, "read write", async (tx) => {
    return [await rotate(tx, first), await rotate(tx, first)] as const;
  });
  const [one, two] = changes;
  for (const change of changes) {
    fixtureSlugs.add(change.inboxSlug);
    const { rotatedAt } = change.event.payload;
    expect(rotatedAt).toMatch(/\.\d{6}Z$/);
    expect(new Date(rotatedAt)).toEqual(change.rotatedAt);
    expect(change.event).toEqual({
      event: "inbox.address_rotated",
      keyParts: [first, rotatedAt],
      payload: { rotatedAt },
    });
    expect(await reserved(maintenance, change.inboxSlug)).toBe(true);
  }
  expect(await reserved(maintenance, before.inboxSlug)).toBe(true);
  expect(new Set([before.inboxSlug, one.inboxSlug, two.inboxSlug]).size).toBe(3);
  expect(two.event.payload.rotatedAt > one.event.payload.rotatedAt).toBe(true);
  await api.transaction(async (tx) => {
    await tx.execute(rlsContextStatement(userPrincipal(owner.id, first)));
    expect(await currentInboxAddress(tx, first)).toEqual({
      inboxSlug: two.inboxSlug,
      rotatedAt: two.rotatedAt,
    });
  });
});

class Rollback extends Error {}

async function waitForReservation(holder: Db, pid: number) {
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline) {
    const [blocked] = await holder.execute(sql`select from pg_locks
      where pid = ${pid} and locktype = 'transactionid' and not granted
        and pg_backend_pid() = any(pg_blocking_pids(pid))`);
    if (blocked) return;
    await Bun.sleep(5);
  }
  throw new Error("The second allocator never waited for the first transaction");
}

test.each(["commit", "rollback"] as const)(
  "[control:T42-RACE] the second allocator waits for %s of the first",
  async (outcome) => {
    const previous = await asService(api, "read only", (tx) => currentInboxAddress(tx, first));
    let candidate = "";
    let acquired = "";
    await expect(
      maintenance.transaction(async (contender) => {
        const [backend] = await contender.execute(sql`select pg_backend_pid() as pid`);
        if (typeof backend?.pid !== "number") throw new Error("Missing backend id");
        const pid = backend.pid;
        await contender.execute(
          sql`grant sumdoor_service to postgres with set true, inherit false`,
        );
        await contender.execute(sql`create temporary sequence draws`);
        await contender.execute(sql`create or replace function util.generate_inbox(size integer default 10)
        returns text language sql volatile set search_path = '' as $$
          select case nextval('pg_temp.draws')
            when 1 then current_setting('test.candidate')
            when 2 then current_setting('test.retry')
          end
        $$`);
        let pending: ReturnType<typeof rotate> | undefined;
        await asService(api, "read write", async (holder) => {
          candidate = (await rotate(holder, first)).inboxSlug;
          fixtureSlugs.add(candidate);
          await contender.execute(sql`select set_config('test.candidate', ${candidate}, true)`);
          await contender.execute(sql`set local role sumdoor_service`);
          const [draw] = await holder.execute(sql`select util.generate_inbox() as retry`);
          await contender.execute(sql`select set_config('test.retry', ${draw?.retry}, true)`);
          pending = rotate(contender, second);
          await waitForReservation(holder, pid);
          if (outcome === "rollback") throw new Rollback();
        }).catch((error: unknown) => {
          if (!(error instanceof Rollback)) throw error;
        });

        const result = await pending;
        if (!result) throw new Error("The contender did not rotate");
        acquired = result.inboxSlug;
        await contender.execute(sql`reset role`);
        const [draws] = await contender.execute(sql`select last_value::int as n from draws`);
        expect(draws?.n).toBe(outcome === "commit" ? 2 : 1);
        expect(acquired === candidate).toBe(outcome === "rollback");
        expect(await reserved(contender, acquired)).toBe(true);
        expect((await currentInboxAddress(contender, second))?.inboxSlug).toBe(acquired);
        throw new Rollback();
      }),
    ).rejects.toBeInstanceOf(Rollback);

    expect(await reserved(maintenance, candidate)).toBe(outcome === "commit");
    expect(await reserved(maintenance, acquired)).toBe(false);
    expect((await currentInboxAddress(maintenance, first))?.inboxSlug).toBe(
      outcome === "commit" ? candidate : previous?.inboxSlug,
    );
    expect((await currentInboxAddress(maintenance, second))?.inboxSlug).not.toBe(acquired);
  },
  10000,
);
