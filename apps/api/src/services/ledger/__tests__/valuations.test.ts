import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import type { Db } from "@sumdoor/db/queries/db";
import type { DomainEvent } from "@sumdoor/db/queries/events";
import { accounts, activities, transactions, valuations } from "@sumdoor/db/schema";
import {
  inRole,
  openRoleTestDb,
  type RoleTestDb,
  type SeededPersonas,
} from "@sumdoor/db/test/roles";
import type { VALUATION_KINDS } from "@sumdoor/db/vocabularies";
import { eq, sql } from "drizzle-orm";

import { recordTriggers, withPinnedDay } from "../../../__tests__/harness";
import { emit } from "../../emission";
import { ACCOUNT_CREATE, createManualAccount } from "../accounts";
import {
  judgeValuation,
  readValuations,
  revertValuation,
  setValuation,
  VALUATION_SET,
} from "../valuations";

const { hooks } = recordTriggers();
const TODAY = "2026-06-15";
const UNDO_STALE = { ok: false, refusal: { code: "CONFLICT", reason: "undo_stale" } } as const;

let helper: RoleTestDb;
let personas: SeededPersonas;

beforeAll(async () => {
  helper = await openRoleTestDb();
  personas = await helper.seededPersonas();
});
afterAll(() => helper.close());

type Bench = {
  readonly tx: Db;
  readonly spaceId: string;
  readonly accountId: string;
  readonly write: (
    date: string,
    amountMinor: number,
    details?: { readonly kind?: (typeof VALUATION_KINDS)[number]; readonly note?: string },
  ) => Promise<DomainEvent>;
  readonly revert: (event: DomainEvent) => ReturnType<typeof revertValuation>;
  readonly addFlow: (row: Partial<typeof transactions.$inferInsert>) => Promise<void>;
  readonly state: () => Promise<unknown>;
};

function onAccount(
  input: Readonly<Record<string, unknown>>,
  work: (bench: Bench) => Promise<void>,
): Promise<void> {
  const { userId, spaceId } = personas.owner;
  return withPinnedDay(TODAY, () =>
    helper.withRolledBackRole({ role: "authenticated", userId }, async (tx) => {
      const made = await createManualAccount(
        tx,
        spaceId,
        ACCOUNT_CREATE.parse({
          name: "Bench",
          kind: "savings",
          currency: "GBP",
          manual: true,
          ...input,
        }),
      );
      if (!made.ok) throw new Error("the fixture was refused");
      const accountId = made.account.id;
      await work({
        tx,
        spaceId,
        accountId,
        write: async (date, amountMinor, details) => {
          const value = { amountMinor, currency: "GBP" };
          const set = { id: accountId, date, value, kind: "current_anchor", ...details };
          const written = await setValuation(tx, spaceId, VALUATION_SET.parse(set), hooks);
          if (!written.ok) throw new Error(`refused: ${JSON.stringify(written.refusal)}`);
          const [event] = written.events;
          if (event === undefined) throw new Error("the write gave no event");
          return event;
        },
        revert: (event) => revertValuation(tx, spaceId, event.undo, hooks),
        addFlow: async (row) => {
          await tx.insert(transactions).values({
            id: crypto.randomUUID(),
            spaceId,
            accountId,
            bookedDate: "2026-05-01",
            amountMinor: -100,
            currency: "GBP",
            status: "posted",
            ...row,
          });
        },
        state: async () => {
          const [account] = await tx
            .select({ current: accounts.currentMinor, start: accounts.historyCompleteFrom })
            .from(accounts)
            .where(eq(accounts.id, accountId));
          const { data } = await readValuations(tx, spaceId, accountId);
          const held = data.valuations.map(({ date, value, kind, note }) => [
            date,
            value.amountMinor,
            kind,
            note,
          ]);
          return { ...account, held };
        },
      });
    }),
  );
}

