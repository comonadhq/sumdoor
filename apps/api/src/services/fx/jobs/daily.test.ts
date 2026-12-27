import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { createDatabase, type Database, fxRates } from "@sumdoor/db";
import { TASK_PAYLOADS } from "@sumdoor/jobs";
import { and, eq, inArray } from "drizzle-orm";

import { DATABASE_URL, loginAs, withPinnedDay } from "../../../__tests__/harness";
import { asService } from "../../../api/roles";
import { createJobDispatcher } from "../../jobs/dispatch";
import { buildFxDailyRows, type FetchLike, runFxDaily } from "./daily";

const ADMIN_URL = loginAs("postgres", "postgres");

let database: Database;
let adminDb: Database;

beforeAll(() => {
  database = createDatabase(DATABASE_URL);
  adminDb = createDatabase(ADMIN_URL, { max: 2 });
});

afterAll(async () => {
  await database.$client.end({ timeout: 1 });
  await adminDb.$client.end({ timeout: 1 });
});

const refuseEvents = () => {
  throw new Error("fx.daily belongs to no Space and records no event (DS-100)");
};

describe("fx.daily job body (B04/S3, ADR 0003 D3, ADR 0005 D1–D2)", () => {
  test("buildFxDailyRows emits published ecb rows and weekend carry-forward rows, ignoring EUR, XXX and unknown codes", () => {
    const rows = buildFxDailyRows({
      runDate: "2026-10-11",
      publishedDate: "2026-10-09",
      rates: {
        GBP: "0.8512345678",
        USD: "1.1025",
        EUR: "1.0",
        XXX: "1.0",
        HRK: "7.5345",
      },
      knownCurrencies: new Set(["EUR", "GBP", "USD", "XXX"]),
    });
    expect(rows).toEqual([
      { date: "2026-10-09", base: "EUR", quote: "GBP", rate: "0.8512345678", provider: "ecb" },
      { date: "2026-10-09", base: "EUR", quote: "USD", rate: "1.1025", provider: "ecb" },
      {
        date: "2026-10-10",
        base: "EUR",
        quote: "GBP",
        rate: "0.8512345678",
        provider: "ecb-carry",
      },
      { date: "2026-10-10", base: "EUR", quote: "USD", rate: "1.1025", provider: "ecb-carry" },
      {
        date: "2026-10-11",
        base: "EUR",
        quote: "GBP",
        rate: "0.8512345678",
        provider: "ecb-carry",
      },
      { date: "2026-10-11", base: "EUR", quote: "USD", rate: "1.1025", provider: "ecb-carry" },
    ]);
  });

  test("runs fx.daily inline with no vendor, writes ecb and ecb-carry rows locally, logs IDs/counts only, and is idempotent", async () => {
    const testDates = ["2026-10-09", "2026-10-10", "2026-10-11"];
    await adminDb
      .delete(fxRates)
      .where(and(eq(fxRates.base, "EUR"), inArray(fxRates.date, testDates)));

    const logs: Array<{ event: string; ids?: Record<string, unknown> }> = [];
    const requestedUrls: string[] = [];
    const mockFetch: FetchLike = async (input) => {
      requestedUrls.push(String(input));
      return new Response(
        JSON.stringify([
          { date: "2026-10-09", base: "EUR", quote: "GBP", rate: 0.8512345678 },
          { date: "2026-10-09", base: "EUR", quote: "USD", rate: 1.1025 },
        ]),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    };

    try {
      const dispatcher = createJobDispatcher({
        database,
        env: { NODE_ENV: "test" },
        bodies: {
          "fx.daily": {
            transactionMode: "ambient",
            run: (payload, ctx) =>
              runFxDaily(TASK_PAYLOADS["fx.daily"].parse(payload), ctx, { fetch: mockFetch }),
          },
        },
        logger: {
          info: (entry) => logs.push(entry),
          error: (entry) => logs.push(entry),
        },
      });

      const receipt = await dispatcher.dispatchNow("fx.daily", { date: "2026-10-11" });
      expect(receipt.mode).toBe("inline");
      expect(requestedUrls).toHaveLength(1);
      const requestUrl = new URL(requestedUrls[0] ?? "");
      expect(requestUrl.searchParams.get("base")).toBe("EUR");
      expect(requestUrl.searchParams.get("date")).toBe("2026-10-11");
      expect(requestUrl.searchParams.get("providers")).toBe("ecb");
      expect(logs).toEqual([
        {
          event: "fx.daily.completed",
          ids: { date: "2026-10-11", publishedDate: "2026-10-09", written: 2, carried: 4 },
        },
      ]);

      const stored = await asService(database, "read only", (db) =>
        db
          .select()
          .from(fxRates)
          .where(and(eq(fxRates.base, "EUR"), inArray(fxRates.date, testDates))),
      );
      expect(stored).toHaveLength(6);
      expect(stored.find((row) => row.date === "2026-10-09" && row.quote === "GBP")?.rate).toBe(
        "0.8512345678",
      );
      expect(stored.find((row) => row.date === "2026-10-11" && row.quote === "USD")?.provider).toBe(
        "ecb-carry",
      );

      const second = await asService(database, "read write", (db) =>
        runFxDaily(
          { date: "2026-10-11" },
          {
            db,
            recordEvents: refuseEvents,
            callApi: async () => {
              throw new Error("fx.daily does not callApi");
            },
            log: { info: () => {}, error: () => {} },
            signal: new AbortController().signal,
            triggerTask: async () => ({ mode: "inline", runId: "r", taskId: "fx.daily" }),
            triggerChildrenAndWait: async () => ({ outcomes: [], failedEntityIds: [] }),
          },
          { fetch: mockFetch },
        ),
      );
      expect(second).toEqual({
        date: "2026-10-11",
        publishedDate: "2026-10-09",
        written: 0,
        carried: 0,
        currencies: ["GBP", "USD"],
      });
    } finally {
      await adminDb
        .delete(fxRates)
        .where(and(eq(fxRates.base, "EUR"), inArray(fxRates.date, testDates)));
    }
  });

  test("[control:T31-FX-DAY] a run with no date takes the pinned day, not the wall clock", async () => {
    const requestedDates: Array<string | null> = [];
    const noRates: FetchLike = async (input) => {
      requestedDates.push(new URL(String(input)).searchParams.get("date"));
      return Response.json({ date: "2026-10-31", base: "EUR", rates: {} });
    };
    const output = await withPinnedDay("2026-10-31", () =>
      asService(database, "read write", (db) =>
        runFxDaily(
          {},
          {
            db,
            recordEvents: refuseEvents,
            callApi: async () => {
              throw new Error("unused");
            },
            log: { info: () => {}, error: () => {} },
            signal: new AbortController().signal,
            triggerTask: async () => ({ mode: "inline", runId: "r", taskId: "fx.daily" }),
            triggerChildrenAndWait: async () => ({ outcomes: [], failedEntityIds: [] }),
          },
          { fetch: noRates },
        ),
      ),
    );
    expect(output.date).toBe("2026-10-31");
    expect(requestedDates).toEqual(["2026-10-31"]);
  });

  test("rejects multi-date Frankfurter v2 arrays and preserves exact 10-decimal JSON numbers", async () => {
    const multiDateFetch: FetchLike = async () =>
      new Response(
        JSON.stringify([
          { date: "2026-10-08", base: "EUR", quote: "GBP", rate: 0.85 },
          { date: "2026-10-09", base: "EUR", quote: "USD", rate: 1.1 },
        ]),
        { status: 200, headers: { "content-type": "application/json" } },
      );

    await expect(
      asService(database, "read write", (db) =>
        runFxDaily(
          { date: "2026-10-09" },
          {
            db,
            recordEvents: refuseEvents,
            callApi: async () => {
              throw new Error("unused");
            },
            log: { info: () => {}, error: () => {} },
            signal: new AbortController().signal,
            triggerTask: async () => ({ mode: "inline", runId: "r", taskId: "fx.daily" }),
            triggerChildrenAndWait: async () => ({ outcomes: [], failedEntityIds: [] }),
          },
          { fetch: multiDateFetch },
        ),
      ),
    ).rejects.toThrow(/multiple publication dates/i);

    const exactDate = "2026-10-15";
    await adminDb.delete(fxRates).where(and(eq(fxRates.base, "EUR"), eq(fxRates.date, exactDate)));
    const exactJsonFetch: FetchLike = async () =>
      new Response(
        '[{"date":"2026-10-15","base":"EUR","quote":"GBP","rate":12345678.1234567891}]',
        { status: 200, headers: { "content-type": "application/json" } },
      );
    try {
      await asService(database, "read write", (db) =>
        runFxDaily(
          { date: exactDate },
          {
            db,
            recordEvents: refuseEvents,
            callApi: async () => {
              throw new Error("unused");
            },
            log: { info: () => {}, error: () => {} },
            signal: new AbortController().signal,
            triggerTask: async () => ({ mode: "inline", runId: "r", taskId: "fx.daily" }),
            triggerChildrenAndWait: async () => ({ outcomes: [], failedEntityIds: [] }),
          },
          { fetch: exactJsonFetch },
        ),
      );
      const [saved] = await asService(database, "read only", (db) =>
        db
          .select()
          .from(fxRates)
          .where(and(eq(fxRates.base, "EUR"), eq(fxRates.date, exactDate))),
      );
      expect(saved?.rate).toBe("12345678.1234567891");
    } finally {
      await adminDb
        .delete(fxRates)
        .where(and(eq(fxRates.base, "EUR"), eq(fxRates.date, exactDate)));
    }

    const sciDate = "2026-10-16";
    await adminDb.delete(fxRates).where(and(eq(fxRates.base, "EUR"), eq(fxRates.date, sciDate)));
    const sciJsonFetch: FetchLike = async () =>
      new Response('[{"date":"2026-10-16","base":"EUR","quote":"GBP","rate":1.25e-5}]', {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    try {
      await asService(database, "read write", (db) =>
        runFxDaily(
          { date: sciDate },
          {
            db,
            recordEvents: refuseEvents,
            callApi: async () => {
              throw new Error("unused");
            },
            log: { info: () => {}, error: () => {} },
            signal: new AbortController().signal,
            triggerTask: async () => ({ mode: "inline", runId: "r", taskId: "fx.daily" }),
            triggerChildrenAndWait: async () => ({ outcomes: [], failedEntityIds: [] }),
          },
          { fetch: sciJsonFetch },
        ),
      );
      const [savedSci] = await asService(database, "read only", (db) =>
        db
          .select()
          .from(fxRates)
          .where(and(eq(fxRates.base, "EUR"), eq(fxRates.date, sciDate))),
      );
      expect(savedSci?.rate).toBe("0.0000125000");
    } finally {
      await adminDb.delete(fxRates).where(and(eq(fxRates.base, "EUR"), eq(fxRates.date, sciDate)));
    }

    expect(() =>
      buildFxDailyRows({
        runDate: "2026-10-16",
        publishedDate: "2026-10-16",
        rates: { GBP: "0.12345678901" },
        knownCurrencies: new Set(["EUR", "GBP"]),
      }),
    ).toThrow(/Invalid FX rate/i);
    expect(() =>
      buildFxDailyRows({
        runDate: "2026-10-16",
        publishedDate: "2026-10-16",
        rates: { GBP: 0.12345678901 },
        knownCurrencies: new Set(["EUR", "GBP"]),
      }),
    ).toThrow(/Invalid FX rate/i);
  });
});
