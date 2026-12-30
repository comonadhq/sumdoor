import { afterAll, beforeAll, expect, setSystemTime, test } from "bun:test";

import { duplicateCandidates, inboxItems, transferSuggestions } from "@sumdoor/db/schema";
import { inRole } from "@sumdoor/db/test/roles";
import { orderedIds } from "@sumdoor/ledger/candidates";
import { sql as drizzleSql } from "drizzle-orm";
import { z } from "zod";

import { CONFIRM_TOKEN_TTL_MS } from "../api/confirm";
import { mergeReceipt } from "../services/ledger/__tests__/confirmed-merge";
import { openRecomputeStores } from "../services/ledger/__tests__/recompute-commits";
import { insertInBase } from "../services/ledger/__tests__/recompute-fixture";
import { mintAccount } from "../services/ledger/__tests__/snapshot-fixture";
import { detectDuplicates } from "../services/ledger/duplicates";
import { snapshotSpace } from "../services/ledger/jobs/snapshot-balances";
import { detectTransfers } from "../services/ledger/transfers";
import { dataOf, DOORS, type FourDoors, openFourDoors, refusalOf } from "./four-doors";
import { ADMIN_ID, openDatabase, withPinnedDay } from "./harness";

const api = openDatabase();
const stores = openRecomputeStores(1);
const db = stores.owner;
const sql = db.$client;
const home = { homeCountry: "IE", baseCurrency: "EUR" };
const statementDate = "2026-10-30";
const createdAt = "2026-10-29T12:00:00.000Z";
const guid = z.object({ id: z.guid() });
let doors: FourDoors;
beforeAll(async () => {
  doors = await openFourDoors(api);
});
afterAll(async () => {
  await doors.close();
  await stores.close();
  await api.$client.end();
});

for (const door of DOORS) {
  test(`[control:S9-DOORS] ${door} reads the same statement after a retry and rejects foreign references`, async () => {
    const owner = await doors.mintPerson("statement", home);
    const other = await doors.mintPerson("outside", home);
    try {
      const { spaceId } = owner;
      const scopes = ["transactions.read", "transactions.write", "accounts.read", "inbox.read"];
      const bearer = await doors.mintKey(owner, scopes);
      const reader = await doors.mintKey(owner, [
        "transactions.read",
        "accounts.read",
        "inbox.read",
      ]);
      const foreign = await doors.mintKey(other, scopes);
      const accountId = await mintAccount(db, spaceId, "EUR");
      const inboxItemId = crypto.randomUUID();
      await db.insert(inboxItems).values({
        spaceId,
        id: inboxItemId,
        source: "upload",
        type: "statement",
        status: "pending",
        filePaths: [spaceId + "/inbox/statement.pdf"],
        receivedAt: createdAt,
      });
      await sql`update accounts set current_minor=700, history_complete_from='2026-10-01' where id=${accountId}`;
      await insertInBase(db, { spaceId, accountId, currency: "EUR" }, { amountMinor: 700 });
      const input = {
        accountId,
        currency: "EUR",
        statementDate,
        statementBalanceMinor: 700,
        inboxItemId,
      };
      const start = { bearer, procedure: "reconcile.start", input };
      const audits = () =>
        sql`select type, band, actor_kind, door, payload from activities where space_id=${spaceId} and type='reconciliation_started'`;
      expect(refusalOf(await doors.call(door, { ...start, bearer: reader })).code).toBe(
        "SCOPE_REQUIRED",
      );
      expect(refusalOf(await doors.call(door, { ...start, bearer: foreign }))).toEqual({
        code: "FORBIDDEN",
      });
      const otherId = await mintAccount(db, other.spaceId, "EUR");
      expect(
        refusalOf(
          await doors.call(door, {
            ...start,
            bearer: foreign,
            input: { ...input, accountId: otherId },
          }),
        ),
      ).toEqual({ code: "FORBIDDEN" });
      expect(
        refusalOf(await doors.call(door, { ...start, input: { ...input, currency: "USD" } })).code,
      ).toBe("BAD_REQUEST");
      expect(await audits()).toHaveLength(0);
      expect(
        await sql`select id from reconciliations where space_id in (${spaceId},${other.spaceId})`,
      ).toHaveLength(0);
      const result = dataOf(await doors.call(door, start));
      const { id } = guid.parse(result);
      expect(result).toMatchObject({
        ...input,
        id,
        status: "agreed",
        ledgerBalanceMinor: 700,
        differenceMinor: 0,
        completeFrom: "2026-10-01",
      });
      expect(dataOf(await doors.call(door, { ...start, requestId: crypto.randomUUID() }))).toEqual(
        result,
      );
      const read = { procedure: "reconcile.status", input: { id }, bearer: reader };
      for (const via of DOORS) expect(dataOf(await doors.call(via, read))).toEqual(result);
      expect(refusalOf(await doors.call(door, { ...read, bearer: foreign }))).toEqual({
        code: "FORBIDDEN",
      });
      expect(
        refusalOf(await doors.call(door, { ...read, input: { id: crypto.randomUUID() } })),
      ).toEqual({ code: "FORBIDDEN" });
      const limited = await doors.mintKey(owner, ["transactions.read", "accounts.read"]);
      expect(dataOf(await doors.call(door, { ...read, bearer: limited }))).toMatchObject({
        id,
        inboxItemId: null,
      });
      const recorded = await audits();
      expect(recorded).toHaveLength(1);
      expect(recorded).toMatchObject([
        { band: "audit", actor_kind: "agent", door, payload: { reconciliationId: id, accountId } },
      ]);
    } finally {
      await owner.user.drop();
      await other.user.drop();
    }
  }, 20000);
}

