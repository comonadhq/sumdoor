import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { createDatabase, type Database, fxRates } from "@sumdoor/db";
import { TASK_PAYLOADS } from "@sumdoor/jobs";
import { and, eq, inArray, sql } from "drizzle-orm";

import { DATABASE_URL, loginAs, withPinnedDay } from "../../../__tests__/harness";
import { sqlstateOf } from "../../../api/sqlstate";
import {
  createInlineExplicitContext,
  type JobLogEntry,
  JobSessionLockLostError,
} from "../../jobs/context";
import { createJobDispatcher } from "../../jobs/dispatch";
import {
  insertRow,
  mintAccount,
  mintSpace,
  NO_SNAPSHOT,
  retryRunIn,
  storedSnapshot,
} from "../../ledger/__tests__/snapshot-fixture";
import { run as runRetry } from "../../ledger/jobs/retry-snapshots";
import { FxDailyError, runFxDaily } from "../jobs/daily";
import { fakeEcb, type PublishedRates } from "./fake-ecb";
import { type FxStore, type FxStores, openFxStores } from "./fx-store";

const EASTER: PublishedRates = {
  "2026-04-01": { GBP: "0.87113", USD: "1.1605" },
  "2026-04-02": { GBP: "0.87253", USD: "1.1525" },
  "2026-04-07": { GBP: "0.87258", USD: "1.1557" },
};
const AUTUMN: PublishedRates = {
  "2026-10-29": { GBP: "0.83578", USD: "1.113" },
  "2026-10-30": { GBP: "0.8338", USD: "1.1172" },
  "2026-11-02": { GBP: "0.8358", USD: "1.1216" },
};

let stores: FxStores;

beforeAll(() => {
  stores = openFxStores();
});

afterAll(async () => {
  await stores.close();
});

function withEmptyStore(
  role: "sumdoor_jobs" | "sumdoor_service",
  run: (store: FxStore) => Promise<void>,
): Promise<void> {
  return stores.withStore(role, async (store) => {
    await store.asOwner(sql`delete from public.fx_rates`);
    await run(store);
  });
}

function upTo(published: PublishedRates, date: string): PublishedRates {
  return Object.fromEntries(Object.entries(published).filter(([day]) => day <= date));
}

function runOn(store: FxStore, date: string, published: PublishedRates, history = published) {
  const source = fakeEcb({ history, frankfurter: published });
  return runFxDaily({ date }, store.ctx, { fetch: source.fetch });
}

async function failureOf(run: Promise<unknown>): Promise<unknown> {
  return run.then(
    () => null,
    (error: unknown) => error,
  );
}

async function refuseInserts(store: FxStore, column: "quote" | "date", value: string) {
  await store.asOwner(sql`create function pg_temp.refuse_rate() returns trigger language plpgsql
    as $$ begin raise exception 'planted failure'; end $$`);
  await store.asOwner(
    sql.raw(`create trigger planted_refusal before insert on public.fx_rates
      for each row when (new.${column} = '${value}') execute function pg_temp.refuse_rate()`),
  );
}

async function acceptInserts(store: FxStore): Promise<void> {
  await store.asOwner(sql`drop trigger planted_refusal on public.fx_rates`);
}