describe("judgeValuation", () => {
  const account = {
    connectionId: null,
    currency: "GBP",
    manual: false,
    historyCompleteFrom: "2026-05-01",
  };
  const input = VALUATION_SET.parse({
    id: crypto.randomUUID(),
    date: TODAY,
    value: { amountMinor: 1, currency: "GBP" },
    kind: "current_anchor",
  });

  test("[control:B08-S2-REFUSAL-ORDER] gives the first refusal that stands, and none for a Valuation it admits", () => {
    const wrong = { ...input, date: "2026-06-16", value: { amountMinor: 1, currency: "EUR" } };
    const fed = { ...account, connectionId: crypto.randomUUID(), currency: "XXX" };
    const reasons = [
      judgeValuation(fed, wrong, TODAY),
      judgeValuation({ ...fed, connectionId: null }, wrong, TODAY),
      judgeValuation(account, wrong, TODAY),
      judgeValuation(account, { ...input, date: "2026-06-16" }, TODAY),
      judgeValuation(account, { ...input, date: "2026-04-30" }, TODAY),
      judgeValuation({ ...account, manual: true }, { ...input, date: "2026-04-30" }, TODAY),
      judgeValuation(account, input, TODAY),
    ].map((refusal) => (refusal !== null && "reason" in refusal ? refusal.reason : null));
    expect(reasons).toEqual([
      "account_has_connection",
      "id: the currency of this Account is not known",
      "value.currency: this Account is kept in GBP",
      `date: no date after ${TODAY}`,
      "date: no date before 2026-05-01",
      null,
      null,
    ]);
  });
});

describe("the current balance a Valuation gives", () => {
  test("[control:B08-S2-CURRENT] follows the latest Valuation, and an earlier one leaves it", async () => {
    await onAccount({}, async ({ write, state }) => {
      await write("2026-06-01", 500);
      expect(await state()).toMatchObject({ current: 500 });
      await write("2026-05-01", 300);
      expect(await state()).toMatchObject({ current: 500 });
      await write("2026-06-02", 0);
      expect(await state()).toMatchObject({ current: 0 });
      await write("2026-06-02", -7);
      expect(await state()).toMatchObject({ current: -7 });
    });
  });

  test.each([
    ["a posted flow on the next day", { bookedDate: "2026-06-02" }, null],
    ["a flow booked before and authorised after", { authorizedDate: "2026-06-02" }, null],
    ["a flow on the same day", { bookedDate: "2026-06-01" }, 500],
    [
      "a pending Transaction after it",
      { bookedDate: "2026-06-02", status: "pending" as const },
      500,
    ],
    [
      "an excluded Transaction after it",
      { bookedDate: "2026-06-02", status: "excluded" as const },
      500,
    ],
    [
      "a Transaction that needs review after it",
      { bookedDate: "2026-06-02", status: "needs_review" as const },
      500,
    ],
    [
      "a removed Transaction after it",
      { bookedDate: "2026-06-02", removedAt: "2026-06-03T00:00:00Z" },
      500,
    ],
  ])("with %s reads %p as %p", async (_case, flow, current) => {
    await onAccount({}, async ({ addFlow, write, state }) => {
      await addFlow(flow);
      await write("2026-06-01", 500);
      expect(await state()).toMatchObject({ current });
    });
  });
});

describe("the start of complete history", () => {
  test("[control:B08-S2-HISTORY] moves only earlier on an Account kept by hand", async () => {
    await onAccount({}, async ({ write, state }) => {
      const starts = [];
      for (const date of ["2026-05-01", "2026-06-01", "2026-04-01"]) {
        await write(date, 1);
        starts.push(await state());
      }
      expect(starts).toMatchObject([
        { start: "2026-05-01" },
        { start: "2026-05-01" },
        { start: "2026-04-01" },
      ]);
    });
  });

  test("stays empty on an Account that is not kept by hand", async () => {
    await onAccount({ manual: false }, async ({ write, state }) => {
      await write("2026-05-01", 1);
      expect(await state()).toMatchObject({ start: null, current: 1 });
    });
  });
});