test.each(["current_minor", "current_anchor", "provider"])(
  "reconciliation rolls %s past UTC midnight but still rejects tomorrow in Honolulu",
  async (source) => {
    const owner = await doors.mintPerson("midnight", home);
    const { spaceId, jwt: bearer } = owner;
    try {
      const accountId = await mintAccount(db, spaceId, "EUR");
      const account = { spaceId, accountId, currency: "EUR" };
      await sql`update users set timezone='Pacific/Honolulu' where id=${owner.user.id}`;
      await sql`update accounts set history_complete_from='2026-10-01' where id=${accountId}`;
      if (source === "current_minor") {
        await sql`update accounts set current_minor=500 where id=${accountId}`;
        await insertInBase(db, account, { bookedDate: "2026-10-29", amountMinor: 700 });
      } else if (source === "current_anchor") {
        await sql`insert into valuations(space_id,account_id,currency,date,value_minor,kind)
          values (${spaceId},${accountId},'EUR','2026-10-31',500,'current_anchor')`;
      } else {
        await sql`insert into account_balances_daily(space_id,account_id,currency,date,balance_minor,source)
          values (${spaceId},${accountId},'EUR','2026-11-01',500,'provider')`;
      }
      const bookedDate = source === "provider" ? "2026-11-01" : "2026-10-31";
      const later = await insertInBase(db, account, { bookedDate, amountMinor: -200 });
      const input = { accountId, currency: "EUR", statementDate, statementBalanceMinor: 700 };
      const start = { bearer, procedure: "reconcile.start", input };
      await withPinnedDay("", async () => {
        setSystemTime(new Date("2026-10-31T04:00:00Z"));
        try {
          const future = { ...input, statementDate: "2026-10-31" };
          expect(refusalOf(await doors.call("rest", { ...start, input: future }))).toEqual({
            code: "BAD_REQUEST",
            reason: "statement_date_or_currency",
          });
          const result = dataOf(await doors.call("rest", start));
          await db.transaction((tx) => snapshotSpace(tx, spaceId, "2026-10-31"));
          expect(
            dataOf(
              await doors.call("rest", {
                bearer,
                procedure: "accounts.balances",
                input: { date: statementDate },
              }),
            ),
          ).toMatchObject({
            state: "ready",
            data: { accounts: [{ accountId, balance: { data: { amountMinor: 700 } } }] },
          });
          expect(result).toMatchObject({
            status: "agreed",
            ledgerBalanceMinor: 700,
            differenceMinor: 0,
          });
          expect(await sql`select reconciled_at from transactions where id=${later}`).toMatchObject(
            [{ reconciled_at: null }],
          );
        } finally {
          setSystemTime();
        }
      });
    } finally {
      await owner.user.drop();
    }
  },
);

async function reconciliationCounts(spaceId: string) {
  const [counts] = await sql`select
    (select count(*)::int from reconciliations where space_id=${spaceId}) as "rowCount",
    (select count(*)::int from activities where space_id=${spaceId}
      and type='reconciliation_started') as "auditCount"`;
  return z.object({ rowCount: z.int(), auditCount: z.int() }).parse(counts);
}

