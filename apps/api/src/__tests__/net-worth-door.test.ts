import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { accountBalancesDaily, accounts, baseCurrencyRuns } from "@sumdoor/db/schema";
import { SEEDED_TODAY } from "@sumdoor/supabase";
import { sql } from "drizzle-orm";

import { asService } from "../api/roles";
import { MAX_LIST_RESPONSE_CHARS } from "../mcp/limits";
import { NET_WORTH_READ } from "../services/insights/net-worth";
import { appRouter } from "../trpc/routers/_app";
import { dataOf, DOORS, type FourDoors, openFourDoors, type Person, refusalOf } from "./four-doors";
import { contextFor, loginAs, openDatabase, SEED_PAT_READ, withPinnedDay } from "./harness";

const PROCEDURE = "reports.netWorth";
const AXIS = { asOf: SEEDED_TODAY, from: "2025-10-31" };
const LONG_AGO = "2020-01-01";
const database = openDatabase();

let doors: FourDoors;
const people: Person[] = [];

const pinned = <T>(run: () => Promise<T>) => withPinnedDay(SEEDED_TODAY, run);

async function person(label: string): Promise<Person> {
  const minted = await doors.mintPerson(label, { homeCountry: "GB", baseCurrency: "GBP" });
  people.push(minted);
  return minted;
}

beforeAll(async () => {
  doors = await openFourDoors(database);
});
afterAll(async () => {
  for (const { user } of people) await user.drop();
  await doors.close();
  await database.$client.end();
});

async function addAccount(
  { spaceId }: Person,
  change: Partial<typeof accounts.$inferInsert> = {},
): Promise<void> {
  await asService(database, "read write", (tx) =>
    tx.insert(accounts).values({
      spaceId,
      name: `Account ${crypto.randomUUID()}`,
      kind: "savings",
      classification: "asset",
      currency: "GBP",
      historyCompleteFrom: LONG_AGO,
      ...change,
    }),
  );
}

async function onEachDoor(bearer: string, input?: Readonly<Record<string, unknown>>) {
  const answers = [];
  for (const door of DOORS) {
    answers.push(dataOf(await doors.call(door, { bearer, procedure: PROCEDURE, input })));
  }
  const [first] = answers;
  expect(answers).toEqual(DOORS.map(() => first));
  return first;
}