describe("the inverse of a Valuation", () => {
  test("[control:B08-S2-UNDO] removes the only one, gives back the earlier balance and leaves the history start", async () => {
    await onAccount({}, async ({ tx, accountId, write, revert, state }) => {
      await tx.update(accounts).set({ currentMinor: 42 }).where(eq(accounts.id, accountId));
      const event = await write("2026-06-01", 500);
      expect(await revert(event)).toEqual({ ok: true, events: [] });
      expect(await state()).toEqual({ current: 42, start: "2026-06-01", held: [] });
    });
  });

  test("restores the value, kind and note it replaced", async () => {
    await onAccount({}, async ({ write, revert, state }) => {
      await write("2026-06-01", 500, { kind: "opening_anchor", note: "first" });
      const before = await state();
      expect(before).toMatchObject({ held: [["2026-06-01", 500, "opening_anchor", "first"]] });
      const event = await write("2026-06-01", 700, { kind: "reconciliation" });
      const reverted = await revert(event);
      expect(reverted).toMatchObject({
        ok: true,
        events: [
          {
            event: "valuation.anchored",
            payload: { value: { amountMinor: 500 }, kind: "opening_anchor" },
            undo: null,
          },
        ],
      });
      expect(await state()).toEqual(before);
    });
  });

  test("removes the latest one and gives the balance of the one before it", async () => {
    await onAccount({}, async ({ write, revert, state }) => {
      await write("2026-05-01", 300);
      const before = await state();
      const event = await write("2026-06-01", 500);
      expect(await revert(event)).toMatchObject({ ok: true });
      expect(await state()).toEqual(before);
    });
  });

  test("[control:B08-S2-UNDO-STALE] changes nothing after a later write to that day", async () => {
    await onAccount({}, async ({ write, revert, state }) => {
      const first = await write("2026-06-01", 500);
      const second = await write("2026-06-01", 500, { note: "a note" });
      const third = await write("2026-06-01", 700);
      const before = await state();
      expect(await revert(first)).toEqual(UNDO_STALE);
      expect(await revert(second)).toEqual(UNDO_STALE);
      expect(await state()).toEqual(before);
      expect(await revert(third)).toMatchObject({ ok: true });
      expect(await revert(third)).toEqual(UNDO_STALE);
    });
  });

  test("changes nothing after a later write that gave the day another kind only", async () => {
    await onAccount({}, async ({ write, revert, state }) => {
      const event = await write("2026-06-01", 500, { kind: "current_anchor", note: "same" });
      await write("2026-06-01", 500, { kind: "reconciliation", note: "same" });
      const before = await state();
      expect(await revert(event)).toEqual(UNDO_STALE);
      expect(await state()).toEqual(before);
    });
  });

  test("[control:B08-S2-UNDO-LAST] refuses to remove the last one when the undo records another day", async () => {
    await onAccount({}, async ({ write, revert, state }) => {
      const older = await write("2026-05-01", 300);
      const newer = await write("2026-06-01", 500);
      expect(await revert(older)).toMatchObject({ ok: true });
      const before = await state();
      expect(await revert(newer)).toEqual(UNDO_STALE);
      expect(await state()).toEqual(before);
    });
  });

  test("leaves the balance of the later one where a flow follows the one that now stands", async () => {
    await onAccount({}, async ({ addFlow, write, revert, state }) => {
      await write("2026-05-01", 300);
      await addFlow({ bookedDate: "2026-05-15" });
      const event = await write("2026-06-01", 500);
      expect(await revert(event)).toMatchObject({ ok: true });
      expect(await state()).toMatchObject({
        current: 500,
        held: [["2026-05-01", 300, "current_anchor", null]],
      });
    });
  });

  test("leaves the balance where the one that now stands is before the start of complete history", async () => {
    await onAccount({ manual: false }, async ({ tx, accountId, write, revert, state }) => {
      await write("2026-05-01", 300);
      const event = await write("2026-06-01", 500);
      const historyCompleteFrom = "2026-05-15";
      await tx.update(accounts).set({ historyCompleteFrom }).where(eq(accounts.id, accountId));
      expect(await revert(event)).toMatchObject({ ok: true });
      expect(await state()).toEqual({
        current: 500,
        start: "2026-05-15",
        held: [["2026-05-01", 300, "current_anchor", null]],
      });
    });
  });

  test("gives back the earlier balance after the last one, also where a later flow exists", async () => {
    await onAccount({}, async ({ tx, accountId, addFlow, write, revert, state }) => {
      await tx.update(accounts).set({ currentMinor: 42 }).where(eq(accounts.id, accountId));
      const event = await write("2026-06-01", 500);
      await addFlow({ bookedDate: "2026-06-02" });
      expect(await revert(event)).toEqual({ ok: true, events: [] });
      expect(await state()).toMatchObject({ current: 42, held: [] });
    });
  });

  test("removes the Valuation and leaves the balance of an Account that a Connection feeds by then", async () => {
    await onAccount({ manual: false }, async ({ tx, accountId, write, revert, state }) => {
      const event = await write("2026-06-01", 500);
      await inRole(tx, { role: "sumdoor_service" }, async (service) => {
        await service
          .update(accounts)
          .set({ connectionId: crypto.randomUUID(), currentMinor: 900 })
          .where(eq(accounts.id, accountId));
      });
      expect(await revert(event)).toEqual({ ok: true, events: [] });
      expect(await state()).toMatchObject({ current: 900, held: [] });
    });
  });

  test("gives FORBIDDEN and changes nothing in the Space of another User", async () => {
    await onAccount({}, async ({ tx, write, state }) => {
      const event = await write("2026-06-01", 500);
      const before = await state();
      expect(await revertValuation(tx, personas.other.spaceId, event.undo, hooks)).toEqual({
        ok: false,
        refusal: { code: "FORBIDDEN" },
      });
      expect(await state()).toEqual(before);
    });
  });
});

