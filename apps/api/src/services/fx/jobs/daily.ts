import { currencies, fxRates } from "@sumdoor/db";
import type { TaskPayload } from "@sumdoor/jobs";
import { nextDay, type Publication, type RateDay, rateDaysToWrite } from "@sumdoor/ledger/fx";
import { eq, max, min, sql } from "drizzle-orm";

import { sqlstateOf } from "../../../api/sqlstate";
import { today } from "../../../api/today";
import type { ExplicitJobContext, LockedDb, LockedTransaction } from "../../jobs/context";
import { type EcbHistory, readEcbHistory } from "../ecb-history";
import { createFrankfurterClient, type FrankfurterClient } from "../frankfurter";
import { type FetchLike, FX_BASE_CURRENCY, quotableCurrencies } from "../publication-rate";

export type { FetchLike } from "../publication-rate";

const ROWS_PER_INSERT = 2000;

type StoredSpan = {
  readonly earliest: string;
  readonly latest: string;
  readonly latestPublished: string;
};
type StoredSpans = ReadonlyMap<string, StoredSpan>;
type WriteCounts = { readonly written: number; readonly carried: number };
type RateWriter = (days: readonly RateDay[]) => Promise<WriteCounts>;
type Failure = { readonly failed: string; readonly error: unknown };

export type FxDailyOutput = {
  readonly date: string;
  readonly publishedDate: string | null;
  readonly written: number;
  readonly carried: number;
  readonly currencies: readonly string[];
  readonly backfilled: readonly string[];
  readonly backfillWritten: number;
  readonly backfillCarried: number;
  readonly unknownSeries: number;
};

/** Ends a run whose other currencies are stored, naming each currency or step that failed (ADR 0005 D4). */
export class FxDailyError extends Error {
  override readonly name = "FxDailyError";
  readonly failed: readonly string[];

  constructor(failures: readonly [Failure, ...Failure[]]) {
    const failed = failures.map((failure) => failure.failed);
    super(`fx.daily failed for ${failed.join(", ")}`, { cause: failures[0].error });
    this.failed = failed;
  }
}

async function readStoredSpans(db: LockedDb): Promise<StoredSpans> {
  const rows = await db
    .select({
      quote: fxRates.quote,
      earliest: min(fxRates.date),
      latest: max(fxRates.date),
      latestPublished: sql<
        string | null
      >`max(${fxRates.date}) filter (where ${eq(fxRates.provider, "ecb")})`,
    })
    .from(fxRates)
    .where(eq(fxRates.base, FX_BASE_CURRENCY))
    .groupBy(fxRates.quote);
  return new Map(
    rows.flatMap(({ quote, earliest, latest, latestPublished }) =>
      earliest === null || latest === null
        ? []
        : [[quote, { earliest, latest, latestPublished: latestPublished ?? latest }] as const],
    ),
  );
}

async function insertRates(
  db: LockedDb,
  days: readonly RateDay[],
): Promise<{ readonly counts: WriteCounts; readonly dates: ReadonlySet<string> }> {
  const rows = days.flatMap(({ date, provider, rates }) =>
    [...rates].map(([quote, rate]) => ({ date, base: FX_BASE_CURRENCY, quote, rate, provider })),
  );
  let written = 0;
  let carried = 0;
  const dates = new Set<string>();
  for (let at = 0; at < rows.length; at += ROWS_PER_INSERT) {
    const inserted = await db
      .insert(fxRates)
      .values(rows.slice(at, at + ROWS_PER_INSERT))
      .onConflictDoNothing({ target: [fxRates.date, fxRates.base, fxRates.quote] })
      .returning({ provider: fxRates.provider, date: fxRates.date });
    const published = inserted.filter((row) => row.provider === "ecb").length;
    written += published;
    carried += inserted.length - published;
    for (const { date } of inserted) dates.add(date);
  }
  return { counts: { written, carried }, dates };
}