describe("fx.daily: the days it writes (ADR 0012 D4)", () => {
  test("I10_missing_rate_blocks: a Saturday run after a missed Friday writes Friday's publication, then Saturday's carried rows, and Sunday's run adds Sunday", async () => {
    await withEmptyStore("sumdoor_jobs", async (store) => {
      const thursday = upTo(AUTUMN, "2026-10-29");
      await runOn(store, "2026-10-29", thursday);
      const saturday = await runOn(store, "2026-10-31", upTo(AUTUMN, "2026-10-30"), thursday);
      expect(saturday).toEqual({
        date: "2026-10-31",
        publishedDate: "2026-10-30",
        written: 2,
        carried: 2,
        currencies: ["GBP", "USD"],
        backfilled: [],
        backfillWritten: 0,
        backfillCarried: 0,
        unknownSeries: 0,
      });
      await runOn(store, "2026-11-01", upTo(AUTUMN, "2026-10-30"));
      expect(await store.rows()).toEqual([
        "2026-10-29 EUR GBP 0.83578 ecb",
        "2026-10-29 EUR USD 1.113 ecb",
        "2026-10-30 EUR GBP 0.8338 ecb",
        "2026-10-30 EUR USD 1.1172 ecb",
        "2026-10-31 EUR GBP 0.8338 ecb-carry",
        "2026-10-31 EUR USD 1.1172 ecb-carry",
        "2026-11-01 EUR GBP 0.8338 ecb-carry",
        "2026-11-01 EUR USD 1.1172 ecb-carry",
      ]);
    });
  });

  test("I10_missing_rate_blocks: Good Friday to Easter Monday stay without a row until Tuesday's publication shows the skip", async () => {
    await withEmptyStore("sumdoor_jobs", async (store) => {
      const thursday = upTo(EASTER, "2026-04-02");
      for (const date of ["2026-04-02", "2026-04-03", "2026-04-04", "2026-04-06"]) {
        await runOn(store, date, thursday);
      }
      expect((await store.rows()).at(-1)).toBe("2026-04-02 EUR USD 1.1525 ecb");
      await runOn(store, "2026-04-07", EASTER, thursday);
      expect((await store.rows()).filter((row) => row.includes("GBP")).slice(1)).toEqual([
        "2026-04-02 EUR GBP 0.87253 ecb",
        "2026-04-03 EUR GBP 0.87253 ecb-carry",
        "2026-04-04 EUR GBP 0.87253 ecb-carry",
        "2026-04-05 EUR GBP 0.87253 ecb-carry",
        "2026-04-06 EUR GBP 0.87253 ecb-carry",
        "2026-04-07 EUR GBP 0.87258 ecb",
      ]);
    });
  });

  test("I10_missing_rate_blocks: a run after two failed days fills both from Frankfurter while the ECB's file is unreadable", async () => {
    await withEmptyStore("sumdoor_jobs", async (store) => {
      await runOn(store, "2026-10-29", upTo(AUTUMN, "2026-10-29"));
      const { fetch } = fakeEcb({ history: AUTUMN, frankfurter: AUTUMN });
      const error = await failureOf(
        runFxDaily({ date: "2026-11-02" }, store.ctx, {
          fetch: async (input, init) =>
            String(input).endsWith(".zip")
              ? new Response("gone", { status: 503 })
              : fetch(input, init),
        }),
      );
      expect(error).toBeInstanceOf(FxDailyError);
      expect(String(error)).toBe("FxDailyError: fx.daily failed for the ECB history");
      expect((await store.rows()).filter((row) => row.includes("USD"))).toEqual([
        "2026-10-29 EUR USD 1.113 ecb",
        "2026-10-30 EUR USD 1.1172 ecb",
        "2026-10-31 EUR USD 1.1172 ecb-carry",
        "2026-11-01 EUR USD 1.1172 ecb-carry",
        "2026-11-02 EUR USD 1.1216 ecb",
      ]);
      expect(store.logs.at(-1)).toEqual({
        event: "fx.daily.failed",
        ids: {
          date: "2026-11-02",
          publishedDate: "2026-11-02",
          written: 4,
          carried: 4,
          currencies: ["GBP", "USD"],
          backfilled: [],
          backfillWritten: 0,
          backfillCarried: 0,
          unknownSeries: 0,
          failed: ["the ECB history"],
        },
      });
    });
  });

  test("I10_missing_rate_blocks: a complete store gets no row, and a corrected source changes no stored row", async () => {
    await withEmptyStore("sumdoor_service", async (store) => {
      await runOn(store, "2026-11-02", AUTUMN);
      const before = await store.rows();
      const again = await runOn(store, "2026-11-02", {
        ...AUTUMN,
        "2026-11-02": { GBP: "0.9", USD: "1.5" },
      });
      expect([again.written, again.carried, again.backfillWritten, again.backfillCarried]).toEqual([
        0, 0, 0, 0,
      ]);
      expect(await store.rows()).toEqual(before);
      expect(before).toHaveLength(10);
    });
  });

  test("I10_missing_rate_blocks: a run on a past date writes nothing after its own date", async () => {
    await withEmptyStore("sumdoor_jobs", async (store) => {
      await runOn(store, "2026-10-30", AUTUMN);
      expect((await store.rows()).map((row) => row.slice(0, 10))).toEqual([
        "2026-10-29",
        "2026-10-29",
        "2026-10-30",
        "2026-10-30",
      ]);
    });
  });

  test("I10_missing_rate_blocks: a currency left out of publications has no row for them, and one that came back is loaded from its own frontier", async () => {
    await withEmptyStore("sumdoor_jobs", async (store) => {
      const start = { "2026-10-28": { GBP: "0.83785", RUB: "117.201" } };
      await runOn(store, "2026-10-28", start);
      await runOn(
        store,
        "2026-11-02",
        {
          ...start,
          "2026-10-29": { GBP: "0.83578" },
          "2026-10-30": { GBP: "0.8338", RUB: "118" },
          "2026-11-02": { GBP: "0.8358" },
        },
        start,
      );
      expect((await store.rows()).filter((row) => row.includes("RUB"))).toEqual([
        "2026-10-28 EUR RUB 117.201 ecb",
        "2026-10-30 EUR RUB 118 ecb",
        "2026-10-31 EUR RUB 118 ecb-carry",
        "2026-11-01 EUR RUB 118 ecb-carry",
      ]);
    });
  });

  test("a currency that the ECB stopped does not block the daily load of the others", async () => {
    await withEmptyStore("sumdoor_jobs", async (store) => {
      const tuesday = { "2022-03-01": { GBP: "0.83", RUB: "117.201" } };
      await runOn(store, "2022-03-01", tuesday);
      const wednesday = { ...tuesday, "2022-03-02": { GBP: "0.8317" } };
      const output = await runOn(store, "2022-03-02", wednesday, tuesday);
      expect([output.publishedDate, output.currencies]).toEqual(["2022-03-02", ["GBP"]]);
      expect(await store.rows()).toEqual([
        "2022-03-01 EUR GBP 0.83 ecb",
        "2022-03-01 EUR RUB 117.201 ecb",
        "2022-03-02 EUR GBP 0.8317 ecb",
      ]);
    });
  });

  test("I10_missing_rate_blocks: a stopped currency gets no carried row from the rate that Frankfurter puts before a range", async () => {
    await withEmptyStore("sumdoor_jobs", async (store) => {
      const published: PublishedRates = {
        "2022-03-01": { GBP: "0.83", RUB: "117.201" },
        "2022-03-02": { GBP: "0.8317" },
        "2022-03-03": { GBP: "0.8286" },
        "2022-03-04": { GBP: "0.8257" },
      };
      for (const date of ["2022-03-01", "2022-03-03", "2022-03-04"]) {
        await runOn(store, date, upTo(published, date));
      }
      expect(await store.rows()).toEqual([
        "2022-03-01 EUR GBP 0.83 ecb",
        "2022-03-01 EUR RUB 117.201 ecb",
        "2022-03-02 EUR GBP 0.8317 ecb",
        "2022-03-03 EUR GBP 0.8286 ecb",
        "2022-03-04 EUR GBP 0.8257 ecb",
      ]);
    });
  });

  test("a stopped series costs one request for that series alone", async () => {
    await withEmptyStore("sumdoor_jobs", async (store) => {
      const history = { "2022-03-01": { GBP: "0.83", RUB: "117.201" }, ...AUTUMN };
      await runOn(store, "2026-10-30", history);
      const source = fakeEcb({ history, frankfurter: history });
      await runFxDaily({ date: "2026-10-30" }, store.ctx, { fetch: source.fetch });
      expect(source.queries.map((query) => query.toString())).toEqual([
        "base=EUR&providers=ecb&date=2026-10-30",
        "base=EUR&providers=ecb&from=2022-03-01&to=2026-10-30&quotes=RUB",
      ]);
    });
  });

  test("[control:B12-S1-DAY-COMMITS] I10_missing_rate_blocks: a day that fails keeps the days before it, and the next run writes from that day", async () => {
    await withEmptyStore("sumdoor_jobs", async (store) => {
      const thursday = upTo(AUTUMN, "2026-10-29");
      await runOn(store, "2026-10-29", thursday);
      await refuseInserts(store, "date", "2026-10-31");
      const error = await failureOf(runOn(store, "2026-11-02", AUTUMN, thursday));
      expect(String(error)).toBe("FxDailyError: fx.daily failed for the daily load");
      const gbp = async () => (await store.rows()).filter((row) => row.includes("GBP"));
      expect(await gbp()).toEqual([
        "2026-10-29 EUR GBP 0.83578 ecb",
        "2026-10-30 EUR GBP 0.8338 ecb",
      ]);
      await acceptInserts(store);
      await runOn(store, "2026-11-02", AUTUMN, thursday);
      expect(await gbp()).toEqual([
        "2026-10-29 EUR GBP 0.83578 ecb",
        "2026-10-30 EUR GBP 0.8338 ecb",
        "2026-10-31 EUR GBP 0.8338 ecb-carry",
        "2026-11-01 EUR GBP 0.8338 ecb-carry",
        "2026-11-02 EUR GBP 0.8358 ecb",
      ]);
    });
  });

  test("[control:T31-FX-DAY] a run with no date takes the pinned day, not the wall clock", async () => {
    await withEmptyStore("sumdoor_jobs", async (store) => {
      const { fetch } = fakeEcb({ history: AUTUMN, frankfurter: AUTUMN });
      const output = await withPinnedDay("2026-10-31", () => runFxDaily({}, store.ctx, { fetch }));
      expect(output.date).toBe("2026-10-31");
      expect((await store.rows()).at(-1)).toBe("2026-10-31 EUR USD 1.1172 ecb-carry");
    });
  });
});