test("REST and tRPC share one reconciliation when optional keys are omitted or undefined", async () => {
  const owner = await doors.mintPerson("retry", home);
  try {
    const { spaceId, jwt: bearer } = owner;
    const accountId = await mintAccount(db, spaceId, "EUR");
    const input = { accountId, currency: "EUR", statementDate, statementBalanceMinor: 0 };
    const start = { bearer, procedure: "reconcile.start", input };
    const first = guid.parse(dataOf(await doors.call("rest", start)));
    const retry = guid.parse(
      dataOf(
        await doors.call("trpc", {
          ...start,
          input: { ...input, inboxItemId: undefined, requestId: undefined },
        }),
      ),
    );
    expect({ sameId: retry.id === first.id, ...(await reconciliationCounts(spaceId)) }).toEqual({
      sameId: true,
      rowCount: 1,
      auditCount: 1,
    });
  } finally {
    await owner.user.drop();
  }
});

test("a reconciliation roll overflow returns 400 without a comparison, mark or audit", async () => {
  const owner = await doors.mintPerson("overflow", home);
  try {
    const { spaceId, jwt: bearer } = owner;
    const accountId = await mintAccount(db, spaceId, "EUR");
    await sql`update accounts set history_complete_from='2026-10-28' where id=${accountId}`;
    await sql`insert into valuations(space_id,account_id,currency,date,value_minor,kind)
      values (${spaceId},${accountId},'EUR','2026-10-28',9007199254740990,'opening_anchor')`;
    const transactionId = await insertInBase(
      db,
      { spaceId, accountId, currency: "EUR" },
      {
        bookedDate: "2026-10-29",
        amountMinor: 100,
      },
    );
    const response = await doors.call("rest", {
      bearer,
      procedure: "reconcile.start",
      input: { accountId, currency: "EUR", statementDate, statementBalanceMinor: 0 },
    });
    expect(await reconciliationCounts(spaceId)).toEqual({ rowCount: 0, auditCount: 0 });
    expect(
      await sql`select reconciled_at from transactions where id=${transactionId}`,
    ).toMatchObject([{ reconciled_at: null }]);
    expect(response).toMatchObject({
      ok: false,
      status: 400,
      refusal: { code: "BAD_REQUEST", reason: "difference_out_of_range" },
    });
  } finally {
    await owner.user.drop();
  }
});

test.each([
  ["valuation", "history_shallow"],
  ["derived", "history_shallow"],
  ["none", "no_balance"],
])(
  "reconciliation and accounts.balances give the same coverage reason for %s: %s",
  async (source, reason) => {
    const owner = await doors.mintPerson("coverage", home);
    try {
      const { spaceId, jwt: bearer } = owner;
      const accountId = await mintAccount(db, spaceId, "EUR");
      const date = "2026-10-15";
      if (source === "valuation") {
        await sql`insert into valuations(space_id,account_id,currency,date,value_minor,kind)
          values (${spaceId},${accountId},'EUR','2026-10-20',700,'current_anchor')`;
      } else if (source === "none") {
        await sql`update accounts set history_complete_from='2026-10-20' where id=${accountId}`;
      }
      const id = await insertInBase(
        db,
        { spaceId, accountId, currency: "EUR" },
        { bookedDate: date, amountMinor: 700 },
      );
      if (source === "derived") {
        await sql`insert into account_balances_daily(space_id,account_id,currency,date,balance_minor,source)
          values (${spaceId},${accountId},'EUR','2026-10-20',700,'derived')`;
      } else {
        await db.transaction((tx) => snapshotSpace(tx, spaceId, statementDate));
      }
      const balances = dataOf(
        await doors.call("rest", {
          bearer,
          procedure: "accounts.balances",
          input: { date },
        }),
      );
      expect(balances).toMatchObject({ state: "not_available", reason });
      const result = dataOf(
        await doors.call("rest", {
          bearer,
          procedure: "reconcile.start",
          input: { accountId, currency: "EUR", statementDate: date, statementBalanceMinor: 700 },
        }),
      );
      expect(await sql`select reconciled_at from transactions where id=${id}`).toMatchObject([
        { reconciled_at: null },
      ]);
      expect(result).toMatchObject({
        status: "not_available",
        reason,
        ledgerBalanceMinor: null,
        differenceMinor: null,
      });
    } finally {
      await owner.user.drop();
    }
  },
);

const empty = {
  duplicate: 0,
  transfer_pair: 0,
  splits_stale: 0,
  needs_review: 0,
  receipt_match: 0,
  recurring_suggestion: 0,
};
const page = z.object({
  items: z.array(z.object({ kind: z.string(), createdAt: z.iso.datetime() })),
  nextOffset: z.int().nullable(),
});

