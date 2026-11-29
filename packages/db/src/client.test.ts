import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { sql } from "drizzle-orm";
import type postgres from "postgres";
import { createDatabase } from "./client";
import { connect, DATABASE_URL } from "./test/database";

let observer: postgres.Sql;

beforeAll(async () => {
  observer = await connect();
});

afterAll(async () => {
  await observer.end({ timeout: 1 });
});

function thrownMessage(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  return "nothing was thrown";
}

describe("createDatabase", () => {
  test.each([
    ["unset", undefined, "DATABASE_URL is not set"],
    ["blank", "  ", "DATABASE_URL is not set"],
    ["not a URL", "127.0.0.1:56722", "DATABASE_URL is not a postgresql:// or postgres:// URL"],
    [
      "another scheme, its password kept out of the message",
      "mysql://nech_api:hunter2@127.0.0.1:3306/postgres",
      "DATABASE_URL is not a postgresql:// or postgres:// URL",
    ],
  ])("refuses a DATABASE_URL that is %s", (_case, raw, message) => {
    expect(thrownMessage(() => createDatabase(raw))).toBe(message);
  });

  test("the pool holds at most 8 connections however many statements wait", async () => {
    const name = `pool-max-${process.pid}`;
    const url = new URL(DATABASE_URL);
    url.searchParams.set("application_name", name);
    const db = createDatabase(url.toString());
    try {
      let running = true;
      const statements = Promise.all(
        Array.from({ length: 10 }, () => db.execute(sql`select 1 as answer from pg_sleep(0.3)`)),
      ).finally(() => {
        running = false;
      });
      let most = 0;
      while (running) {
        const [row] = await observer<{ backends: number }[]>`
          select count(*)::int as backends from pg_stat_activity where application_name = ${name}`;
        most = Math.max(most, row?.backends ?? 0);
        await Bun.sleep(20);
      }
      const answers = await statements;
      expect(answers.map((rows) => [...rows])).toEqual(
        Array.from({ length: 10 }, () => [{ answer: 1 }]),
      );
      expect(most).toBe(8);
    } finally {
      await db.$client.end({ timeout: 0.1 });
    }
  });

  test("refuses a max outside 1..8 and accepts max: 1 for Trigger runs", async () => {
    expect(thrownMessage(() => createDatabase(DATABASE_URL, { max: 0 }))).toBe(
      "createDatabase: max must be an integer between 1 and 8",
    );
    expect(thrownMessage(() => createDatabase(DATABASE_URL, { max: 9 }))).toBe(
      "createDatabase: max must be an integer between 1 and 8",
    );
    const db = createDatabase(DATABASE_URL, { max: 1 });
    try {
      const rows = await db.execute(sql`select 1 as answer`);
      expect([...rows]).toEqual([{ answer: 1 }]);
    } finally {
      await db.$client.end({ timeout: 0.1 });
    }
  });
});
