import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import net from "node:net";
import { sql } from "drizzle-orm";
import type postgres from "postgres";
import { createDatabase, type Database } from "./client";
import { withReconnect } from "./retry";
import { connect, DATABASE_URL } from "./test/database";

let observer: postgres.Sql;

beforeAll(async () => {
  observer = await connect();
});

afterAll(async () => {
  await observer.end({ timeout: 1 });
});

function urlNamed(applicationName: string): string {
  const url = new URL(DATABASE_URL);
  url.searchParams.set("application_name", applicationName);
  return url.toString();
}

async function terminateDuringSleep(applicationName: string, times: number): Promise<void> {
  const ended = new Set<number>();
  const deadline = performance.now() + 3000;
  while (ended.size < times) {
    if (performance.now() > deadline) throw new Error(`no backend named ${applicationName} sleeps`);
    const rows = await observer<{ pid: number }[]>`
      select pid from pg_stat_activity
      where application_name = ${applicationName} and state = 'active' and query like '%pg_sleep%'`;
    const live = rows.find((row) => !ended.has(row.pid));
    if (live === undefined) {
      await Bun.sleep(5);
      continue;
    }
    await observer`select pg_terminate_backend(${live.pid})`;
    ended.add(live.pid);
  }
}

async function withDatabase<T>(url: string, use: (db: Database) => Promise<T>): Promise<T> {
  const db = createDatabase(url);
  try {
    return await use(db);
  } finally {
    await db.$client.end({ timeout: 0.1 });
  }
}

const slowAnswer = async (db: Database) => db.execute(sql`select 1 as answer from pg_sleep(0.3)`);

const rawAnswer = async (db: Database) => db.$client`select 1 as answer`;

async function resettingProxy(target: URL) {
  let resetNextWrite = false;
  const server = net.createServer((client) => {
    const upstream = net.connect(Number(target.port), target.hostname);
    client.on("data", (chunk) => {
      if (!resetNextWrite) {
        upstream.write(chunk);
        return;
      }
      resetNextWrite = false;
      upstream.destroy();
      client.resetAndDestroy();
    });
    upstream.on("data", (chunk) => client.write(chunk));
    upstream.on("close", () => client.destroy());
    client.on("close", () => upstream.destroy());
    client.on("error", () => {});
    upstream.on("error", () => {});
  });
  const port = await new Promise<number>((resolve, reject) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      if (address === null || typeof address === "string") reject(new Error("no TCP address"));
      else resolve(address.port);
    });
  });
  const url = new URL(target);
  url.hostname = "127.0.0.1";
  url.port = String(port);
  return {
    url: url.toString(),
    resetNextWrite: () => {
      resetNextWrite = true;
    },
    close: () => server.close(),
  };
}

describe("withReconnect", () => {
  test("a statement whose backend the server ends mid-flight answers on a fresh connection", async () => {
    const control = `reconnect-ended-control-${process.pid}`;
    await withDatabase(urlNamed(control), async (db) => {
      const ended = terminateDuringSleep(control, 1);
      await expect(slowAnswer(db)).rejects.toMatchObject({ cause: { code: "CONNECTION_CLOSED" } });
      await ended;
    });

    const retried = `reconnect-ended-${process.pid}`;
    await withDatabase(urlNamed(retried), async (db) => {
      let attempts = 0;
      const ended = terminateDuringSleep(retried, 1);
      const rows = await withReconnect(() => {
        attempts += 1;
        return slowAnswer(db);
      });
      await ended;
      expect([...rows]).toEqual([{ answer: 1 }]);
      expect(attempts).toBe(2);
    });
  });

  test("a statement whose socket is reset, as after a suspend and resume, answers on a fresh connection", async () => {
    const proxy = await resettingProxy(new URL(DATABASE_URL));
    try {
      await withDatabase(proxy.url, async (db) => {
        await rawAnswer(db);
        proxy.resetNextWrite();
        await expect(rawAnswer(db)).rejects.toMatchObject({ code: "ECONNRESET" });

        await rawAnswer(db);
        proxy.resetNextWrite();
        let attempts = 0;
        const rows = await withReconnect(() => {
          attempts += 1;
          return rawAnswer(db);
        });
        expect([...rows]).toEqual([{ answer: 1 }]);
        expect(attempts).toBe(2);
      });
    } finally {
      proxy.close();
    }
  });

  test("any other error is thrown at once, with no second attempt", async () => {
    await withDatabase(DATABASE_URL, async (db) => {
      let attempts = 0;
      await expect(
        withReconnect(() => {
          attempts += 1;
          return db.execute(sql`select 1 / 0`);
        }),
      ).rejects.toMatchObject({ cause: { code: "22012" } });
      expect(attempts).toBe(1);
    });
  });

  test("a connection lost on the second attempt too is thrown, with no third attempt", async () => {
    const name = `reconnect-twice-${process.pid}`;
    await withDatabase(urlNamed(name), async (db) => {
      let attempts = 0;
      const ended = terminateDuringSleep(name, 2);
      await expect(
        withReconnect(() => {
          attempts += 1;
          return slowAnswer(db);
        }),
      ).rejects.toMatchObject({ cause: { code: "CONNECTION_CLOSED" } });
      await ended;
      expect(attempts).toBe(2);
    });
  });
});