for (const door of DOORS)
  test(`[control:S9-QUEUE] ${door} agrees on every page, merge, Undo and dismissal`, async () => {
    const owner = await doors.mintPerson("queue", home);
    const other = await doors.mintPerson("foreign", home);
    try {
      const { spaceId } = owner;
      const scopes = [
        "transactions.read",
        "transactions.write",
        "inbox.read",
        "inbox.write",
        "transfers.read",
        "notifications.write",
      ];
      const bearer = await doors.mintKey(owner, scopes);
      const reader = await doors.mintKey(owner, ["transactions.read"]);
      const foreign = await doors.mintKey(other, scopes);
      const account = {
        spaceId,
        accountId: await mintAccount(db, spaceId, "EUR"),
        currency: "EUR",
      };
      const summary = async (key = bearer) =>
        dataOf(await doors.call(door, { procedure: "duplicates.summary", bearer: key, input: {} }));
      const find = async (key: string, offset: number) =>
        dataOf(
          await doors.call(door, {
            procedure: "duplicates.find",
            bearer: key,
            input: { offset, limit: 1 },
          }),
        );
      const before = { total: 0, affectsFigures: 0, byKind: empty, oldestAt: null };
      expect(await summary()).toEqual({ state: "ready", data: before });
      expect(await find(reader, 0)).toMatchObject({ complete: true, items: [], summary: before });

      const receipt = crypto.randomUUID();
      await db.insert(inboxItems).values({
        spaceId,
        id: receipt,
        source: "upload",
        type: "receipt",
        filePaths: [spaceId + "/inbox/receipt.pdf"],
        date: statementDate,
        receivedAt: "2026-10-28T00:00:00Z",
        status: "pending",
        merchantGuess: "Synthetic Mill",
        amountMinor: 1000,
        currency: "EUR",
      });
      await insertInBase(db, account, {
        rawDescription: "Synthetic Mill",
        notes: "Keep",
        lockedFields: ["notes"],
      });
      dataOf(await doors.call(door, { bearer, procedure: "inbox.match", input: { id: receipt } }));
      const row = () =>
        insertInBase(db, account, { rawDescription: "Platform", amountMinor: -300 });
      const [aId, bId] = orderedIds(await row(), await row());
      const candidateId = crypto.randomUUID();
      await db.insert(duplicateCandidates).values({
        id: candidateId,
        spaceId,
        aId,
        bId,
        tier: 4,
        score: 1,
        evidence: { sameAmount: true, daysApart: 0, descriptorSimilarity: 1 },
        createdAt,
      });
      await insertInBase(db, account, { status: "needs_review" });
      await insertInBase(db, account, { splitsStale: true });
      const outgoing = await insertInBase(db, account, { amountMinor: -450 });
      const incoming = await insertInBase(
        db,
        { ...account, accountId: await mintAccount(db, spaceId, "EUR") },
        { amountMinor: 450 },
      );
      const [left, right] = orderedIds(outgoing, incoming);
      await db.insert(transferSuggestions).values({
        spaceId,
        aId: left,
        bId: right,
        kind: "transfer",
        score: "0.8000",
        status: "open",
        createdAt,
      });
      const verify = async (duplicate: number) => {
        const byKind = {
          ...empty,
          duplicate,
          transfer_pair: 1,
          needs_review: 1,
          splits_stale: 1,
          receipt_match: 1,
        };
        const expected = {
          total: 4 + duplicate,
          affectsFigures: 3 + duplicate,
          byKind,
          oldestAt: "2026-10-28T00:00:00.000Z",
        };
        expect(await summary(reader)).toEqual({ state: "ready", data: expected });
        expect(await find(reader, 0)).toMatchObject({ complete: false, summary: expected });
        const kinds = [];
        for (let offset = 0; offset < expected.total; offset++) {
          const result = await find(bearer, offset);
          expect(result).toMatchObject({ summary: expected, complete: true });
          const { items, nextOffset } = page.parse(result);
          expect(items).toHaveLength(1);
          expect(nextOffset).toBe(offset + 1 < expected.total ? offset + 1 : null);
          if (offset === 0) expect(items[0]?.createdAt).toBe(expected.oldestAt);
          kinds.push(items[0]?.kind);
        }
        expect(kinds.sort()).toEqual(
          Object.entries(byKind)
            .filter(([, count]) => count > 0)
            .map(([kind]) => kind)
            .sort(),
        );
      };
      await verify(1);
      const merge = { procedure: "duplicates.merge", input: { candidateId, choice: aId }, bearer };
      const dismiss = { procedure: "duplicates.dismiss", input: { candidateId }, bearer };
      const unchanged = async () =>
        sql`select status,(select count(*) from activities where space_id=${spaceId} and band='audit') as audits from duplicate_candidates where id=${candidateId}`;
      const snapshot = await unchanged();
      for (const call of [merge, dismiss]) {
        expect(refusalOf(await doors.call(door, { ...call, bearer: foreign }))).toEqual({
          code: "FORBIDDEN",
        });
        expect(refusalOf(await doors.call(door, { ...call, bearer: reader })).code).toBe(
          "SCOPE_REQUIRED",
        );
      }
      const ask = await doors.call(door, merge);
      if (ask.ok || !ask.confirmToken) throw new Error("Missing merge confirmation");
      const retry = { ...merge, confirmToken: ask.confirmToken };
      expect(
        refusalOf(await doors.call(door, { ...retry, input: { candidateId, choice: bId } })).code,
      ).toBe("CONFIRM_REQUIRED");
      expect(refusalOf(await doors.call(door, { ...retry, bearer: owner.jwt })).code).toBe(
        "CONFIRM_REQUIRED",
      );
      try {
        setSystemTime(new Date(Date.now() + CONFIRM_TOKEN_TTL_MS + 1));
        expect(refusalOf(await doors.call(door, retry)).code).toBe("CONFIRM_REQUIRED");
      } finally {
        setSystemTime();
      }
      expect(await unchanged()).toEqual(snapshot);
      const { activityId } = z
        .object({ activityId: z.guid() })
        .parse(dataOf(await doors.confirmed(door, merge)));
      await verify(0);
      dataOf(
        await doors.confirmed(door, {
          bearer,
          procedure: "activities.undo",
          input: { id: activityId },
        }),
      );
      await verify(1);
      dataOf(await doors.call(door, dismiss));
      await verify(0);
    } finally {
      await owner.user.drop();
      await other.user.drop();
    }
  }, 30000);

