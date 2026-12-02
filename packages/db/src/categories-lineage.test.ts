import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import postgres from "postgres";

import { DATABASE_URL } from "./test/database";

let admin: postgres.Sql;
let connA: postgres.Sql;
let connB: postgres.Sql;

type SpaceOwner = { spaceId: string; userId: string };

async function seededSpace(): Promise<SpaceOwner> {
  return admin.begin(async (tx) => {
    await tx`set local role sumdoor_service`;
    const rows = await tx<{ id: string; owner_id: string }[]>`
      select id, owner_id from public.spaces order by created_at asc limit 1
    `;
    const first = rows[0];
    if (!first) {
      throw new Error("categories-lineage test requires at least one seeded Space");
    }
    return { spaceId: first.id, userId: first.owner_id };
  });
}

function postgresErrorCode(reason: unknown): string {
  if (reason instanceof postgres.PostgresError && typeof reason.code === "string") {
    return reason.code;
  }
  return "";
}

async function waitForLockOrSettle(pid: number, settled: () => boolean): Promise<boolean> {
  const deadline = Date.now() + 2000;
  while (Date.now() < deadline && !settled()) {
    const rows = await admin<{ wait_event_type: string | null }[]>`
      select wait_event_type from pg_stat_activity where pid = ${pid}
    `;
    if (rows[0]?.wait_event_type === "Lock") {
      return true;
    }
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 5);
    });
  }
  return false;
}

beforeAll(async () => {
  admin = postgres(DATABASE_URL, { max: 1, onnotice: () => {}, connect_timeout: 5 });
  connA = postgres(DATABASE_URL, { max: 1, onnotice: () => {}, connect_timeout: 5 });
  connB = postgres(DATABASE_URL, { max: 1, onnotice: () => {}, connect_timeout: 5 });
  await admin`select 1`;
});

afterAll(async () => {
  await Promise.all([
    admin?.end({ timeout: 5 }),
    connA?.end({ timeout: 5 }),
    connB?.end({ timeout: 5 }),
  ]);
});

describe("categories lineage concurrency (READ COMMITTED)", () => {
  test("concurrent opposing reparent updates never persist a 2-node cycle", async () => {
    const { spaceId, userId } = await seededSpace();
    const claims = JSON.stringify({ sub: userId, role: "authenticated" });
    const suffix = crypto.randomUUID().slice(0, 8);
    let catA = "";
    let catB = "";

    try {
      const created = await admin.begin(async (tx) => {
        await tx`select set_config('request.jwt.claims', ${claims}, true)`;
        await tx`set local role authenticated`;
        return tx<{ id: string }[]>`
          insert into public.categories (space_id, name)
          values (${spaceId}, ${`Cycle Probe A ${suffix}`}),
                 (${spaceId}, ${`Cycle Probe B ${suffix}`})
          returning id
        `;
      });
      catA = created[0]?.id ?? "";
      catB = created[1]?.id ?? "";
      expect(catA).not.toBe("");
      expect(catB).not.toBe("");

      const readyB = Promise.withResolvers<number>();
      const updatedA = Promise.withResolvers<void>();
      let bSettled = false;

      const txA = connA.begin(async (tx) => {
        try {
          const pidB = await readyB.promise;
          await tx`select set_config('request.jwt.claims', ${claims}, true)`;
          await tx`set local role authenticated`;
          await tx`update public.categories set parent_id = ${catB} where id = ${catA}`;
          updatedA.resolve();
          const blocked = await waitForLockOrSettle(pidB, () => bSettled);
          expect(blocked).toBe(true);
        } finally {
          updatedA.resolve();
        }
      });

      const txB = connB.begin(async (tx) => {
        try {
          const pidRows = await tx<{ pid: number }[]>`select pg_backend_pid() as pid`;
          const pidB = pidRows[0]?.pid ?? 0;
          await tx`select set_config('request.jwt.claims', ${claims}, true)`;
          await tx`set local role authenticated`;
          readyB.resolve(pidB);
          await updatedA.promise;
          await tx`update public.categories set parent_id = ${catA} where id = ${catB}`;
        } finally {
          readyB.resolve(0);
          bSettled = true;
        }
      });

      const results = await Promise.allSettled([txA, txB]);
      const rejected = results.filter((r): r is PromiseRejectedResult => r.status === "rejected");

      const after = await admin.begin(async (tx) => {
        await tx`select set_config('request.jwt.claims', ${claims}, true)`;
        await tx`set local role authenticated`;
        return tx<{ id: string; parent_id: string | null }[]>`
          select id, parent_id from public.categories where id in (${catA}, ${catB})
        `;
      });
      const parentOf = new Map(after.map((r) => [r.id, r.parent_id]));
      const hasCycle = parentOf.get(catA) === catB && parentOf.get(catB) === catA;

      expect(hasCycle).toBe(false);
      expect(rejected.length).toBe(1);
      expect(["23514", "40P01"]).toContain(postgresErrorCode(rejected[0]?.reason));
    } finally {
      if (catA !== "" && catB !== "") {
        await admin.begin(async (tx) => {
          await tx`select set_config('request.jwt.claims', ${claims}, true)`;
          await tx`set local role authenticated`;
          await tx`update public.categories set parent_id = null where id in (${catA}, ${catB})`;
          await tx`delete from public.categories where id in (${catA}, ${catB})`;
        });
      }
    }
  });
});