describe("fx.daily: the backfill (ADR 0003 D3, ADR 0012 D4)", () => {
  const HISTORY: PublishedRates = {
    "2026-10-28": { GBP: "0.83785", HRK: "7.5345", BGN: "1.9558" },
    "2026-10-29": { GBP: "0.83578", USD: "1.113", HRK: "7.5345" },
    "2026-10-30": { GBP: "0.8338", USD: "1.1172" },
    "2026-11-02": { GBP: "0.8358", USD: "1.1216" },
  };

  test("fills the history before the first stored row, counts the series that currencies lacks, and a second run writes nothing", async () => {
    await withEmptyStore("sumdoor_jobs", async (store) => {
      await store.asOwner(sql`insert into public.fx_rates (date, base, quote, rate, provider) values
        ('2026-11-02', 'EUR', 'GBP', 0.8358, 'ecb'), ('2026-11-02', 'EUR', 'USD', 1.1216, 'ecb')`);
      const first = await runOn(store, "2026-11-02", HISTORY);
      expect(first).toEqual({
        date: "2026-11-02",
        publishedDate: "2026-11-02",
        written: 0,
        carried: 0,
        currencies: ["GBP", "USD"],
        backfilled: ["GBP", "USD"],
        backfillWritten: 5,
        backfillCarried: 4,
        unknownSeries: 2,
      });
      const rows = await store.rows();
      expect(rows).toEqual([
        "2026-10-28 EUR GBP 0.83785 ecb",
        "2026-10-29 EUR GBP 0.83578 ecb",
        "2026-10-29 EUR USD 1.113 ecb",
        "2026-10-30 EUR GBP 0.8338 ecb",
        "2026-10-30 EUR USD 1.1172 ecb",
        "2026-10-31 EUR GBP 0.8338 ecb-carry",
        "2026-10-31 EUR USD 1.1172 ecb-carry",
        "2026-11-01 EUR GBP 0.8338 ecb-carry",
        "2026-11-01 EUR USD 1.1172 ecb-carry",
        "2026-11-02 EUR GBP 0.8358 ecb",
        "2026-11-02 EUR USD 1.1216 ecb",
      ]);
      expect(await runOn(store, "2026-11-02", HISTORY)).toEqual({
        ...first,
        backfilled: [],
        backfillWritten: 0,
        backfillCarried: 0,
      });
      expect(await store.rows()).toEqual(rows);
    });
  });

  test.each([
    ["a run by hand on an earlier date", "2026-10-29", AUTUMN],
    ["a history file that ends early", "2026-11-02", upTo(AUTUMN, "2026-10-29")],
  ])(
    "[control:B12-S1-SHORT-HISTORY] %s writes no history before a later stored rate, and the next good run leaves no gap",
    async (_name, date, history) => {
      await withEmptyStore("sumdoor_jobs", async (store) => {
        await store.asOwner(sql`insert into public.fx_rates (date, base, quote, rate, provider) values
          ('2026-11-02', 'EUR', 'GBP', 0.8358, 'ecb'), ('2026-11-02', 'EUR', 'USD', 1.1216, 'ecb')`);
        const error = await failureOf(runOn(store, date, AUTUMN, history));
        expect(String(error)).toBe("FxDailyError: fx.daily failed for GBP, USD");
        expect(await store.rows()).toEqual([
          "2026-11-02 EUR GBP 0.8358 ecb",
          "2026-11-02 EUR USD 1.1216 ecb",
        ]);
        await runOn(store, "2026-11-02", AUTUMN);
        expect((await store.rows()).filter((row) => row.includes("GBP"))).toEqual([
          "2026-10-29 EUR GBP 0.83578 ecb",
          "2026-10-30 EUR GBP 0.8338 ecb",
          "2026-10-31 EUR GBP 0.8338 ecb-carry",
          "2026-11-01 EUR GBP 0.8338 ecb-carry",
          "2026-11-02 EUR GBP 0.8358 ecb",
        ]);
      });
    },
  );

  const THREE: PublishedRates = {
    "2026-10-28": { GBP: "0.83785", JPY: "176.1", USD: "1.1101" },
    "2026-10-29": { GBP: "0.83578", JPY: "175.9", USD: "1.113" },
    "2026-10-30": { GBP: "0.8338", JPY: "175.68", USD: "1.1172" },
  };
  const wholeStore = Object.entries(THREE).flatMap(([date, rates]) =>
    Object.entries(rates).map(([quote, rate]) => `${date} EUR ${quote} ${rate} ecb`),
  );

  test("[control:B12-S1-CURRENCY-ISOLATION] a currency that fails leaves the others stored, and the next run recovers it over another run's daily load", async () => {
    await withEmptyStore("sumdoor_jobs", async (store) => {
      await refuseInserts(store, "quote", "JPY");
      const thursday = upTo(THREE, "2026-10-29");
      const { fetch } = fakeEcb({
        history: thursday,
        frankfurter: { "2026-10-29": { GBP: "0.83578", USD: "1.113" } },
      });
      const error = await failureOf(runFxDaily({ date: "2026-10-29" }, store.ctx, { fetch }));
      expect(String(error)).toBe("FxDailyError: fx.daily failed for JPY");
      expect(await store.rows()).toEqual(
        wholeStore.filter((row) => row < "2026-10-30" && !row.includes("JPY")),
      );
      await acceptInserts(store);

      const friday = fakeEcb({ history: THREE, frankfurter: THREE });
      let isOverlapped = false;
      const recovery = await runFxDaily({ date: "2026-10-30" }, store.ctx, {
        fetch: async (input, init) => {
          if (!isOverlapped && !String(input).endsWith(".zip")) {
            isOverlapped = true;
            const concurrent = await runOn(store, "2026-10-30", THREE, upTo(AUTUMN, "2026-10-29"));
            expect(concurrent.backfilled).toEqual([]);
          }
          return friday.fetch(input, init);
        },
      });
      expect(recovery.backfilled).toEqual(["JPY"]);
      expect(await store.rows()).toEqual(wholeStore);
    });
  });

  test("logs each failed currency and step on its own line, and keeps the first error as the cause", async () => {
    await withEmptyStore("sumdoor_jobs", async (store) => {
      await refuseInserts(store, "quote", "JPY");
      const { fetch } = fakeEcb({ history: THREE, frankfurter: THREE });
      const error = await failureOf(
        runFxDaily({ date: "2026-10-30" }, store.ctx, {
          fetch: async (input, init) =>
            String(input).endsWith(".zip")
              ? fetch(input, init)
              : Promise.reject(new TypeError("fetch failed")),
        }),
      );
      expect(store.logs.slice(0, -1)).toEqual([
        {
          event: "fx.daily.step_failed",
          ids: { date: "2026-10-30", failed: "JPY", errorName: "Error", sqlstate: "P0001" },
        },
        {
          event: "fx.daily.step_failed",
          ids: { date: "2026-10-30", failed: "the daily load", errorName: "TypeError" },
        },
      ]);
      expect(store.logs.at(-1)?.event).toBe("fx.daily.failed");
      expect(error).toBeInstanceOf(FxDailyError);
      expect(sqlstateOf(error)).toBe("P0001");
    });
  });

  test("[control:B12-S1-CURRENCY-FRONTIER] a backfill that moves one currency ahead does not hide the day's rates of the others", async () => {
    await withEmptyStore("sumdoor_jobs", async (store) => {
      const thursday = upTo(THREE, "2026-10-29");
      await refuseInserts(store, "quote", "JPY");
      await failureOf(runOn(store, "2026-10-29", thursday));
      await acceptInserts(store);
      const { fetch } = fakeEcb({ history: THREE, frankfurter: THREE });
      const output = await runFxDaily({ date: "2026-10-30" }, store.ctx, { fetch });
      expect([output.backfilled, output.backfillWritten, output.written]).toEqual([["JPY"], 3, 2]);
      expect(await store.rows()).toEqual(wholeStore);
    });
  });
});