describe("a flow cannot land on the Account", () => {
  const SEEDED_ACCOUNT = "00000000-0000-4000-8002-000000000006";
  const SEEDED_DAY = "2025-11-01";
  let second: RoleTestDb;
  beforeAll(async () => {
    second = await openRoleTestDb();
  });
  afterAll(() => second.close());

  const addFlow = () =>
    second.withRolledBackRole({ role: "sumdoor_service" }, async (tx) => {
      await tx.execute(sql`select set_config('lock_timeout', '100ms', true)`);
      await tx.insert(transactions).values({
        spaceId: personas.owner.spaceId,
        accountId: SEEDED_ACCOUNT,
        bookedDate: "2026-06-02",
        amountMinor: -100,
        currency: "EUR",
        status: "posted",
      });
    });

  const undo = {
    op: "valuation.remove",
    accountId: SEEDED_ACCOUNT,
    date: SEEDED_DAY,
    before: null,
    after: { valueMinor: -1, kind: "reconciliation", note: null },
    currentMinor: null,
    otherDays: false,
  };

  test.each([
    [
      "setValuation judged it",
      { ok: true },
      (tx: Db, spaceId: string) =>
        setValuation(
          tx,
          spaceId,
          VALUATION_SET.parse({
            id: SEEDED_ACCOUNT,
            date: SEEDED_DAY,
            value: { amountMinor: 1, currency: "EUR" },
            kind: "opening_anchor",
          }),
          hooks,
        ),
    ],
    [
      "revertValuation judged it",
      UNDO_STALE,
      (tx: Db, spaceId: string) => revertValuation(tx, spaceId, undo, hooks),
    ],
  ])("after %s and before the transaction ends", async (_case, answer, act) => {
    const { userId, spaceId } = personas.owner;
    await addFlow();
    await withPinnedDay(TODAY, () =>
      helper.withRolledBackRole({ role: "authenticated", userId }, async (tx) => {
        expect(await act(tx, spaceId)).toMatchObject(answer);
        await expect(addFlow()).rejects.toMatchObject({ cause: { code: "55P03" } });
      }),
    );
  });
});

test("an id in upper case gives the stored id to the key, the payload and the undo", async () => {
  await onAccount({}, async ({ tx, spaceId, accountId }) => {
    const input = VALUATION_SET.parse({
      id: accountId.toUpperCase(),
      date: "2026-06-01",
      value: { amountMinor: 500, currency: "GBP" },
      kind: "current_anchor",
    });
    expect(input.id).not.toBe(accountId);
    expect(await setValuation(tx, spaceId, input, hooks)).toMatchObject({
      ok: true,
      events: [
        {
          keyParts: [accountId, "2026-06-01"],
          payload: { accountId },
          undo: { accountId },
        },
      ],
    });
  });
});

test("one event passed twice with one correlation id leaves one Activity, and a second Valuation a second", async () => {
  await onAccount({}, async ({ tx, spaceId, write }) => {
    const send = (event: DomainEvent, correlationId: string) =>
      emit(
        tx,
        { spaceId, actorKind: "user", actorId: personas.owner.userId, door: "trpc", correlationId },
        [event],
      );
    const written = async () =>
      (
        await tx
          .select({ id: activities.id })
          .from(activities)
          .where(eq(activities.type, "valuation_anchored"))
      ).length;
    const before = await written();
    const event = await write("2026-06-01", 500);
    await send(event, "one");
    await send(event, "one");
    expect(await written()).toBe(before + 1);
    await send(await write("2026-06-01", 500), "two");
    expect(await written()).toBe(before + 2);
  });
});

test("[control:B08-S2-RLS] a User writes, replaces and deletes a Valuation of their own Space and none of another's", async () => {
  await onAccount({}, async ({ tx, accountId, write, state }) => {
    await write("2026-06-01", 500);
    await tx.delete(valuations).where(eq(valuations.accountId, accountId));
    expect(await state()).toMatchObject({ held: [] });
    await expect(
      tx.transaction((nested) =>
        nested.insert(valuations).values({
          spaceId: personas.other.spaceId,
          accountId,
          date: "2026-06-01",
          valueMinor: 1,
          currency: "GBP",
          kind: "current_anchor",
        }),
      ),
    ).rejects.toMatchObject({ cause: { code: "42501" } });
  });
});