test("[control:S9-SCOPE] discovery and execution require the same Scopes on an empty or unavailable result", async () => {
  const owner = await doors.mintPerson("scope", home);
  try {
    const reader = await doors.mintKey(owner, ["transactions.read", "accounts.read"]);
    const writer = await doors.mintKey(owner, ["transactions.write", "accounts.read"]);
    const disabled = await doors.mintKey(owner, ["transactions.read"], ["duplicates_summary"]);
    const listed = async (bearer: string) => {
      const response = await doors.rpc(bearer, { method: "tools/list" });
      const { result } = z
        .object({ result: z.object({ tools: z.array(z.object({ name: z.string() })) }) })
        .parse(await response.json());
      return result.tools
        .map((t) => t.name)
        .filter((name) => /^(duplicates|reconcile)_/.test(name))
        .sort();
    };
    expect(await listed(reader)).toEqual([
      "duplicates_find",
      "duplicates_summary",
      "reconcile_status",
    ]);
    expect(await listed(writer)).toEqual([
      "duplicates_dismiss",
      "duplicates_merge",
      "reconcile_start",
    ]);
    expect(await listed(disabled)).toEqual(["duplicates_find", "reconcile_status"]);
    expect(
      (
        await doors.rpc(disabled, {
          method: "tools/call",
          params: { name: "duplicates_summary", arguments: {} },
        })
      ).status,
    ).toBe(403);
    const accountId = await mintAccount(db, owner.spaceId, "EUR");
    const input = { accountId, statementDate, statementBalanceMinor: 0, currency: "EUR" };
    const start = { procedure: "reconcile.start", input };
    for (const call of [start, { procedure: "duplicates.summary", input: {} }]) {
      expect(refusalOf(await doors.call("rest", { ...call, bearer: "" })).code).toBe(
        "UNAUTHORIZED",
      );
    }
    expect(
      refusalOf(
        await doors.call("rest", {
          ...start,
          input: { ...input, inboxItemId: crypto.randomUUID() },
          bearer: writer,
        }),
      ),
    ).toEqual({ code: "SCOPE_REQUIRED", requiredScope: "inbox.read" });
    const flags = [
      "--json",
      "reconcile",
      "start",
      "--account-id",
      accountId,
      "--currency",
      "EUR",
      "--statement-date",
      statementDate,
      "--statement-balance-minor",
      "0",
    ];
    const started = await doors.cli(writer, flags);
    expect(started.exitCode).toBe(0);
    const result = JSON.parse(started.stdout);
    const { id } = guid.parse(result);
    expect(result).toMatchObject({
      status: "not_available",
      reason: "no_balance",
      differenceMinor: null,
      ledgerBalanceMinor: null,
    });
    const read = { procedure: "reconcile.status", input: { id } };
    expect(dataOf(await doors.call("mcp", { ...read, bearer: reader }))).toEqual(result);
    expect(refusalOf(await doors.call("mcp", { ...read, bearer: writer })).code).toBe(
      "SCOPE_REQUIRED",
    );
    const admin = await db.transaction((tx) =>
      inRole(tx, { role: "authenticated", userId: ADMIN_ID, aal: "aal2" }, (role) =>
        role.execute(drizzleSql`select id from reconciliations where id=${id}`),
      ),
    );
    expect(admin).toHaveLength(0);
    await sql`update accounts set current_minor=100,history_complete_from='2026-10-01' where id=${accountId}`;
    expect(dataOf(await doors.call("rest", { ...start, bearer: writer }))).toEqual(result);
    const fresh = dataOf(
      await doors.call("rest", {
        ...start,
        bearer: writer,
        input: { ...input, requestId: crypto.randomUUID() },
      }),
    );
    expect(fresh).toMatchObject({
      status: "mismatch",
      differenceMinor: -100,
      ledgerBalanceMinor: 100,
    });
    for (const via of DOORS)
      expect(
        dataOf(await doors.call(via, { ...read, input: guid.parse(fresh), bearer: reader })),
      ).toEqual(fresh);
  } finally {
    await owner.user.drop();
  }
}, 20000);

