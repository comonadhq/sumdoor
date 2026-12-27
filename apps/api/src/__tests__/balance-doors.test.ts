import { afterAll, beforeAll, describe, expect, setSystemTime, spyOn, test } from "bun:test";

import { accountBalancesDaily, accounts, transactions, valuations } from "@sumdoor/db/schema";
import { snapshotKey } from "@sumdoor/ledger/balances";
import { SEEDED_TODAY } from "@sumdoor/supabase";
import { sql } from "drizzle-orm";
import { z } from "zod";

import { asService } from "../api/roles";
import { jobDispatcherOf } from "../services/jobs/dispatcher-of";
import { ACCOUNT, ACCOUNT_READ, revertAccountChange } from "../services/ledger/accounts";
import { BALANCES_READ, HISTORY_READ } from "../services/ledger/balances";
import { snapshotSpace } from "../services/ledger/jobs/snapshot-balances";
import { revertValuation, setValuation, VALUATION_SET } from "../services/ledger/valuations";
import { createCallerFactory, router, spaceProcedure } from "../trpc/init";
import { dataOf, DOORS, type FourDoors, openFourDoors, type Person, refusalOf } from "./four-doors";
import {
  asServiceRole,
  contextFor,
  loginAs,
  openDatabase,
  recordTriggers,
  userPrincipal,
  withPinnedDay,
} from "./harness";

const HOME = { homeCountry: "GB", baseCurrency: "GBP" };
const AFTER_TODAY = "2026-11-01";
const database = openDatabase();

type Input = Readonly<Record<string, unknown>>;
type AccountInput = Partial<typeof accounts.$inferInsert>;

let doors: FourDoors;
const people: Person[] = [];

const pinned = <T>(run: () => Promise<T>) => withPinnedDay(SEEDED_TODAY, run);

