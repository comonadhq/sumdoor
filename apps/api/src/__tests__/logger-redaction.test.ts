import { describe, expect, spyOn, test } from "bun:test";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Writable } from "node:stream";

import * as Sentry from "@sentry/bun";
import { DrizzleQueryError } from "drizzle-orm";
import { Hono } from "hono";
import { requestId } from "hono/request-id";

import { doorError, logAndRedactUnhandled } from "../api/errors";
import { createApp } from "../app";
import { scrubSentryEvent, shouldInitSentry } from "../instrument";
import {
  createApiLogger,
  requestLoggerMiddleware,
  scrubSensitiveText,
  scrubSensitiveValue,
} from "../logger";
import { publicProcedure, router } from "../trpc/init";
import { openDatabase } from "./harness";

const PLANTED = {
  email: "alice.smith@example.com",
  currencyAmount: "£1,234.56",
  minorAmount: "987654",
  iban: "GB29NWBK60161331926819",
  sortCode: "20-45-67",
  accountNumber: "87654321",
  ipv4: "203.0.113.42",
  ipv6: "2001:db8::42",
  sumdoorToken: "sumdoor_pat_secret_value_1234",
  internalKey: "internal_secret_key_9999",
} as const;

const FORBIDDEN_LITERALS = Object.values(PLANTED);