describe("reports.netWorth answers one JSON on tRPC, REST, MCP and the CLI", () => {
  test("[control:B08-S4-DOORS] each state reads back, with the range given and left out", async () => {
    await pinned(async () => {
      const who = await person("net-worth");
      const key = await doors.mintKey(who, ["read"]);
      expect(await onEachDoor(key)).toEqual({ state: "empty" });

      await addAccount(who, { currentMinor: null });
      expect(await onEachDoor(key)).toEqual({
        state: "not_available",
        reason: "no_balance",
        detail: "no_balance: 1",
      });

      await addAccount(who, { currentMinor: 125_050, historyCompleteFrom: "2026-05-01" });
      await addAccount(who, { currentMinor: 42_500, classification: "liability" });
      const partial = {
        state: "partial",
        data: {
          ...AXIS,
          total: { amountMinor: 82_550, currency: "GBP" },
          earliestCompleteFrom: LONG_AGO,
        },
        completeFrom: "2026-05-01",
        reason: "no_balance",
        detail: "no_balance: 3, history_shallow: 1",
      };
      expect(await onEachDoor(key)).toMatchObject(partial);
      expect(await onEachDoor(key, { range: "1Y" })).toMatchObject(partial);
      expect(await onEachDoor(who.jwt)).toMatchObject(partial);

      const settled = await person("net-worth-ready");
      await addAccount(settled, { currentMinor: 7 });
      expect(await onEachDoor(await doors.mintKey(settled, ["read"]))).toMatchObject({
        state: "partial",
        reason: "no_balance",
        data: {
          ...AXIS,
          total: { amountMinor: 7, currency: "GBP" },
          earliestCompleteFrom: LONG_AGO,
        },
      });
    });
  });

  test("[control:S2-RANGES] all four Doors clamp calendar months, agree on every range and preserve the default", async () => {
    await pinned(async () => {
      const owner = await person("worth-ranges");
      const key = await doors.mintKey(owner, ["reports.read", "accounts.read"]);
      const id = crypto.randomUUID();
      await addAccount(owner, {
        id,
        name: "Daily",
        wrapperCode: "gb.isa.cash",
        currentMinor: 700,
        historyCompleteFrom: "2026-10-30",
      });
      await asService(database, "read write", (tx) =>
        tx.insert(accountBalancesDaily).values(
          ["2026-10-30", SEEDED_TODAY].map((date) => ({
            spaceId: owner.spaceId,
            accountId: id,
            date,
            currency: "GBP",
            source: "derived" as const,
            balanceMinor: 700,
          })),
        ),
      );
      const initial = await onEachDoor(key);
      for (const [range, from] of [
        ["1M", "2026-09-30"],
        ["3M", "2026-07-31"],
        ["1Y", AXIS.from],
        ["All", "2026-10-30"],
      ] as const) {
        const report = await onEachDoor(key, { range });
        const cli = await doors.cli(key, ["reports", "net-worth", "--range", range, "--json"]);
        expect(cli.exitCode).toBe(0);
        expect(JSON.parse(cli.stdout)).toEqual(report);
        expect(report).toMatchObject({
          state: range === "All" ? "ready" : "partial",
          data: {
            from,
            asOf: SEEDED_TODAY,
            basis: "report_date",
            total: { amountMinor: 700, currency: "GBP" },
            accounts: [{ name: "Daily", accountId: id, source: "current" }],
            groups: [{ group: "cash", liquidity: "instant", netWorthMinor: 700 }],
          },
        });
        if (range === "1Y") expect(report).toEqual(initial);
        if (range === "All")
          expect(report).toMatchObject({
            data: {
              change: { state: "ready", deltaMinor: 0 },
              series: [
                { date: from, netWorthMinor: 700 },
                { date: SEEDED_TODAY, netWorthMinor: 700 },
              ],
            },
          });
        else
          expect(report).toMatchObject({
            reason: "history_shallow",
            completeFrom: "2026-10-30",
            data: {
              series: [
                {
                  date: from,
                  through: "2026-10-29",
                  state: "not_available",
                  reason: "history_shallow",
                },
                { state: "ready" },
                { state: "ready" },
              ],
            },
          });
      }
      expect(
        dataOf(
          await doors.call("rest", {
            bearer: key,
            procedure: "accounts.history",
            input: { id, from: "2026-10-30", to: SEEDED_TODAY },
          }),
        ),
      ).toMatchObject({
        data: {
          days: [
            { date: "2026-10-30", source: "derived", balance: { amountMinor: 700 } },
            { date: SEEDED_TODAY, source: "derived", balance: { amountMinor: 700 } },
          ],
        },
      });
      expect(
        dataOf(
          await doors.call("rest", {
            bearer: key,
            procedure: "fx.ratesConvert",
            input: { amountMinor: 700, currency: "GBP", to: "GBP", date: SEEDED_TODAY },
          }),
        ),
      ).toMatchObject({
        data: { amountMinor: 700, rateDate: SEEDED_TODAY, currency: "GBP" },
      });
      expect((await doors.cli(key, ["reports", "net-worth", "--help"])).stdout).toContain(
        "1M, 3M, 1Y or All",
      );
    });
  });

  test("[control:S2-STATUS] each Door reports the previous Base currency while updating and after a failure", async () => {
    await pinned(async () => {
      const owner = await person("worth-switch");
      const key = await doors.mintKey(owner, ["reports.read"]);
      await addAccount(owner, { currentMinor: 700, historyCompleteFrom: null });
      const id = crypto.randomUUID();
      await asService(database, "read write", (tx) =>
        tx
          .insert(baseCurrencyRuns)
          .values({ id, spaceId: owner.spaceId, fromCurrency: "GBP", toCurrency: "EUR" }),
      );
      const total = { amountMinor: 700, currency: "GBP" };
      expect(await onEachDoor(key)).toMatchObject({
        state: "partial",
        data: { total, currencySwitch: { status: "updating", to: "EUR" } },
      });
      await asService(database, "read write", (tx) =>
        tx.execute(
          sql`update public.base_currency_runs set status='failed',finished_at=now() where id=${id}`,
        ),
      );
      expect(await onEachDoor(key)).toMatchObject({
        state: "partial",
        data: { total, currencySwitch: { status: "failed", to: "EUR" } },
      });
    });
  });

  test("[control:S2-LONG] MCP marks the shortened series and retains the headline, change and coverage", async () => {
    await pinned(async () => {
      const owner = await person("worth-long");
      const key = await doors.mintKey(owner, ["reports.read"]);
      const id = crypto.randomUUID();
      await addAccount(owner, { id, currentMinor: 0, historyCompleteFrom: AXIS.from });
      await asService(database, "read write", (tx) =>
        tx.execute(sql`
        insert into public.account_balances_daily(space_id,account_id,date,balance_minor,currency,source)
        select ${owner.spaceId},${id},${AXIS.from}::date+n,0,'GBP','derived'
        from generate_series(0,${SEEDED_TODAY}::date-${AXIS.from}::date) n`),
      );
      const call = { bearer: key, procedure: PROCEDURE };
      const full = NET_WORTH_READ.parse(dataOf(await doors.call("rest", call)));
      if (full.state !== "ready" || !full.data.series) throw new Error("daily series missing");
      expect(full.data.series).toHaveLength(366);
      const response = dataOf(await doors.call("mcp", call));
      expect(JSON.stringify(response).length).toBeLessThanOrEqual(MAX_LIST_RESPONSE_CHARS);
      expect(response).toMatchObject({
        state: "ready",
        meta: { truncated: true },
        data: {
          total: full.data.total,
          coverage: full.data.coverage,
          change: full.data.change,
          groups: full.data.groups,
        },
      });
      const short = NET_WORTH_READ.parse(response);
      if (short.state !== "ready" || !short.data.series)
        throw new Error("truncated series missing");
      const count = short.data.series.length;
      expect(count).toBeLessThan(366);
      expect(short.data.series).toEqual(full.data.series.slice(0, count));
      expect(response).toMatchObject({ meta: { returnedItems: count } });
    });
  });

  test("[control:S2-INVALID] all Doors reject an unsupported range", async () => {
    const key = await doors.mintKey(await person("net-worth-range"), ["read"]);
    for (const door of DOORS) {
      const answer = await doors.call(door, {
        bearer: key,
        procedure: PROCEDURE,
        input: { range: "2M" },
      });
      expect(refusalOf(answer)).toMatchObject({ code: "BAD_REQUEST" });
    }
  });

  test("[control:B08-S4-CLI] --table prints the word of a state with no data, and never a 0", async () => {
    await pinned(async () => {
      const who = await person("net-worth-table");
      const key = await doors.mintKey(who, ["read"]);
      const table = async () =>
        (await doors.cli(key, ["--table", "reports", "net-worth", "--range", "1Y"])).stdout;
      expect(await table()).toBe("empty\n");
      await addAccount(who, { currentMinor: null });
      expect(await table()).toBe("not_available\n");
      await addAccount(who, { currentMinor: 7 });
      expect(await table()).toMatch(/^state +partial *$/m);
      expect(await table()).toMatch(/^data\.total\.amountMinor +7 *$/m);
    });
  });
});