async function person(label: string): Promise<Person> {
  const minted = await doors.mintPerson(label, HOME);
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

const gbp = (amountMinor: number) => ({ amountMinor, currency: "GBP" });

function daysFrom(from: string, to: string): string[] {
  const days: string[] = [];
  for (let at = Date.parse(from); at <= Date.parse(to); at += 86_400_000) {
    days.push(new Date(at).toISOString().slice(0, 10));
  }
  return days;
}

async function insertAccount({ spaceId }: Person, input: AccountInput = {}): Promise<string> {
  const id = crypto.randomUUID();
  await asService(database, "read write", (tx) =>
    tx.insert(accounts).values({
      id,
      spaceId,
      name: `Account ${id}`,
      kind: "savings",
      classification: "asset",
      currency: "GBP",
      manual: true,
      ...input,
    }),
  );
  return id;
}

async function insertRolled(
  who: Person,
  input: AccountInput,
  rolled: { readonly from: string; readonly to: string; readonly amountMinor: number },
): Promise<string> {
  const accountId = await insertAccount(who, input);
  const row = { spaceId: who.spaceId, accountId, currency: "GBP" };
  await asService(database, "read write", async (tx) => {
    await tx.insert(valuations).values({
      ...row,
      date: rolled.from,
      valueMinor: rolled.amountMinor,
      kind: "opening_anchor",
    });
    await tx.insert(accountBalancesDaily).values(
      daysFrom(rolled.from, rolled.to).map((date, at) => ({
        ...row,
        date,
        balanceMinor: rolled.amountMinor,
        source: at === 0 ? ("valuation" as const) : ("derived" as const),
      })),
    );
  });
  return accountId;
}

async function onEachDoor(bearer: string, procedure: string, input: Input): Promise<unknown> {
  const answers = [];
  for (const door of DOORS) {
    answers.push(dataOf(await doors.call(door, { bearer, procedure, input })));
  }
  const [first] = answers;
  expect(answers).toEqual(DOORS.map(() => first));
  return first;
}

async function refusedOnEachDoor(bearer: string, procedure: string, input: Input, refusal: Input) {
  for (const door of DOORS) {
    expect(refusalOf(await doors.call(door, { bearer, procedure, input }))).toEqual(
      expect.objectContaining(refusal),
    );
  }
}

const ready = (accountId: string, amountMinor: number, source: string) => ({
  accountId,
  balance: { state: "ready", data: gbp(amountMinor) },
  source,
});
const absent = (accountId: string, reason: string) => ({
  accountId,
  balance: { state: "not_available", reason },
});

type BeforeStart = {
  readonly who: Person;
  readonly key: string;
  readonly p: string;
  readonly q: string;
};

async function beforeStart(): Promise<BeforeStart> {
  const who = await person("before-start");
  const p = await insertRolled(
    who,
    { name: "P", historyCompleteFrom: "2026-10-01" },
    { from: "2026-10-01", to: SEEDED_TODAY, amountMinor: 100 },
  );
  const q = await insertRolled(
    who,
    { name: "Q", historyCompleteFrom: "2026-09-01" },
    { from: "2026-09-01", to: SEEDED_TODAY, amountMinor: 200 },
  );
  return { who, key: await doors.mintKey(who, ["read"]), p, q };
}

describe("the balance Doors answer one JSON on tRPC, REST, MCP and the CLI", () => {
  test("[control:B08-S3-NO-BALANCE] no-anchor: Accounts with no Daily balance read not_available, never 0", async () => {
    await pinned(async () => {
      const who = await person("no-anchor");
      const key = await doors.mintKey(who, ["read"]);
      const n1 = await insertAccount(who, { historyCompleteFrom: "2026-10-01" });
      const n2 = await insertAccount(who);
      for (const input of [{ date: SEEDED_TODAY }, {}]) {
        expect(await onEachDoor(key, "accounts.balances", input)).toEqual({
          state: "not_available",
          reason: "no_balance",
          detail: "no_balance: 2",
        });
      }
      for (const id of [n1, n2]) {
        expect(await onEachDoor(key, "accounts.history", { id })).toEqual({
          state: "not_available",
          reason: "no_balance",
          detail: "no_balance: 1",
        });
      }
    });
  });

  test("[control:B08-S3-BEFORE-START] before-start: a day or a range before the complete history of an Account", async () => {
    await pinned(async () => {
      const { key, p, q } = await beforeStart();
      expect(await onEachDoor(key, "accounts.balances", { date: "2026-09-15" })).toEqual({
        state: "partial",
        data: {
          date: "2026-09-15",
          accounts: [absent(p, "history_shallow"), ready(q, 200, "derived")],
        },
        completeFrom: "2026-10-01",
        reason: "history_shallow",
        detail: "history_shallow: 1",
      });
      expect(await onEachDoor(key, "accounts.balances", { date: "2026-10-01" })).toEqual({
        state: "ready",
        data: {
          date: "2026-10-01",
          accounts: [ready(p, 100, "valuation"), ready(q, 200, "derived")],
        },
      });
      const september = { id: p, from: "2026-09-01", to: "2026-09-30" };
      expect(await onEachDoor(key, "accounts.history", september)).toEqual({
        state: "not_available",
        reason: "history_shallow",
        detail: "history_shallow: 1",
      });
      const days = daysFrom("2026-10-01", SEEDED_TODAY).map((date, at) => ({
        date,
        balance: gbp(100),
        source: at === 0 ? "valuation" : "derived",
      }));
      const both = { id: p, from: "2026-09-01", to: SEEDED_TODAY };
      expect(await onEachDoor(key, "accounts.history", both)).toEqual({
        state: "partial",
        data: { accountId: p, from: both.from, to: both.to, days },
        completeFrom: "2026-10-01",
        reason: "history_shallow",
        detail: "history_shallow: 1",
      });
      const october = { id: p, from: "2026-10-01", to: SEEDED_TODAY };
      expect(await onEachDoor(key, "accounts.history", october)).toEqual({
        state: "ready",
        data: { accountId: p, from: october.from, to: october.to, days },
      });
      expect(await onEachDoor(key, "accounts.history", { id: p })).toMatchObject({
        state: "partial",
        data: { from: "2025-10-31", to: SEEDED_TODAY },
      });
    });
  });

  test("[control:B08-S3-NOT-ROLLED] not-yet-rolled: the reasons of two Accounts are counted, the first in order stands", async () => {
    await pinned(async () => {
      const who = await person("not-yet-rolled");
      const key = await doors.mintKey(who, ["read"]);
      const rolled = { from: "2026-10-01", to: "2026-10-30", amountMinor: 5 };
      await insertRolled(who, { historyCompleteFrom: "2026-10-01" }, rolled);
      const b = await insertRolled(who, { historyCompleteFrom: null, manual: false }, rolled);
      expect(await onEachDoor(key, "accounts.balances", {})).toEqual({
        state: "not_available",
        reason: "no_balance",
        detail: "no_balance: 1, history_shallow: 1",
      });
      const range = { id: b, from: "2026-10-30", to: SEEDED_TODAY };
      expect(await onEachDoor(key, "accounts.history", range)).toEqual({
        state: "partial",
        data: {
          accountId: b,
          from: range.from,
          to: range.to,
          days: [{ date: "2026-10-30", balance: gbp(5), source: "derived" }],
        },
        reason: "history_shallow",
        detail: "history_shallow: 1",
      });
    });
  });

  test("[control:B08-S3-NO-COMPLETE-FROM] a partial answer names no completeFrom while one Account has no start of complete history", async () => {
    await pinned(async () => {
      const who = await person("no-complete-from");
      const key = await doors.mintKey(who, ["read"]);
      const known = await insertRolled(
        who,
        { name: "Known", historyCompleteFrom: "2026-10-01" },
        { from: "2026-10-01", to: SEEDED_TODAY, amountMinor: 5 },
      );
      const open = await insertRolled(
        who,
        { name: "Open", historyCompleteFrom: null },
        { from: "2026-10-20", to: SEEDED_TODAY, amountMinor: 7 },
      );
      expect(await onEachDoor(key, "accounts.balances", { date: "2026-10-10" })).toEqual({
        state: "partial",
        data: {
          date: "2026-10-10",
          accounts: [ready(known, 5, "derived"), absent(open, "history_shallow")],
        },
        reason: "history_shallow",
        detail: "history_shallow: 1",
      });
    });
  });

  test("[control:B08-S3-DISABLED-READ] a disabled Account leaves accounts.balances and keeps its history", async () => {
    await pinned(async () => {
      const { who, key, p, q } = await beforeStart();
      const disable = async (id: string) =>
        dataOf(
          await doors.call("trpc", {
            bearer: who.jwt,
            procedure: "accounts.update",
            input: { id, enabled: false },
          }),
        );
      await disable(p);
      expect(await onEachDoor(key, "accounts.balances", { date: "2026-10-15" })).toEqual({
        state: "ready",
        data: { date: "2026-10-15", accounts: [ready(q, 200, "derived")] },
      });
      await disable(q);
      expect(await onEachDoor(key, "accounts.balances", { date: "2026-10-15" })).toEqual({
        state: "empty",
      });
      const range = { id: p, from: "2026-10-01", to: SEEDED_TODAY };
      const history = HISTORY_READ.parse(await onEachDoor(key, "accounts.history", range));
      expect(history.state === "ready" && history.data.days).toHaveLength(31);
    });
  });

  test("[control:B08-S3-DATE-REFUSALS] a day after today, or a range that ends before it starts, answers 400", async () => {
    await pinned(async () => {
      const { key, p } = await beforeStart();
      const refusals = [
        ["accounts.balances", { date: AFTER_TODAY }, `date: no date after ${SEEDED_TODAY}`],
        ["accounts.history", { id: p, to: AFTER_TODAY }, `to: no date after ${SEEDED_TODAY}`],
        [
          "accounts.history",
          { id: p, from: "2026-10-02", to: "2026-10-01" },
          "from: no date after 2026-10-01",
        ],
      ] as const;
      for (const [procedure, input, reason] of refusals) {
        await refusedOnEachDoor(key, procedure, input, { code: "BAD_REQUEST", reason });
      }
      await refusedOnEachDoor(
        key,
        "accounts.balances",
        { date: "31/10/2026" },
        {
          code: "BAD_REQUEST",
        },
      );
    });
  });
});

test("[control:B08-S3-FIRST-DATE] a Valuation or an opening date before 1900 is refused, so one write never rolls an unbounded history", async () => {
  await pinned(async () => {
    const who = await person("first-date");
    const id = await insertAccount(who);
    const account = { name: "Old", kind: "property", currency: "GBP", manual: true };
    const value = { id, value: gbp(1), kind: "opening_anchor" };
    for (const [procedure, input, reason] of [
      [
        "accounts.setValuation",
        { ...value, date: "1899-12-31" },
        "date: no date before 1900-01-01",
      ],
      [
        "accounts.createManual",
        { ...account, openedAt: "0001-01-01" },
        "openedAt: no date before 1900-01-01",
      ],
    ] as const) {
      const answer = await doors.call("trpc", { bearer: who.jwt, procedure, input });
      expect(refusalOf(answer)).toEqual({ code: "BAD_REQUEST", reason });
    }
    const admitted = { bearer: who.jwt, procedure: "accounts.createManual" };
    dataOf(
      await doors.call("trpc", { ...admitted, input: { ...account, openedAt: "1900-01-01" } }),
    );
  });
});

describe("who can read a Daily balance", () => {
  test("[control:B08-S3-PERSONAS] a read-only key reads, another User gets one 403 and none of the rows, and a key with no Account scope gets SCOPE_REQUIRED", async () => {
    await pinned(async () => {
      const { key, p } = await beforeStart();
      const other = await person("balances-other");
      const otherKey = await doors.mintKey(other, ["read"]);
      const missing = crypto.randomUUID();
      for (const door of DOORS) {
        const textOf = async (id: string) => {
          const call = { bearer: otherKey, procedure: "accounts.history", input: { id } };
          const answer = await doors.call(door, call);
          expect(refusalOf(answer)).toEqual({ code: "FORBIDDEN" });
          return answer.ok ? "" : answer.text.replace(/"requestId":"[^"]+"/, "");
        };
        expect(await textOf(p)).toBe(await textOf(missing));
      }
      expect(await onEachDoor(otherKey, "accounts.balances", {})).toEqual({ state: "empty" });
      const asOther = (procedure: string, input: Input) =>
        doors.call("trpc", { bearer: other.jwt, procedure, input });
      expect(dataOf(await asOther("accounts.balances", {}))).toEqual({ state: "empty" });
      expect(refusalOf(await asOther("accounts.history", { id: p }))).toEqual({
        code: "FORBIDDEN",
      });
      expect(await onEachDoor(key, "accounts.balances", {})).toMatchObject({ state: "ready" });

      const narrow = await doors.mintKey(other, ["profile.read"]);
      for (const [procedure, input] of [
        ["accounts.balances", {}],
        ["accounts.history", { id: p }],
      ] as const) {
        await refusedOnEachDoor(narrow, procedure, input, {
          code: "SCOPE_REQUIRED",
          requiredScope: "accounts.read",
        });
      }
    });
  });

  test("[control:B08-S3-JOBS-ROLE] sumdoor_jobs rolls a Space, and the API login with no role switch reads nothing", async () => {
    const { who, p } = await beforeStart();
    const jobs = openDatabase(loginAs("sumdoor_jobs", "sumdoor_jobs"));
    try {
      const rolled = await jobs.transaction((tx) => snapshotSpace(tx, who.spaceId, SEEDED_TODAY));
      expect(rolled).toEqual({ accountIds: [], failures: [], written: 0, deleted: 0 });
      const held = sql`select count(*)::int as held from public.account_balances_daily
        where account_id = ${p}`;
      expect([...(await jobs.execute(held))]).toEqual([{ held: 31 }]);
      await expect(database.execute(held).execute()).rejects.toMatchObject({
        cause: { code: "42501" },
      });
    } finally {
      await jobs.$client.end();
    }
  });
});

describe("the MCP tool and the CLI commands", () => {
  test("[control:B08-S3-TRUNCATED] a long accounts_history keeps its state and its range, and drops days from the end with a hint", async () => {
    await pinned(async () => {
      const who = await person("long-history");
      const key = await doors.mintKey(who, ["read"]);
      const from = "2025-01-01";
      const id = await insertRolled(
        who,
        { name: "Long", historyCompleteFrom: from },
        { from, to: SEEDED_TODAY, amountMinor: 5 },
      );
      const call = { bearer: key, procedure: "accounts.history", input: { id: "long", from } };
      const answer = z
        .object({
          state: z.literal("ready"),
          data: z.object({ accountId: z.string(), from: z.string(), days: z.array(z.unknown()) }),
          meta: z.object({ truncated: z.literal(true), returnedItems: z.number() }),
        })
        .parse(dataOf(await doors.call("mcp", call)));
      expect(answer.data).toMatchObject({ accountId: id, from });
      expect(answer.data.days).toHaveLength(answer.meta.returnedItems);
      expect(answer.data.days.length).toBeGreaterThan(200);
      expect(answer.data.days.length).toBeLessThan(669);
    });
  });

  test("[control:B08-S3-CLI] the flags reach the Door, and --table prints the word of each state", async () => {
    await pinned(async () => {
      const { key, p, q } = await beforeStart();
      const flags = "accounts balances --date 2026-09-15".split(" ");
      const read = BALANCES_READ.parse(
        JSON.parse((await doors.cli(key, ["--json", ...flags])).stdout),
      );
      expect(read).toMatchObject({ state: "partial", data: { date: "2026-09-15" } });
      const { stdout } = await doors.cli(key, ["--table", ...flags]);
      expect(stdout).toMatch(/^state +partial *$/m);
      expect(stdout).toMatch(new RegExp(`^${p} +not_available +— *$`, "m"));
      expect(stdout).toMatch(
        new RegExp(`^${q} +\\{"amountMinor":200,"currency":"GBP"\\} +derived *$`, "m"),
      );

      const range = ["accounts", "history", "--id", p, "--from", "2026-10-30"];
      const { stdout: days } = await doors.cli(key, ["--table", ...range]);
      expect(days.match(/^2026-10-3\d /gm)).toHaveLength(2);
      const before = ["accounts", "history", "--id", p, "--to", "2026-09-30"];
      expect((await doors.cli(key, ["--table", ...before])).stdout).toMatch(/not_available\n$/);
    });
  });
});

const fixture = createCallerFactory(
  router({
    revertValuation: spaceProcedure
      .input(z.object({ undo: z.unknown() }))
      .mutation(({ ctx, input }) =>
        revertValuation(ctx.db, ctx.principal.spaceId, input.undo, ctx),
      ),
    revertAccount: spaceProcedure
      .input(z.object({ undo: z.unknown() }))
      .mutation(({ ctx, input }) =>
        revertAccountChange(ctx.db, ctx.principal.spaceId, input.undo, ctx),
      ),
    valueThenFail: spaceProcedure.input(VALUATION_SET).mutation(async ({ ctx, input }) => {
      await setValuation(ctx.db, ctx.principal.spaceId, input, ctx);
      throw new Error("the write rolls back");
    }),
  }),
);

const LOGGED_RUN = z.object({
  event: z.literal("ledger.snapshot_balances.completed"),
  ids: z.object({ spaceId: z.string(), date: z.string() }),
});

async function runsDuring(spaceId: string, work: () => Promise<unknown>): Promise<string[]> {
  const info = spyOn(console, "info").mockImplementation(() => {});
  try {
    await work();
    return info.mock.calls.flatMap(([line]) => {
      const run = LOGGED_RUN.safeParse(JSON.parse(String(line)));
      return run.success && run.data.ids.spaceId === spaceId ? [run.data.ids.date] : [];
    });
  } finally {
    info.mockRestore();
  }
}

async function lastUndoOf(spaceId: string, type: string): Promise<unknown> {
  const [row] = await asServiceRole(
    database,
    sql`select undo from public.activities where space_id = ${spaceId} and type = ${type}
      order by created_at desc limit 1`,
  );
  return row?.undo;
}

describe("the writes that start a run", () => {
  const call = async (who: Person, procedure: string, input: Input) =>
    dataOf(await doors.call("trpc", { bearer: who.jwt, procedure, input }));
  const inverse = (who: Person) =>
    fixture(contextFor(database, userPrincipal(who.user.id, who.spaceId)));

  async function readBack(who: Person, id: string) {
    const account = ACCOUNT_READ.parse(await call(who, "accounts.get", { id }));
    const history = HISTORY_READ.parse(await call(who, "accounts.history", { id }));
    const days = history.state === "not_available" ? [] : history.data.days;
    return {
      current: account.data.current,
      days: days.map(({ date, balance, source }) => [date.slice(5), balance.amountMinor, source]),
    };
  }

  const known = (amountMinor: number) => ({ state: "ready" as const, data: gbp(amountMinor) });
  const unknown = { state: "not_available", reason: "no_balance" } as const;

  test("[control:B08-S3-TRIGGERS] a Valuation and each of its inverses start one run after commit, and the next read shows it", async () => {
    await pinned(async () => {
      const who = await person("triggers");
      const { spaceId } = who;
      const { id } = ACCOUNT.parse(
        await call(who, "accounts.createManual", {
          name: "Kept",
          kind: "savings",
          currency: "GBP",
          manual: true,
        }),
      );
      const value = (date: string, amountMinor: number) =>
        call(who, "accounts.setValuation", {
          id,
          date,
          value: gbp(amountMinor),
          kind: "current_anchor",
        });
      const starts = async (work: () => Promise<unknown>) =>
        expect(await runsDuring(spaceId, work)).toEqual([SEEDED_TODAY]);

      await starts(() => value("2026-10-30", 100));
      const first = {
        current: known(100),
        days: [
          ["10-30", 100, "valuation"],
          ["10-31", 100, "derived"],
        ],
      };
      expect(await readBack(who, id)).toEqual(first);

      await starts(() => value("2026-10-30", 300));
      const undoSecond = await lastUndoOf(spaceId, "valuation_anchored");
      expect((await readBack(who, id)).current).toEqual(known(300));
      await starts(() => inverse(who).revertValuation({ undo: undoSecond }));
      expect(await readBack(who, id)).toEqual(first);

      await starts(() => value("2026-10-31", 700));
      const undoThird = await lastUndoOf(spaceId, "valuation_anchored");
      await starts(() => inverse(who).revertValuation({ undo: undoThird }));
      expect(await readBack(who, id)).toEqual(first);
    });
  });

  test("[control:B08-S3-ENABLE] a change that sets enabled to true starts one run, a repeat of it another, and the next read shows the missed days", async () => {
    await pinned(async () => {
      const who = await person("enables");
      const { spaceId } = who;
      const id = await insertRolled(
        who,
        { historyCompleteFrom: "2026-10-30" },
        { from: "2026-10-30", to: SEEDED_TODAY, amountMinor: 100 },
      );
      const starts = async (work: () => Promise<unknown>) =>
        expect(await runsDuring(spaceId, work)).toEqual([SEEDED_TODAY]);
      await call(who, "accounts.update", { id, enabled: false });
      const undoDisable = await lastUndoOf(spaceId, "account_updated");
      await asService(database, "read write", (tx) =>
        tx.insert(transactions).values({
          spaceId,
          accountId: id,
          bookedDate: SEEDED_TODAY,
          amountMinor: 7,
          currency: "GBP",
          status: "posted",
        }),
      );
      await starts(() => inverse(who).revertAccount({ undo: undoDisable }));
      const rolled = {
        current: known(107),
        days: [
          ["10-30", 100, "valuation"],
          ["10-31", 107, "derived"],
        ],
      };
      expect(await readBack(who, id)).toEqual(rolled);
      await call(who, "accounts.update", { id, enabled: false });
      const enable = () => call(who, "accounts.update", { id, enabled: true, name: "Again" });
      await starts(enable);
      await starts(enable);
      expect(await readBack(who, id)).toEqual(rolled);
    });
  });

  test("[control:B08-S3-ACTIVITY-ORDER] the Activity of a write comes before the Activity of the run that it starts", async () => {
    await pinned(async () => {
      const who = await person("activity-order");
      const id = await insertAccount(who, { enabled: false });
      const activityTypes = async () => {
        const rows = await asServiceRole(
          database,
          sql`select type from public.activities where space_id = ${who.spaceId}
            and type in ('valuation_anchored', 'account_updated', 'balances_snapshotted')
            order by created_at`,
        );
        return rows.map(({ type }) => type);
      };
      const value = { id, date: SEEDED_TODAY, value: gbp(9), kind: "current_anchor" };
      await call(who, "accounts.setValuation", value);
      await call(who, "accounts.update", { id, enabled: true });
      await call(who, "accounts.setValuation", { ...value, value: gbp(10) });
      expect(await activityTypes()).toEqual([
        "valuation_anchored",
        "account_updated",
        "balances_snapshotted",
        "valuation_anchored",
        "balances_snapshotted",
      ]);
    });
  });

  test.each([
    ["east of UTC at 23:30 UTC", "Pacific/Kiritimati", "2026-10-31T23:30:00Z", "2026-11-01"],
    ["west of UTC at 00:30 UTC", "Pacific/Pago_Pago", "2026-10-31T00:30:00Z", "2026-10-31"],
  ])(
    "[control:B08-S3-TRIGGER-DATE] a write in a Space %s passes the later of its two days, and the key of its Space",
    async (_where, timezone, now, date) => {
      const who = await person("trigger-date");
      const id = await insertAccount(who);
      await call(who, "profile.update", { timezone });
      const { hooks, triggered } = recordTriggers();
      const value = { id, date: "2026-10-01", value: gbp(1), kind: "current_anchor" };
      const pin = process.env.SUMDOOR_TODAY;
      delete process.env.SUMDOOR_TODAY;
      setSystemTime(new Date(now));
      try {
        await asService(database, "read write", (tx) =>
          setValuation(tx, who.spaceId, VALUATION_SET.parse(value), hooks),
        );
      } finally {
        setSystemTime();
        if (pin !== undefined) process.env.SUMDOOR_TODAY = pin;
      }
      expect(triggered).toEqual([
        {
          id: "ledger.snapshot_balances",
          payload: { spaceId: who.spaceId, date },
          idempotencyKey: expect.stringMatching(
            new RegExp(`^${snapshotKey(who.spaceId, "test-request:")}[0-9a-f-]{36}$`),
          ),
        },
      ]);
    },
  );

  async function startsNone(who: Person, id: string, work: () => Promise<unknown>) {
    const { spaceId } = who;
    expect(await runsDuring(spaceId, work)).toEqual([]);
    const before = await readBack(who, id);
    const payload = { spaceId, date: SEEDED_TODAY };
    await jobDispatcherOf(database).dispatchNow("ledger.snapshot_balances", payload);
    expect(await readBack(who, id)).toEqual(before);
  }

  test("[control:B08-S3-NO-TRIGGER] a new Account and a change of its classification start none, and a run by hand then changes nothing", async () => {
    await pinned(async () => {
      const who = await person("no-triggers");
      const id = await insertAccount(who);
      const make = { name: "Quiet", kind: "savings", currency: "GBP", manual: true };
      await startsNone(who, id, () => call(who, "accounts.createManual", make));
      expect(await readBack(who, id)).toEqual({ current: unknown, days: [] });
      const liability = { id, classification: "liability" };
      await startsNone(who, id, () => call(who, "accounts.update", liability));
      const undo = await lastUndoOf(who.spaceId, "account_updated");
      await startsNone(who, id, () => inverse(who).revertAccount({ undo }));
    });
  });

  test("[control:B08-S3-NO-TRIGGER-ROLLED] a rename and a change that disables a rolled Account start none, and a run by hand then changes nothing", async () => {
    await pinned(async () => {
      const who = await person("no-triggers-rolled");
      const id = await insertRolled(
        who,
        { historyCompleteFrom: "2026-10-30", currentMinor: 5 },
        { from: "2026-10-30", to: SEEDED_TODAY, amountMinor: 5 },
      );
      const update = (change: Input) => () => call(who, "accounts.update", { id, ...change });
      await startsNone(who, id, update({ name: "Renamed", kind: "other" }));
      await startsNone(who, id, update({ enabled: false }));
      await update({ enabled: true })();
      const undo = await lastUndoOf(who.spaceId, "account_updated");
      await startsNone(who, id, () => inverse(who).revertAccount({ undo }));
    });
  });

  test("[control:B08-S3-ROLLED-BACK] a write that rolls back starts no run and stores nothing", async () => {
    await pinned(async () => {
      const who = await person("rolled-back");
      const id = await insertAccount(who);
      const set = { id, date: SEEDED_TODAY, value: gbp(9), kind: "current_anchor" as const };
      const runs = await runsDuring(who.spaceId, async () => {
        await expect(inverse(who).valueThenFail(set)).rejects.toThrow();
      });
      expect(runs).toEqual([]);
      expect(await readBack(who, id)).toEqual({ current: unknown, days: [] });
    });
  });

  test("[control:B08-S3-REPEATED-REQUEST] a second write under one request id starts a run of its own", async () => {
    await pinned(async () => {
      const who = await person("repeated-request");
      const id = await insertAccount(who);
      for (const amountMinor of [10, 20]) {
        const input = { id, date: SEEDED_TODAY, value: gbp(amountMinor), kind: "current_anchor" };
        const write = { bearer: who.jwt, procedure: "accounts.setValuation", input };
        dataOf(await doors.call("trpc", { ...write, requestId: "one-request" }));
        expect((await readBack(who, id)).days).toEqual([["10-31", amountMinor, "valuation"]]);
      }
    });
  });

  test("[control:B08-S3-DISABLED-VALUED] a Valuation of a disabled Account gives its current balance and no Daily balance", async () => {
    await pinned(async () => {
      const who = await person("disabled-valued");
      const id = await insertAccount(who, { enabled: false, historyCompleteFrom: "2026-10-01" });
      await asService(database, "read write", (tx) =>
        tx.insert(transactions).values({
          spaceId: who.spaceId,
          accountId: id,
          bookedDate: "2026-10-20",
          amountMinor: 500,
          currency: "GBP",
          status: "posted",
        }),
      );
      await call(who, "accounts.setValuation", {
        id,
        date: "2026-10-10",
        value: gbp(10_000),
        kind: "opening_anchor",
      });
      expect(await readBack(who, id)).toEqual({ current: known(10_500), days: [] });
    });
  });

  test("[control:B08-S3-UNAVAILABLE] in production with no Trigger key a Valuation answers 503 and stores nothing", async () => {
    await pinned(async () => {
      const who = await person("unavailable");
      const id = await insertAccount(who);
      const { NODE_ENV } = process.env;
      process.env.NODE_ENV = "production";
      try {
        const input = { id, date: "2026-10-01", value: gbp(9), kind: "current_anchor" };
        const answer = await doors.call("trpc", {
          bearer: who.jwt,
          procedure: "accounts.setValuation",
          input,
        });
        expect(refusalOf(answer)).toEqual({
          code: "SERVICE_UNAVAILABLE",
          reason: "jobs_unavailable",
        });
      } finally {
        process.env.NODE_ENV = NODE_ENV;
      }
      expect(await call(who, "accounts.valuations", { id })).toMatchObject({
        data: { valuations: [] },
      });
    });
  });
});