for (const door of DOORS) {
  test(`[control:S9-BALANCE] ${door} needs accounts.read to compare a statement or read the comparison`, async () => {
    const owner = await doors.mintPerson("balance", home);
    const { spaceId } = owner;
    try {
      const accountId = await mintAccount(db, spaceId, "EUR");
      await sql`update accounts set current_minor=700, history_complete_from='2026-10-01' where id=${accountId}`;
      const input = { accountId, currency: "EUR", statementDate, statementBalanceMinor: 1 };
      const start = { procedure: "reconcile.start", input };
      const withoutAccounts = await doors.mintKey(owner, [
        "transactions.read",
        "transactions.write",
      ]);
      const refusal = { code: "SCOPE_REQUIRED", requiredScope: "accounts.read" };
      for (const id of [accountId, crypto.randomUUID(), "malformed"])
        expect(
          refusalOf(
            await doors.call(door, {
              ...start,
              input: { ...input, accountId: id },
              bearer: withoutAccounts,
            }),
          ),
        ).toEqual(refusal);
      expect(await reconciliationCounts(spaceId)).toEqual({ rowCount: 0, auditCount: 0 });

      const writer = await doors.mintKey(owner, ["transactions.write", "accounts.read"]);
      const result = dataOf(await doors.call(door, { ...start, bearer: writer }));
      expect(result).toMatchObject({
        status: "mismatch",
        ledgerBalanceMinor: 700,
        differenceMinor: -699,
      });
      const read = { procedure: "reconcile.status", input: guid.parse(result) };
      for (const id of [read.input.id, crypto.randomUUID()])
        expect(
          refusalOf(await doors.call(door, { ...read, input: { id }, bearer: withoutAccounts })),
        ).toEqual(refusal);
      const reader = await doors.mintKey(owner, ["transactions.read", "accounts.read"]);
      expect(dataOf(await doors.call(door, { ...read, bearer: reader }))).toEqual(result);
      expect(await reconciliationCounts(spaceId)).toEqual({ rowCount: 1, auditCount: 1 });
    } finally {
      await owner.user.drop();
    }
  }, 20000);
}

