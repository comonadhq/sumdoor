import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import { sql } from "drizzle-orm";
import type postgres from "postgres";

import { createDatabase, resolveDatabaseSsl } from "./client";
import {
  DOCKER_SUPABASE_CA_PATH,
  loadBundledSupabaseCa,
  REPO_SUPABASE_CA_PATH,
  SUPABASE_ROOT_CA_PEM,
} from "./supabase-ca";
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
      "mysql://sumdoor_api:hunter2@127.0.0.1:3306/postgres",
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

  test("[control:V-db-ssl-ca] verify-full passes the bundled Supabase Root 2021 CA via ssl.ca and Dockerfile bundles the same cert", () => {
    const certOnDisk = readFileSync(REPO_SUPABASE_CA_PATH, "utf8");
    expect(SUPABASE_ROOT_CA_PEM).toBe(certOnDisk);
    expect(loadBundledSupabaseCa()).toBe(certOnDisk);

    const verifyFull = resolveDatabaseSsl(
      "postgresql://sumdoor_api:pw@db.example.supabase.co:5432/postgres?sslmode=verify-full",
    );
    expect(verifyFull).toEqual({ ca: certOnDisk, rejectUnauthorized: true });

    const verifyCa = resolveDatabaseSsl(
      "postgresql://sumdoor_api:pw@db.example.supabase.co:5432/postgres?sslmode=verify-ca",
    );
    expect(verifyCa).toEqual({ ca: certOnDisk, rejectUnauthorized: true });

    expect(
      resolveDatabaseSsl(
        "postgresql://sumdoor_api:pw@db.example.supabase.co:5432/postgres?sslmode=require",
      ),
    ).toBe("require");
    expect(
      resolveDatabaseSsl("postgresql://sumdoor_api:sumdoor_api@127.0.0.1:54822/postgres"),
    ).toBeUndefined();

    const custom = resolveDatabaseSsl(
      "postgresql://sumdoor_api:pw@db.example.supabase.co:5432/postgres?sslmode=verify-full",
      "-----BEGIN CERTIFICATE-----\nTEST\n-----END CERTIFICATE-----\n",
    );
    expect(custom).toEqual({
      ca: "-----BEGIN CERTIFICATE-----\nTEST\n-----END CERTIFICATE-----\n",
      rejectUnauthorized: true,
    });

    expect(
      thrownMessage(() =>
        resolveDatabaseSsl(
          "postgresql://sumdoor_api:pw@db.example.supabase.co:5432/postgres?sslmode=verify-full",
          "   ",
        ),
      ),
    ).toBe("createDatabase: sslCa must not be empty");
    expect(
      thrownMessage(() =>
        resolveDatabaseSsl(
          "postgresql://sumdoor_api:pw@db.example.supabase.co:5432/postgres?sslmode=disable",
          certOnDisk,
        ),
      ),
    ).toBe("createDatabase: sslmode=disable conflicts with sslCa");
    expect(
      thrownMessage(() =>
        resolveDatabaseSsl(
          "postgresql://sumdoor_api:pw@db.example.supabase.co:5432/postgres?sslmode=bogus",
        ),
      ),
    ).toBe('createDatabase: unsupported sslmode "bogus"');
    expect(
      thrownMessage(() =>
        resolveDatabaseSsl(
          "postgresql://sumdoor_api:pw@db.example.supabase.co:5432/postgres?sslmode=verify-full&sslrootcert=/etc/ca.pem",
        ),
      ),
    ).toBe(
      "createDatabase: sslrootcert is not supported by postgres.js; use sslmode=verify-full or pass options.sslCa",
    );
    expect(
      thrownMessage(() =>
        resolveDatabaseSsl(
          "postgresql://sumdoor_api:pw@db.example.supabase.co:5432/postgres?sslmode=verify-full&ssl=require",
        ),
      ),
    ).toBe("createDatabase: conflicting ssl and sslmode query parameters");
    expect(
      resolveDatabaseSsl(
        "postgresql://sumdoor_api:pw@db.example.supabase.co:5432/postgres?ssl=verify-full",
      ),
    ).toEqual({ ca: certOnDisk, rejectUnauthorized: true });

    const caModuleSource = readFileSync(resolve(import.meta.dir, "./supabase-ca.ts"), "utf8");
    expect(caModuleSource).not.toContain("import.meta.dir");
    expect(caModuleSource).toContain("fileURLToPath(import.meta.url)");

    const dockerfile = readFileSync(
      resolve(import.meta.dir, "../../../apps/api/Dockerfile"),
      "utf8",
    );
    expect(dockerfile).toContain(
      `COPY --from=pruner /app/packages/db/certs/supabase-prod-ca-2021.crt ${DOCKER_SUPABASE_CA_PATH}`,
    );
  });
});