function sumCounts(counts: readonly WriteCounts[]): WriteCounts {
  return counts.reduce(
    (total, { written, carried }) => ({
      written: total.written + written,
      carried: total.carried + carried,
    }),
    { written: 0, carried: 0 },
  );
}

async function backfillHistory(
  transact: LockedTransaction,
  storeRates: RateWriter,
  history: EcbHistory,
  runDate: string,
): Promise<{
  readonly backfilled: readonly string[];
  readonly counts: WriteCounts;
  readonly failures: readonly Failure[];
}> {
  const stored = await transact(readStoredSpans);
  const backfilled: string[] = [];
  const counts: WriteCounts[] = [];
  const failures: Failure[] = [];
  const lastDate = history.publications.filter(({ date }) => date <= runDate).at(-1)?.date;
  for (const [quote, firstDate] of [...history.firstDates].sort(([a], [b]) => (a < b ? -1 : 1))) {
    const span = stored.get(quote);
    if (firstDate > runDate || (span !== undefined && span.earliest <= firstDate)) continue;
    if (span !== undefined && (lastDate === undefined || lastDate < span.latestPublished)) {
      failures.push({
        failed: quote,
        error: new Error(`The ECB history ends before the last stored publication of ${quote}`),
      });
      continue;
    }
    const days = rateDaysToWrite({
      publications: history.publications,
      runDate,
      startDates: new Map([[quote, firstDate]]),
    });
    try {
      counts.push(await storeRates(days));
      backfilled.push(quote);
    } catch (error) {
      failures.push({ failed: quote, error });
    }
  }
  return { backfilled, counts: sumCounts(counts), failures };
}

function startDatesFrom(
  publications: readonly Publication[],
  latest: Publication,
  stored: StoredSpans,
): ReadonlyMap<string, string> {
  const quotes = new Set(publications.flatMap(({ rates }) => [...rates.keys()]));
  return new Map(
    [...quotes].map((quote) => {
      const span = stored.get(quote);
      return [quote, span === undefined ? latest.date : nextDay(span.latest)] as const;
    }),
  );
}

async function publicationsToLoad(
  client: FrankfurterClient,
  latest: Publication,
  stored: StoredSpans,
  runDate: string,
): Promise<readonly Publication[]> {
  const earliestFrontier = (quotes: Iterable<string>) =>
    [...quotes].flatMap((quote) => stored.get(quote)?.latestPublished ?? []).sort()[0];

  const absent = [...stored].filter(([quote]) => !latest.rates.has(quote));
  const absentQuotes = absent.map(([quote]) => quote).sort();
  const absentFrom = earliestFrontier(absentQuotes);
  const absentPublications =
    absentFrom === undefined || absentFrom > runDate
      ? []
      : await client.between({ from: absentFrom, to: runDate, quotes: absentQuotes });
  const behind = absent.filter(([quote, span]) =>
    absentPublications.some(({ date, rates }) => rates.has(quote) && date > span.latest),
  );

  const from = earliestFrontier([...latest.rates.keys(), ...behind.map(([quote]) => quote)]);
  if (from === undefined || from >= latest.date) return [latest];
  return client.between({ from, to: runDate });
}

async function loadPublications(
  transact: LockedTransaction,
  storeRates: RateWriter,
  client: FrankfurterClient,
  latest: Publication,
  runDate: string,
): Promise<{
  readonly publishedDate: string;
  readonly currencies: readonly string[];
  readonly counts: WriteCounts;
}> {
  const stored = await transact(readStoredSpans);
  const publications = await publicationsToLoad(client, latest, stored, runDate);
  const days = rateDaysToWrite({
    publications,
    runDate,
    startDates: startDatesFrom(publications, latest, stored),
  });
  const counts: WriteCounts[] = [];
  for (const day of days) {
    counts.push(await storeRates([day]));
  }
  return {
    publishedDate: latest.date,
    currencies: [...latest.rates.keys()].sort(),
    counts: sumCounts(counts),
  };
}