test("[control:S10-RETRY] only a fresh request repeats the agreement and audit, without replacing a mark", async () => {
  const owner = await doors.mintPerson("agreement", home);
  const { spaceId, jwt: bearer } = owner;
  try {
    const accountId = await mintAccount(db, spaceId, "EUR");
    const account = { accountId, spaceId, currency: "EUR" };
    await sql`update accounts set current_minor=500,history_complete_from='2026-10-01' where id=${accountId}`;
    const first = await insertInBase(db, account, { amountMinor: 500 });
    const input = {
      accountId,
      currency: "EUR",
      statementDate,
      statementBalanceMinor: 500,
      requestId: crypto.randomUUID(),
    };
    const start = { procedure: "reconcile.start", bearer, input };
    const result = dataOf(await doors.call("trpc", start));
    expect(result).toMatchObject({ status: "agreed", differenceMinor: 0 });
    const marks = async () => [
      ...(await sql`select id,reconciled_at::text as at from transactions
      where space_id=${spaceId} and reconciled_at is not null order by reconciled_at,id`),
    ];
    const original = await marks();
    expect(original).toMatchObject([{ id: first }]);
    const second = await insertInBase(db, account, { amountMinor: -100 });
    expect(dataOf(await doors.call("rest", start))).toEqual(result);
    expect(await reconciliationCounts(spaceId)).toEqual({ rowCount: 1, auditCount: 1 });
    expect(await marks()).toEqual(original);
    const fresh = dataOf(
      await doors.call("mcp", { ...start, input: { ...input, requestId: crypto.randomUUID() } }),
    );
    expect(fresh).toMatchObject({ status: "agreed", differenceMinor: 0 });
    expect(guid.parse(fresh).id).not.toBe(guid.parse(result).id);
    expect(await reconciliationCounts(spaceId)).toEqual({ rowCount: 2, auditCount: 2 });
    expect(await marks()).toMatchObject([...original, { id: second }]);
    expect(
      dataOf(
        await doors.call("cli", {
          bearer,
          procedure: "reconcile.status",
          input: guid.parse(fresh),
        }),
      ),
    ).toEqual(fresh);
  } finally {
    await owner.user.drop();
  }
}, 20000);

test("[control:S10-DOORS] four Doors agree on all three outcomes and the review counts after replay", async () => {
  const owner = await doors.mintPerson("replayed", home);
  const { spaceId, jwt: bearer } = owner;
  try {
    const accountId = await mintAccount(db, spaceId, "EUR");
    const account = { spaceId, accountId, currency: "EUR" };
    const row = { rawDescription: "Station" };
    const canonical = await insertInBase(db, account, row);
    const loser = await insertInBase(db, account, row);
    await mergeReceipt(api, db, owner, loser, canonical);
    const held = await insertInBase(db, account, {
      status: "needs_review",
      bookedDate: "2026-10-31",
    });
    const start = async (balance: number) =>
      dataOf(
        await doors.call("rest", {
          procedure: "reconcile.start",
          bearer,
          input: {
            accountId,
            statementDate,
            currency: "EUR",
            statementBalanceMinor: balance,
            requestId: crypto.randomUUID(),
          },
        }),
      );
    const missing = await start(0);
    expect(missing).toMatchObject({
      status: "not_available",
      reason: "no_balance",
      differenceMinor: null,
      ledgerBalanceMinor: null,
    });
    await sql`update accounts set history_complete_from='2026-10-01' where id=${accountId}`;
    await sql`insert into valuations(space_id,account_id,currency,date,value_minor,kind)
      values (${spaceId},${accountId},'EUR','2026-10-01',1500,'opening_anchor')`;
    const different = await start(499);
    expect(different).toMatchObject({
      status: "mismatch",
      differenceMinor: -1,
      ledgerBalanceMinor: 500,
    });
    const agreed = await start(500);
    expect(agreed).toMatchObject({ status: "agreed", differenceMinor: 0, ledgerBalanceMinor: 500 });
    for (const transactionId of [canonical, loser, canonical])
      expect(
        await stores.jobs.transaction((tx) => detectDuplicates(tx, spaceId, { transactionId })),
      ).toEqual([]);
    const summary = { total: 1, affectsFigures: 1, byKind: { ...empty, needs_review: 1 } };
    for (const door of DOORS) {
      for (const result of [missing, different, agreed])
        expect(
          dataOf(
            await doors.call(door, {
              bearer,
              procedure: "reconcile.status",
              input: guid.parse(result),
            }),
          ),
        ).toEqual(result);
      expect(
        dataOf(await doors.call(door, { bearer, procedure: "duplicates.summary", input: {} })),
      ).toMatchObject({ state: "ready", data: summary });
      expect(
        dataOf(await doors.call(door, { bearer, procedure: "duplicates.find", input: {} })),
      ).toMatchObject({ summary, items: [{ kind: "needs_review", id: held }] });
    }
    expect(await reconciliationCounts(spaceId)).toEqual({ rowCount: 3, auditCount: 3 });
  } finally {
    await owner.user.drop();
  }
}, 20000);