describe("who can read the net worth", () => {
  test("[control:S2-SCOPES] only accounts.read reveals Account details and a Platform Admin stays in their Space", async () => {
    await pinned(async () => {
      const owner = await person("worth-private");
      const id = crypto.randomUUID();
      const name = "Private savings";
      await addAccount(owner, {
        id,
        name,
        currentMinor: 80,
        historyCompleteFrom: SEEDED_TODAY,
        wrapperCode: "gb.isa.cash",
      });
      await asService(database, "read write", (tx) =>
        tx.insert(accountBalancesDaily).values({
          spaceId: owner.spaceId,
          accountId: id,
          currency: "GBP",
          date: SEEDED_TODAY,
          balanceMinor: 80,
          source: "derived",
        }),
      );
      const input = { range: "All" } as const;
      const wide = await onEachDoor(owner.jwt, input);
      expect(wide).toMatchObject({
        state: "ready",
        data: {
          accounts: [{ name, accountId: id }],
          series: [{ accounts: [{ name, accountId: id }] }],
        },
      });
      const key = await doors.mintKey(owner, ["reports.read"]);
      const restricted = await onEachDoor(key, input);
      expect(restricted).toMatchObject({
        state: "ready",
        data: {
          total: { amountMinor: 80 },
          groups: [{ group: "cash", netWorthMinor: 80 }],
          series: [{ netWorthMinor: 80 }],
        },
      });
      for (const text of [name, id, "accountId", '"accounts"'])
        expect(JSON.stringify(restricted)).not.toContain(text);
      const other = await person("worth-admin");
      const admin = openDatabase(loginAs("postgres", "postgres"));
      try {
        await admin.execute(
          sql`insert into private.platform_admin(user_id,capabilities) values (${other.user.id},array['governance'])`,
        );
        expect(await onEachDoor(other.jwt, input)).toEqual({ state: "empty" });
        await addAccount(other, { currentMinor: 3, historyCompleteFrom: SEEDED_TODAY });
        expect(await onEachDoor(other.jwt, input)).toMatchObject({
          data: { total: { amountMinor: 3 } },
        });
      } finally {
        await admin.$client.end();
      }
      const anonymous = appRouter.createCaller(contextFor(database, null));
      await expect(anonymous.reports.netWorth(input)).rejects.toMatchObject({
        code: "UNAUTHORIZED",
      });
      expect(await onEachDoor(owner.jwt, input)).toEqual(wide);
    });
  });
  test("[control:B08-S4-PERSONAS] the seeded pat-read key reads its owner's Space, another User reads nothing of it, and a key with no reports Scope is refused", async () => {
    await pinned(async () => {
      const call = { bearer: SEED_PAT_READ, procedure: PROCEDURE };
      const seeded = NET_WORTH_READ.parse(dataOf(await doors.call("rest", call)));
      for (const door of ["trpc", "cli"] as const) {
        expect(dataOf(await doors.call(door, call))).toEqual(seeded);
      }
      if (seeded.state !== "partial") throw new Error("expected seeded coverage");
      expect(dataOf(await doors.call("mcp", call))).toMatchObject({
        state: "partial",
        reason: seeded.reason,
        data: {
          total: seeded.data.total,
          coverage: seeded.data.coverage,
          groups: seeded.data.groups,
        },
      });
      expect(seeded).toMatchObject({
        state: "partial",
        data: { ...AXIS, total: { currency: "GBP" } },
      });

      const owner = await person("net-worth-owner");
      await addAccount(owner, { currentMinor: 987_654 });
      const other = await person("net-worth-other");
      expect(await onEachDoor(other.jwt)).toEqual({ state: "empty" });
      expect(await onEachDoor(await doors.mintKey(other, ["read"]))).toEqual({ state: "empty" });
      expect(await onEachDoor(owner.jwt)).toMatchObject({
        data: { total: { amountMinor: 987_654 } },
      });

      const narrow = await doors.mintKey(owner, ["profile.read"]);
      for (const door of DOORS) {
        expect(refusalOf(await doors.call(door, { bearer: narrow, procedure: PROCEDURE }))).toEqual(
          expect.objectContaining({ code: "SCOPE_REQUIRED", requiredScope: "reports.read" }),
        );
      }
    });
  });
});