function retryOf(date: string) {
  return ["ledger.retry_snapshots", { date }, `ledger.retry_snapshots:${date}:run_fx_daily`];
}

describe("[control:B12-S2-RETRY-TRIGGER] fx.daily: the retry of blocked snapshots (I10, DS-161)", () => {
  test("starts one retry after its load commits, for the latest date it wrote, and none after a run that wrote no row", async () => {
    await withEmptyStore("sumdoor_jobs", async (store) => {
      await runOn(store, "2026-10-31", AUTUMN);
      expect(store.triggered).toEqual([retryOf("2026-10-31")]);
      await runOn(store, "2026-10-31", AUTUMN);
      expect(store.triggered).toHaveLength(1);
    });
  });

  test("starts the retry for the rates it stored, where the run fails at the end", async () => {
    await withEmptyStore("sumdoor_jobs", async (store) => {
      const thursday = upTo(AUTUMN, "2026-10-29");
      await runOn(store, "2026-10-29", thursday);
      await refuseInserts(store, "date", "2026-10-31");
      const error = await failureOf(runOn(store, "2026-11-02", AUTUMN, thursday));
      expect(String(error)).toBe("FxDailyError: fx.daily failed for the daily load");
      expect(store.triggered).toEqual([retryOf("2026-10-29"), retryOf("2026-10-30")]);
    });
  });

  test("a session failure before any write starts no retry", async () => {
    await withEmptyStore("sumdoor_jobs", async (store) => {
      const reason = new Error("lock wait cancelled");
      const ctx = {
        ...store.ctx,
        withSessionLock: async () => {
          throw reason;
        },
      };
      const source = fakeEcb({ history: AUTUMN, frankfurter: AUTUMN });
      const error = await failureOf(runFxDaily({ date: "2026-10-30" }, ctx, source));
      expect(await store.rows()).toEqual([]);
      expect(store.triggered).toEqual([]);
      expect(error).toMatchObject({
        name: "FxDailyError",
        failed: ["the session lock"],
        cause: reason,
      });
    });
  });

  test("names the retry that it cannot start, and keeps the rates", async () => {
    await withEmptyStore("sumdoor_jobs", async (store) => {
      const { fetch } = fakeEcb({ history: AUTUMN, frankfurter: AUTUMN });
      const ctx: typeof store.ctx = {
        ...store.ctx,
        triggerTask: async () => {
          throw new Error("queue unavailable");
        },
      };
      const error = await failureOf(runFxDaily({ date: "2026-10-30" }, ctx, { fetch }));
      expect(String(error)).toBe("FxDailyError: fx.daily failed for the snapshot retry");
      expect(await store.rows()).toHaveLength(4);
    });
  });

  test("I10_missing_rate_blocks: a blocked row takes its snapshot in the first run whose load lands its rate, and a second retry changes nothing", async () => {
    await withEmptyStore("sumdoor_jobs", async (store) => {
      const { spaceId } = await mintSpace(store.tx, "GBP");
      const accountId = await mintAccount(store.tx, spaceId, "USD");
      const row = { spaceId, accountId, currency: "USD", amountMinor: -10_000 };
      const friday = await insertRow(store.tx, { ...row, bookedDate: "2026-10-30" });
      const saturday = await insertRow(store.tx, { ...row, bookedDate: "2026-10-31" });
      const snapshots = async () => [
        await storedSnapshot(store.tx, friday),
        await storedSnapshot(store.tx, saturday),
      ];
      const retry = retryRunIn(store.tx, "sumdoor_jobs", { healthy: [spaceId] });
      const runWithRetry = (date: string) =>
        runFxDaily(
          { date },
          {
            ...store.ctx,
            triggerTask: async (taskId, payload) => {
              await runRetry(TASK_PAYLOADS["ledger.retry_snapshots"].parse(payload), retry.ctx);
              return { mode: "inline", runId: "run_retry", taskId };
            },
          },
          { fetch: fakeEcb({ history: AUTUMN, frankfurter: upTo(AUTUMN, date) }).fetch },
        );

      await runWithRetry("2026-10-29");
      expect(await snapshots()).toEqual([NO_SNAPSHOT, NO_SNAPSHOT]);

      const atFriday = { baseAmountMinor: -7463, baseCurrency: "GBP", fxRate: "0.7463301110" };
      await runWithRetry("2026-10-30");
      expect(await snapshots()).toEqual([{ ...atFriday, fxRateDate: "2026-10-30" }, NO_SNAPSHOT]);
      await runWithRetry("2026-10-31");
      const both = [
        { ...atFriday, fxRateDate: "2026-10-30" },
        { ...atFriday, fxRateDate: "2026-10-31" },
      ];
      expect(await snapshots()).toEqual(both);

      const eventsBefore = retry.events.length;
      await runRetry({ date: "2026-10-31" }, retry.ctx);
      expect(retry.events).toHaveLength(eventsBefore);
      expect(await snapshots()).toEqual(both);
    });
  });
});