async function decisionHistory(spaceId: string) {
  return {
    rows: [...(await sql`select * from transactions where space_id=${spaceId} order by id`)],
    statements: [
      ...(await sql`select * from reconciliations where space_id=${spaceId} order by id`),
    ],
    candidates: [
      ...(await sql`select * from duplicate_candidates where space_id=${spaceId} order by id`),
    ],
    refusals: [
      ...(await sql`select * from rejected_transfers where space_id=${spaceId} order by id`),
    ],
    audits: [
      ...(await sql`select id from activities where space_id=${spaceId} and type='reconciliation_started' order by id`),
    ],
  };
}

async function recordDecisions({ spaceId, jwt: bearer }: { spaceId: string; jwt: string }) {
  const accountId = await mintAccount(db, spaceId, "EUR");
  const account = { spaceId, accountId, currency: "EUR" };
  const debit = await insertInBase(db, account, { amountMinor: -300 });
  const copy = await insertInBase(db, account, { amountMinor: -300 });
  const credit = await insertInBase(
    db,
    { ...account, accountId: await mintAccount(db, spaceId, "EUR") },
    { amountMinor: 300 },
  );
  const [aId, bId] = orderedIds(debit, copy);
  await db.insert(duplicateCandidates).values({
    spaceId,
    aId,
    bId,
    tier: 4,
    score: 1,
    status: "dismissed",
    evidence: { sameAmount: true, daysApart: 0, descriptorSimilarity: 1 },
    createdAt,
  });
  const [left, right] = orderedIds(debit, credit);
  await sql`insert into rejected_transfers(space_id,a_id,b_id) values (${spaceId},${left},${right})`;
  await sql`update accounts set current_minor=400, history_complete_from='2026-10-01' where id=${accountId}`;
  const input = { accountId, currency: "EUR", statementDate, statementBalanceMinor: 400 };
  const result = dataOf(await doors.call("trpc", { bearer, procedure: "reconcile.start", input }));
  expect(result).toMatchObject({ status: "agreed", differenceMinor: 0 });
  const read = { procedure: "reconcile.status", input: guid.parse(result) };
  expect(dataOf(await doors.call("rest", { ...read, bearer }))).toEqual(result);
  const history = await decisionHistory(spaceId);
  expect(history.rows).toHaveLength(3);
  expect(history.statements).toHaveLength(1);
  expect(history.audits).toHaveLength(1);
  expect(history.candidates).toMatchObject([{ status: "dismissed" }]);
  expect(history.refusals).toMatchObject([{ a_id: left, b_id: right }]);
  return { read, input, debit, history };
}

test("[control:S10-SPACE] foreign Doors and jobs leave history intact and erasure removes one Space", async () => {
  const survivor = await doors.mintPerson("retained", home);
  try {
    const retained = await recordDecisions(survivor);
    const owner = await doors.mintPerson("erased", home);
    try {
      const original = await recordDecisions(owner);
      for (const id of [retained.read.input.id, crypto.randomUUID()]) {
        expect(
          refusalOf(
            await doors.call("rest", { ...retained.read, bearer: owner.jwt, input: { id } }),
          ),
        ).toEqual({ code: "FORBIDDEN" });
      }
      for (const accountId of [retained.input.accountId, crypto.randomUUID()]) {
        expect(
          refusalOf(
            await doors.call("trpc", {
              procedure: "reconcile.start",
              bearer: owner.jwt,
              input: { ...retained.input, accountId },
            }),
          ),
        ).toEqual({ code: "FORBIDDEN" });
      }
      await expect(
        stores.jobs.$client`select id from reconciliations where space_id=${owner.spaceId}`,
      ).rejects.toMatchObject({ code: "42501" });
      await stores.jobs.transaction(async (tx) => {
        const source = { transactionId: retained.debit };
        expect(await detectDuplicates(tx, owner.spaceId, source)).toEqual([]);
        expect((await detectTransfers(tx, owner.spaceId, source)).events).toEqual([]);
      });
      expect(await decisionHistory(owner.spaceId)).toEqual(original.history);
      expect(await decisionHistory(survivor.spaceId)).toEqual(retained.history);
    } finally {
      await owner.user.drop();
    }
    expect(await sql`select id from spaces where id=${owner.spaceId}`).toHaveLength(0);
    expect(await decisionHistory(owner.spaceId)).toEqual({
      rows: [],
      statements: [],
      candidates: [],
      refusals: [],
      audits: [],
    });
    expect(await decisionHistory(survivor.spaceId)).toEqual(retained.history);
  } finally {
    await survivor.user.drop();
  }
}, 20000);