describe("Logger and Sentry redaction (B04/S1, DZ-81) [control:H-redaction]", () => {
  test("planted email, amount, account identifier, credential, and client IP reach zero pino log lines and every line is valid JSON", async () => {
    const lines: string[] = [];
    const sink = new Writable({
      write(chunk, _encoding, callback) {
        lines.push(chunk.toString());
        callback();
      },
    });
    const logger = createApiLogger(sink);

    const cause = new Error(`Cause with ${PLANTED.sumdoorToken} and ${PLANTED.email}`);
    logger.info(
      {
        email: PLANTED.email,
        amount: PLANTED.currencyAmount,
        amount_minor: Number(PLANTED.minorAmount),
        iban: PLANTED.iban,
        sort_code: PLANTED.sortCode,
        account_number: PLANTED.accountNumber,
        ip: PLANTED.ipv4,
        clientIp: PLANTED.ipv6,
        headers: {
          "fly-client-ip": PLANTED.ipv4,
          "x-forwarded-for": PLANTED.ipv6,
          "x-real-ip": PLANTED.ipv4,
          "x-internal-key": PLANTED.internalKey,
          authorization: `Bearer ${PLANTED.sumdoorToken}`,
          cookie: "sb-access-token=secret",
        },
        nested: {
          note: `User ${PLANTED.email} paid ${PLANTED.currencyAmount} from ${PLANTED.iban} (${PLANTED.sortCode} ${PLANTED.accountNumber}) via ${PLANTED.ipv4} / ${PLANTED.ipv6} token=${PLANTED.sumdoorToken}`,
        },
        err: new Error(`Failure for ${PLANTED.email} ${PLANTED.currencyAmount} ${PLANTED.ipv4}`, {
          cause,
        }),
      },
      `Request from ${PLANTED.email} at ${PLANTED.ipv4} for ${PLANTED.currencyAmount}`,
    );

    const app = new Hono<{ Variables: { requestId?: string } }>()
      .use(requestId())
      .use(requestLoggerMiddleware(logger))
      .get("/v1/accounts/:id", (c) => c.json({ ok: true }));

    const res = await app.request("/v1/accounts/acc-1", {
      headers: {
        "Fly-Client-IP": PLANTED.ipv4,
        "X-Forwarded-For": PLANTED.ipv6,
        "x-request-id": "12345678-1234-4123-8123-123456789012",
      },
    });
    expect(res.status).toBe(200);

    const rawLines = lines
      .join("")
      .split("\n")
      .filter((entry) => entry.trim() !== "");
    expect(rawLines.length).toBeGreaterThanOrEqual(2);
    for (const rawLine of rawLines) {
      const parsed: unknown = JSON.parse(rawLine);
      expect(typeof parsed === "object" && parsed !== null && "time" in parsed).toBe(true);
      if (typeof parsed === "object" && parsed !== null && "time" in parsed) {
        expect(typeof parsed.time).toBe("string");
      }
    }

    const output = rawLines.join("\n");
    for (const secret of FORBIDDEN_LITERALS) {
      expect(output).not.toContain(secret);
    }
    expect(output).toContain('"route":"/v1/accounts/:id"');
    expect(output).toContain('"requestId":"12345678-1234-4123-8123-123456789012"');
  });

  test("scrubSensitiveText and scrubSensitiveValue preserve ISO timestamps and UUIDs while redacting sensitive values and cycles", () => {
    const sample =
      "ts=2026-11-24T21:13:35Z id=12345678-1234-4123-8123-123456789012 email=alice.smith@example.com ip=2001:db8::42";
    const scrubbed = scrubSensitiveText(sample);
    expect(scrubbed).toContain("ts=2026-11-24T21:13:35Z");
    expect(scrubbed).toContain("id=12345678-1234-4123-8123-123456789012");
    expect(scrubbed).not.toContain("alice.smith@example.com");
    expect(scrubbed).not.toContain("2001:db8::42");

    const cyclic: Record<string, unknown> = { email: PLANTED.email };
    cyclic.self = cyclic;
    expect(scrubSensitiveValue(cyclic)).toEqual({ email: "[REDACTED]", self: "[REDACTED]" });

    const shared = { status: "ok" };
    const stamp = new Date("2026-11-29T12:00:00.000Z");
    expect(
      scrubSensitiveValue({
        first: shared,
        second: shared,
        at: stamp,
        base_amount_minor: -4500,
        fxSpreadMinor: 120,
        note: "outflow £-1,234.56 or GBP -123.45",
      }),
    ).toEqual({
      first: { status: "ok" },
      second: { status: "ok" },
      at: "2026-11-29T12:00:00.000Z",
      base_amount_minor: "[REDACTED]",
      fxSpreadMinor: "[REDACTED]",
      note: "outflow [REDACTED] or [REDACTED]",
    });
  });

  test("planted email, amount, account identifier, credential, and client IP reach zero Sentry beforeSend fields", () => {
    const sample: Sentry.Event = {
      message: `Sync failed for ${PLANTED.email} balance ${PLANTED.currencyAmount} ${PLANTED.iban}`,
      user: {
        id: "user-123",
        email: PLANTED.email,
        ip_address: PLANTED.ipv4,
        username: "alice",
      },
      request: {
        url: `https://api.sumdoor.com/v1/accounts?email=${PLANTED.email}&ip=${PLANTED.ipv4}`,
        cookies: { session: "secret" },
        env: { REMOTE_ADDR: PLANTED.ipv4 },
        query_string: `email=${PLANTED.email}`,
        headers: {
          "Fly-Client-IP": PLANTED.ipv4,
          "X-Forwarded-For": PLANTED.ipv6,
          "X-Internal-Key": PLANTED.internalKey,
          Authorization: `Bearer ${PLANTED.sumdoorToken}`,
          "User-Agent": `sumdoor-cli (${PLANTED.email})`,
        },
        data: {
          amount_minor: Number(PLANTED.minorAmount),
          sort_code: PLANTED.sortCode,
          account_number: PLANTED.accountNumber,
        },
      },
      contexts: {
        runtime: {
          client_ip: PLANTED.ipv6,
          note: `Token ${PLANTED.sumdoorToken}`,
        },
      },
      exception: {
        values: [
          {
            type: "Error",
            value: `Refused ${PLANTED.email} ${PLANTED.currencyAmount} ${PLANTED.sortCode} ${PLANTED.accountNumber} ${PLANTED.ipv4} ${PLANTED.ipv6}`,
          },
        ],
      },
      breadcrumbs: [
        {
          message: `Checked ${PLANTED.iban} at ${PLANTED.ipv4}`,
          data: { email: PLANTED.email, amount_minor: Number(PLANTED.minorAmount) },
        },
      ],
      extra: {
        iban: PLANTED.iban,
        client_ip: PLANTED.ipv6,
      },
      tags: {
        note: `${PLANTED.email} ${PLANTED.currencyAmount}`,
      },
    };
    const event = scrubSentryEvent(sample);

    const serialized = JSON.stringify(event);
    for (const secret of FORBIDDEN_LITERALS) {
      expect(serialized).not.toContain(secret);
    }
    expect(event.user).toEqual({ id: "user-123" });
    expect(event.request?.url).toBe("https://api.sumdoor.com/v1/accounts");
    expect(event.request?.cookies).toBeUndefined();
    expect(event.request?.env).toBeUndefined();
    expect(event.request?.query_string).toBeUndefined();
  });

  test("Sentry activates only when NODE_ENV is production and SENTRY_DSN is non-empty", () => {
    expect(
      shouldInitSentry({
        NODE_ENV: "development",
        SENTRY_DSN: "https://a@b.ingest.de.sentry.io/1",
      }),
    ).toBe(false);
    expect(
      shouldInitSentry({ NODE_ENV: "test", SENTRY_DSN: "https://a@b.ingest.de.sentry.io/1" }),
    ).toBe(false);
    expect(shouldInitSentry({ NODE_ENV: "production", SENTRY_DSN: "" })).toBe(false);
    expect(shouldInitSentry({ NODE_ENV: "production", SENTRY_DSN: "   " })).toBe(false);
    expect(shouldInitSentry({ NODE_ENV: "production" })).toBe(false);
    expect(
      shouldInitSentry({ NODE_ENV: "production", SENTRY_DSN: "https://a@b.ingest.de.sentry.io/1" }),
    ).toBe(true);
  });

  test("Fly manifests define no release_command and match B04/S1 port, region, and stop policy", () => {
    const apiDir = resolve(import.meta.dir, "../..");
    const prodToml = readFileSync(resolve(apiDir, "fly.toml"), "utf8");
    const previewToml = readFileSync(resolve(apiDir, "fly.preview.toml"), "utf8");

    expect(prodToml).not.toContain("release_command");
    expect(previewToml).not.toContain("release_command");
    expect(prodToml).toContain('primary_region = "lhr"');
    expect(prodToml).toContain("internal_port = 3502");
    expect(prodToml).toContain('auto_stop_machines = "suspend"');
    expect(prodToml).toContain("min_machines_running = 1");
    expect(previewToml).toContain('primary_region = "lhr"');
    expect(previewToml).toContain("internal_port = 3502");
    expect(previewToml).toContain('auto_stop_machines = "stop"');
    expect(previewToml).toContain("min_machines_running = 0");
  });

  test("unhandled 500 errors invoke Sentry.captureException while mapped DoorErrors do not", () => {
    const capture = spyOn(Sentry, "captureException").mockImplementation(() => "event-id");
    const errLog = spyOn(console, "error").mockImplementation(() => {});
    try {
      const expected = doorError({ code: "FORBIDDEN" });
      logAndRedactUnhandled(expected, {
        requestId: "req-403",
        path: "/v1/profile",
        type: "GET",
        principalKind: "user",
      });
      expect(capture).not.toHaveBeenCalled();

      const pgCause = Object.assign(
        new Error('duplicate key value violates unique constraint "api_keys_name"'),
        {
          name: "PostgresError",
          code: "23505",
          detail: "Key (name)=(Alice Smith payroll) already exists.",
        },
      );
      const dbBoom = new DrizzleQueryError(
        'insert into "api_keys" values ($1)',
        ["Alice Smith payroll\n    at Alice Smith payroll\n    at injected.ts:1:2"],
        pgCause,
      );
      logAndRedactUnhandled(dbBoom, {
        requestId: "req-500-db",
        path: "/v1/api-keys",
        type: "POST",
        principalKind: "user",
      });
      expect(capture).toHaveBeenCalledTimes(1);
      const [capturedDb, dbContext] = capture.mock.calls[0] ?? [];
      expect(capturedDb).toBeInstanceOf(Error);
      expect(capturedDb).not.toBe(dbBoom);
      expect(dbContext).toEqual({ tags: { requestId: "req-500-db", sqlstate: "23505" } });
      if (capturedDb instanceof Error) {
        expect(capturedDb.name).toBe("DrizzleQueryError");
        expect(capturedDb.message).toBe("Unhandled database error (23505)");
        expect(capturedDb.cause).toBeUndefined();
        expect(capturedDb.stack ?? "").not.toContain("Alice Smith payroll");
        expect(capturedDb.stack ?? "").not.toContain("injected.ts");
        expect(capturedDb.stack ?? "").not.toContain("Failed query:");
        expect(capturedDb.stack ?? "").toContain("logger-redaction.test.ts");
        expect(JSON.stringify(capturedDb)).not.toContain("Alice Smith payroll");
      }

      const genericBoom = new Error(
        `Unexpected failure for Alice Smith payroll (${PLANTED.email})`,
      );
      logAndRedactUnhandled(genericBoom, {
        requestId: "req-500",
        path: "/v1/profile",
        type: "GET",
        principalKind: "user",
      });
      expect(capture).toHaveBeenCalledTimes(2);
      const [capturedGeneric, genericContext] = capture.mock.calls[1] ?? [];
      expect(capturedGeneric).toBeInstanceOf(Error);
      expect(capturedGeneric).not.toBe(genericBoom);
      expect(genericContext).toEqual({ tags: { requestId: "req-500" } });
      if (capturedGeneric instanceof Error) {
        expect(capturedGeneric.name).toBe("Error");
        expect(capturedGeneric.message).toBe("Unhandled internal error");
        expect(capturedGeneric.stack ?? "").not.toContain("Alice Smith payroll");
        expect(capturedGeneric.stack ?? "").not.toContain(PLANTED.email);
      }

      const cyclicA = new Error("cycle a");
      const cyclicB = new Error("cycle b", { cause: cyclicA });
      Object.defineProperty(cyclicA, "cause", { value: cyclicB, configurable: true });
      logAndRedactUnhandled(cyclicA, {
        requestId: "req-500-cycle",
        path: "/v1/profile",
        type: "GET",
        principalKind: "user",
      });
      expect(capture).toHaveBeenCalledTimes(3);
      expect(capture.mock.calls[2]?.[1]).toEqual({ tags: { requestId: "req-500-cycle" } });
    } finally {
      capture.mockRestore();
      errLog.mockRestore();
    }
  });

  test("scrubSentryEvent strips raw Drizzle and Postgres query error values containing arbitrary user text", () => {
    const sample: Sentry.Event = {
      logentry: {
        message: "Failed query: insert into api_keys params: Alice Smith payroll",
        params: [
          'Failed query: select * from api_keys where name = $1 params: "Alice Smith payroll"',
          { query: "insert into api_keys values ($1)", params: ["Alice Smith payroll"] },
        ],
      },
      request: {
        data: { detail: "Key (name)=(Alice Smith payroll) already exists." },
      },
      contexts: {
        db: {
          query: "insert into api_keys values ($1)",
          parameters: ["Alice Smith payroll"],
          note: "Failed query: select 1 params: Alice Smith payroll",
        },
      },
      breadcrumbs: [
        {
          message: "Key (name)=(Alice Smith payroll) already exists.",
          data: {
            query: "insert into api_keys values ($1)",
            params: ["Alice Smith payroll"],
            detail: "Key (name)=(Alice Smith payroll) already exists.",
          },
        },
      ],
      extra: {
        query: "insert into api_keys values ($1)",
        params: ["Alice Smith payroll"],
        summary: "Failed query: update users params: Alice Smith payroll",
      },
      exception: {
        values: [
          {
            type: "DrizzleQueryError",
            value: 'Failed query: insert into "api_keys" values ($1) params: Alice Smith payroll',
            mechanism: {
              type: "generic",
              handled: true,
              data: {
                query: "insert into api_keys values ($1)",
                detail: "Key (name)=(Alice Smith payroll) already exists.",
                note: "Failed query: select 1 params: Alice Smith payroll",
              },
            },
          },
          {
            type: "PostgresError",
            value: "Key (name)=(Alice Smith payroll) already exists.",
          },
          {
            type: "Error",
            value: "Failed query: select * from transactions where note = $1 params: Rent flat 4",
          },
        ],
      },
    };

    const event = scrubSentryEvent(sample);
    const serialized = JSON.stringify(event);
    expect(serialized).not.toContain("Alice Smith payroll");
    expect(serialized).not.toContain("Rent flat 4");
    expect(serialized).not.toContain("Failed query:");
    expect(serialized).not.toContain("insert into api_keys");
    expect(event.exception?.values?.map((entry) => entry.value)).toEqual([
      "[REDACTED_QUERY_ERROR]",
      "[REDACTED_QUERY_ERROR]",
      "[REDACTED_QUERY_ERROR]",
    ]);
  });

  test("scrubSentryEvent scrubs sensitive tag keys, transaction, logentry, mechanism.data, user.id, and relative URL fragments", () => {
    const sample: Sentry.Event = {
      transaction: `GET /v1/accounts/${PLANTED.email}`,
      user: { id: PLANTED.email },
      request: {
        url: `/v1/accounts/${PLANTED.iban}#token=${PLANTED.sumdoorToken}`,
      },
      logentry: {
        message: `Paid ${PLANTED.currencyAmount} by ${PLANTED.email}`,
        params: [PLANTED.iban, PLANTED.ipv4],
      },
      exception: {
        values: [
          {
            type: "Error",
            value: "Boom",
            mechanism: {
              type: "generic",
              handled: true,
              data: {
                email: PLANTED.email,
                amount_minor: PLANTED.minorAmount,
              },
            },
          },
        ],
      },
      tags: {
        amount_minor: Number(PLANTED.minorAmount),
        account_number: "654321",
        requestId: "12345678-1234-4123-8123-123456789012",
      },
    };

    const event = scrubSentryEvent(sample);
    const serialized = JSON.stringify(event);
    for (const secret of FORBIDDEN_LITERALS) {
      expect(serialized).not.toContain(secret);
    }
    expect(serialized).not.toContain("654321");
    expect(event.tags?.amount_minor).toBe("[REDACTED]");
    expect(event.tags?.account_number).toBe("[REDACTED]");
    expect(event.request?.url).not.toContain("#");
    expect(event.tags?.requestId).toBe("12345678-1234-4123-8123-123456789012");
  });

  test("app.onError never logs raw REST path parameters when an unhandled error occurs", async () => {
    const errLog = spyOn(console, "error").mockImplementation(() => {});
    const capture = spyOn(Sentry, "captureException").mockImplementation(() => "event-id");
    const db = openDatabase();
    try {
      const app = createApp({
        database: db,
        env: {},
        router: router({ ok: publicProcedure.query(() => "ok") }),
        logger: createApiLogger(
          new Writable({
            write(_chunk, _encoding, callback) {
              callback();
            },
          }),
        ),
      }).get("/v1/accounts/:id", () => {
        throw new Error(`Boom for ${PLANTED.email}`);
      });

      const res = await app.request(`/v1/accounts/${PLANTED.email}`);
      expect(res.status).toBe(500);
      const logged = errLog.mock.calls.map(([line]) => String(line)).join("\n");
      expect(logged).not.toContain(PLANTED.email);
      expect(logged).toContain('"/v1/accounts/:id"');
    } finally {
      capture.mockRestore();
      errLog.mockRestore();
      await db.$client.end();
    }
  });
});