/**
 * Daily fx.daily body: backfills each currency from the ECB's history file, then loads the later
 * publications and carries the days the ECB skipped (ADR 0003 D3, ADR 0012 D4, ADR 0005 D1).
 * After a commit of at least one rate it starts the retry of the blocked FX snapshots (I10).
 */
export async function runFxDaily(
  payload: TaskPayload<"fx.daily">,
  ctx: ExplicitJobContext,
  deps?: { readonly fetch?: FetchLike },
): Promise<FxDailyOutput> {
  const runDate = payload.date ?? today("Etc/UTC");
  const codes = await ctx.withTransaction((db) =>
    db.select({ code: currencies.code }).from(currencies),
  );
  const source = {
    fetch: deps?.fetch ?? fetch,
    signal: ctx.signal,
    quotable: quotableCurrencies(codes.map((row) => row.code)),
  };

  const failures: Failure[] = [];
  const attempt = async <R>(failed: string, step: () => Promise<R>): Promise<R | null> => {
    try {
      return await step();
    } catch (error) {
      failures.push({ failed, error });
      return null;
    }
  };

  const client = createFrankfurterClient(source);
  const [file, latest] = await Promise.allSettled([readEcbHistory(source), client.latest(runDate)]);
  const history = file.status === "fulfilled" ? file.value : null;
  if (file.status === "rejected") failures.push({ failed: "the ECB history", error: file.reason });

  const writtenDates = new Set<string>();
  const results: {
    backfill: Awaited<ReturnType<typeof backfillHistory>> | null;
    load: Awaited<ReturnType<typeof loadPublications>> | null;
  } = { backfill: null, load: null };
  const writeRates = async (transact: LockedTransaction) => {
    const storeRates: RateWriter = async (days) => {
      const { counts, dates } = await transact((db) => insertRates(db, days));
      for (const date of dates) writtenDates.add(date);
      return counts;
    };

    if (history !== null) {
      results.backfill = await attempt("the backfill", () =>
        backfillHistory(transact, storeRates, history, runDate),
      );
      failures.push(...(results.backfill?.failures ?? []));
    }
    results.load = await attempt("the daily load", async () => {
      if (latest.status === "rejected") throw latest.reason;
      return loadPublications(transact, storeRates, client, latest.value, runDate);
    });
  };
  await attempt("the session lock", () => ctx.withSessionLock("fx.daily", writeRates));

  const latestWritten = [...writtenDates].sort().at(-1);
  if (latestWritten !== undefined) {
    await attempt("the snapshot retry", () =>
      ctx.triggerTask(
        "ledger.retry_snapshots",
        { date: latestWritten },
        { idempotencyKey: `ledger.retry_snapshots:${latestWritten}:${ctx.correlationId}` },
      ),
    );
  }

  const { backfill, load } = results;
  const output: FxDailyOutput = {
    date: runDate,
    publishedDate: load?.publishedDate ?? null,
    written: load?.counts.written ?? 0,
    carried: load?.counts.carried ?? 0,
    currencies: load?.currencies ?? [],
    backfilled: backfill?.backfilled ?? [],
    backfillWritten: backfill?.counts.written ?? 0,
    backfillCarried: backfill?.counts.carried ?? 0,
    unknownSeries: history?.unknownSeries.length ?? 0,
  };
  const { publishedDate, ...counted } = output;
  const ids = { ...counted, ...(publishedDate === null ? {} : { publishedDate }) };
  const [first, ...rest] = failures;
  if (first !== undefined) {
    for (const { failed, error } of failures) {
      const sqlstate = sqlstateOf(error);
      ctx.log.error({
        event: "fx.daily.step_failed",
        ids: {
          date: runDate,
          failed,
          errorName: error instanceof Error ? error.name : "UnknownError",
          ...(sqlstate === null ? {} : { sqlstate }),
        },
      });
    }
    ctx.log.error({
      event: "fx.daily.failed",
      ids: { ...ids, failed: failures.map(({ failed }) => failed) },
    });
    throw new FxDailyError([first, ...rest]);
  }
  ctx.log.info({ event: "fx.daily.completed", ids });
  return output;
}