describe("fx.daily: its commits (ADR 0005 D1)", () => {
  const OLD: PublishedRates = { "1998-06-02": { KES: "70.12345678", UGX: "1.25e-5" } };
  let database: Database;
  let owner: Database;

  beforeAll(() => {
    database = createDatabase(DATABASE_URL);
    owner = createDatabase(loginAs("postgres", "postgres"), { max: 1 });
  });

  afterAll(async () => {
    await database.$client.end({ timeout: 1 });
    await owner.$client.end({ timeout: 1 });
  });

  test.each(["succeeds", "fails"] as const)(
    "a session failure after commit still starts the snapshot retry when dispatch %s",
    async (dispatch) => {
      const logs: JobLogEntry[] = [];
      const retries: unknown[] = [];
      const ctx = createInlineExplicitContext({
        database,
        correlationId: "run_fx_daily",
        signal: new AbortController().signal,
        log: { info: (entry) => logs.push(entry), error: (entry) => logs.push(entry) },
        callApi: async () => null,
        triggerChildrenAndWait: async () => ({ outcomes: [], failedEntityIds: [] }),
        triggerTask: async (taskId, payload, options) => {
          retries.push([taskId, payload, options?.idempotencyKey]);
          if (dispatch === "fails") throw new Error("queue unavailable");
          return { mode: "inline", runId: "retry", taskId };
        },
      });
      const date = "1998-06-02";
      const rates = and(eq(fxRates.date, date), inArray(fxRates.quote, ["KES", "UGX"]));
      const stored = () => owner.select({ quote: fxRates.quote }).from(fxRates).where(rates);
      const disconnectOnUnlock: typeof ctx.withSessionLock = (key, work) =>
        ctx.withSessionLock(key, async (transact) => {
          const result = await work(transact);
          const [row] = await transact((db) => db.execute(sql`select pg_backend_pid() as pid`));
          if (typeof row?.pid !== "number") throw new Error("Missing job PID");
          await owner.execute(sql`select pg_terminate_backend(${row.pid}, 1000)`);
          return result;
        });
      expect(await stored()).toEqual([]);
      try {
        const error = await failureOf(
          runFxDaily(
            { date: "1998-06-03" },
            { ...ctx, withSessionLock: disconnectOnUnlock },
            fakeEcb({ history: OLD, frankfurter: OLD }),
          ),
        );
        expect(await stored()).toHaveLength(2);
        expect(retries).toEqual([retryOf(date)]);
        const failed =
          dispatch === "fails" ? ["the session lock", "the snapshot retry"] : ["the session lock"];
        expect(error).toBeInstanceOf(FxDailyError);
        expect(error).toMatchObject({ failed, cause: expect.any(JobSessionLockLostError) });
        expect(logs.slice(0, -1).map((log) => log.ids?.failed)).toEqual(failed);
        expect(logs.at(-1)).toMatchObject({
          event: "fx.daily.failed",
          ids: { backfillWritten: 2, failed },
        });
      } finally {
        await owner.delete(fxRates).where(rates);
      }
    },
  );

  test("history and latest precede the lock, while range requests use the locked dates", async () => {
    await withEmptyStore("sumdoor_jobs", async (store) => {
      const thursday = upTo(AUTUMN, "2026-10-29");
      const source = fakeEcb({ history: thursday, frankfurter: AUTUMN });
      const events: string[] = [];
      await runFxDaily(
        { date: "2026-11-02" },
        {
          ...store.ctx,
          withSessionLock: (key, work) =>
            store.ctx.withSessionLock(key, async (transact) => {
              events.push("locked");
              const result = await work(transact);
              events.push("released");
              return result;
            }),
        },
        {
          fetch: (input, init) => {
            const url = new URL(String(input));
            events.push(
              url.pathname.endsWith(".zip")
                ? "history"
                : url.searchParams.has("date")
                  ? "latest"
                  : "between",
            );
            return source.fetch(input, init);
          },
        },
      );
      expect(events).toEqual(["history", "latest", "locked", "between", "released"]);
    });
  });

  test("[control:FX-570-OVERLAP] overlapping runs on an empty currency leave no gap after a short history and a failed backfill", async () => {
    const monday = { "1998-06-01": { KES: "70" } };
    const week = { ...monday, "1998-06-02": { KES: "71" }, "1998-06-03": { KES: "72" } };
    const dates = async () =>
      (
        await owner
          .select({ date: fxRates.date })
          .from(fxRates)
          .where(eq(fxRates.quote, "KES"))
          .orderBy(fxRates.date)
      ).map(({ date }) => date);
    const queued = Promise.withResolvers<void>();
    const run = (date: string, history: PublishedRates | null) => {
      const source = fakeEcb({ history: history ?? {}, frankfurter: week });
      const ctx = createInlineExplicitContext({
        database,
        correlationId: crypto.randomUUID(),
        log: { info: () => {}, error: () => {} },
        signal: new AbortController().signal,
        triggerTask: async (taskId) => ({ mode: "inline", runId: "retry", taskId }),
        callApi: async () => {
          throw new Error("unexpected API call");
        },
        triggerChildrenAndWait: async () => {
          throw new Error("unexpected child task");
        },
      });
      return runFxDaily(
        { date },
        {
          ...ctx,
          withSessionLock: (key, work) => {
            const result = ctx.withSessionLock(key, work);
            if (history === null) queued.resolve();
            return result;
          },
        },
        {
          fetch: async (input, init) =>
            history === null && String(input).endsWith(".zip")
              ? new Response("gone", { status: 503 })
              : source.fetch(input, init),
        },
      );
    };
    expect(await dates()).toEqual([]);
    const runs: Promise<unknown>[] = [];
    try {
      await owner.transaction(async (tx) => {
        await tx.execute(sql`lock table public.fx_rates in share mode`);
        const waitForRun = async () => {
          const deadline = Date.now() + 2000;
          do {
            const [row] = await tx.execute(sql`select pid from pg_locks
              where not granted and pg_backend_pid() = any(pg_blocking_pids(pid))`);
            if (typeof row?.pid === "number") return row.pid;
            await Bun.sleep(10);
          } while (Date.now() < deadline);
          throw new Error("the FX run never waited for the table or the first writer");
        };
        runs.push(failureOf(run("1998-06-01", monday)));
        await waitForRun();
        runs.push(failureOf(run("1998-06-03", null)));
        await Promise.race([queued.promise, ...runs]);
        const [lock] = await tx.execute(
          sql`select pg_try_advisory_xact_lock(hashtextextended('job:fx.daily', 0)) as available`,
        );
        expect(lock?.available).toBe(false);
      });
      const [first, second] = await Promise.all(runs);
      expect(first).toBeNull();
      expect(String(second)).toBe("FxDailyError: fx.daily failed for the ECB history");
      const [lock] = await owner.execute(
        sql`select pg_try_advisory_xact_lock(hashtextextended('job:fx.daily', 0)) as available`,
      );
      expect(lock?.available).toBe(true);
      const afterOverlap = await dates();
      await run("1998-06-03", week);
      expect({ afterOverlap, afterRetry: await dates() }).toEqual({
        afterOverlap: Object.keys(week),
        afterRetry: Object.keys(week),
      });
    } finally {
      await Promise.all(runs);
      await owner
        .delete(fxRates)
        .where(and(eq(fxRates.quote, "KES"), inArray(fxRates.date, Object.keys(week))));
    }
  });

  test("dispatched inline it commits each currency on its own, so a failed one does not roll back the others", async () => {
    const source = fakeEcb({ history: OLD, frankfurter: OLD });
    const retries: unknown[] = [];
    const dispatcher = createJobDispatcher({
      database,
      env: { NODE_ENV: "test" },
      bodies: {
        "fx.daily": {
          transactionMode: "explicit",
          run: (payload, ctx) => {
            let calls = 0;
            return runFxDaily(
              TASK_PAYLOADS["fx.daily"].parse(payload),
              {
                ...ctx,
                withSessionLock: (key, work) =>
                  ctx.withSessionLock(key, (transact) =>
                    work((step) =>
                      transact(async (db) => {
                        calls += 1;
                        if (calls === 3) await db.execute(sql`select 1 / 0`);
                        return step(db);
                      }),
                    ),
                  ),
              },
              {
                fetch: async (input, init) =>
                  String(input).endsWith(".zip")
                    ? source.fetch(input, init)
                    : new Response("gone", { status: 503 }),
              },
            );
          },
        },
        "ledger.retry_snapshots": {
          transactionMode: "explicit",
          run: async (payload) => retries.push(payload),
        },
      },
      logger: { info: () => {}, error: () => {} },
    });
    try {
      const error = await failureOf(dispatcher.dispatchNow("fx.daily", { date: "1998-06-02" }));
      expect(retries).toEqual([{ date: "1998-06-02" }]);
      expect(String(error)).toBe("FxDailyError: fx.daily failed for UGX, the daily load");
      expect(
        await owner
          .select({ quote: fxRates.quote, rate: fxRates.rate })
          .from(fxRates)
          .where(eq(fxRates.date, "1998-06-02")),
      ).toEqual([{ quote: "KES", rate: "70.1234567800" }]);
    } finally {
      await owner.delete(fxRates).where(eq(fxRates.date, "1998-06-02"));
    }
  });
});
