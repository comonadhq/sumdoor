import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { eq, getTableColumns, inArray, sql } from "drizzle-orm";

import { accounts, activities, transactions } from "../schema";
import { openOwnerTestDb, type OwnerTestDb } from "../test/owner";
import { inRole, type SeededPersonas } from "../test/roles";
import type { Db } from "./db";
import { createImportBatch } from "./import-batches";
import {
  insertTransactions,
  listTransactions,
  type NewTransaction,
  TRANSACTIONS_INSERT_ROWS_PER_STATEMENT,
  updateTransactions,
} from "./transactions";

const ROLES = ["sumdoor_service", "sumdoor_jobs", "authenticated"] as const;
const FINGERPRINT = "ab".repeat(32);
const ABSENT = { baseAmountMinor: null, baseCurrency: null, fxRate: null, fxRateDate: null };
const WHOLE = {
  baseAmountMinor: -84,
  baseCurrency: "EUR",
  fxRate: "1.1987000000",
  fxRateDate: "2026-03-01",
};
const STATED = {
  accountId: "",
  currency: "GBP",
  bookedDate: "2026-03-02",
  status: "posted" as const,
  amountMinor: -70,
  fingerprint: null,
  ...ABSENT,
};

type Accepts<Row> = Row extends NewTransaction ? true : false;
const acceptsStated: Accepts<typeof STATED> = true;
const acceptsWithout: {
  readonly [Key in keyof typeof STATED]: Accepts<Omit<typeof STATED, Key>>;
} = {
  accountId: false,
  currency: false,
  bookedDate: false,
  status: false,
  amountMinor: false,
  fingerprint: false,
  baseAmountMinor: false,
  baseCurrency: false,
  fxRate: false,
  fxRateDate: false,
};
const acceptsPostedWithNoAmount: Accepts<
  Omit<typeof STATED, "amountMinor"> & { readonly amountMinor: null }
> = false;

let helper: OwnerTestDb;
let personas: SeededPersonas;

beforeAll(async () => {
  helper = await openOwnerTestDb();
  personas = await helper.seededPersonas();
});

afterAll(() => helper?.close());

type Fixture = {
  readonly tx: Db;
  readonly spaceId: string;
  readonly mine: string;
  readonly foreign: { readonly spaceId: string; readonly accountId: string };
};

async function openAccount(tx: Db, spaceId: string): Promise<string> {
  const id = crypto.randomUUID();
  await tx.insert(accounts).values({
    id,
    spaceId,
    name: "Inserted into",
    kind: "checking",
    classification: "asset",
    currency: "GBP",
  });
  return id;
}

function as(role: (typeof ROLES)[number], work: (fixture: Fixture) => Promise<void>) {
  return helper.withRolledBackTransaction(async (outer) => {
    const { spaceId, userId } = personas.owner;
    const mine = await openAccount(outer, spaceId);
    const foreign = {
      spaceId: personas.other.spaceId,
      accountId: await openAccount(outer, personas.other.spaceId),
    };
    await outer.execute(
      sql`grant sumdoor_service, sumdoor_jobs to postgres with set true, inherit false`,
    );
    const run = (tx: Db) => work({ tx, spaceId, mine, foreign });
    switch (role) {
      case "authenticated":
        return inRole(outer, { role, userId }, run);
      case "sumdoor_service":
        return inRole(outer, { role }, run);
      case "sumdoor_jobs":
        await outer.execute(sql`set local role sumdoor_jobs`);
        return run(outer);
      default: {
        const exhaustive: never = role;
        return exhaustive;
      }
    }
  });
}

const refusedWith = (code: string) => ({ cause: { code } });

const rowsOf = (tx: Db, accountId: string) =>
  tx.select().from(transactions).where(eq(transactions.accountId, accountId));

describe("the one insert of Transactions", () => {
  test("[control:B08-S5-INSERT-STATED] the type refuses a row that leaves out a stated value, or that is posted with no amount", () => {
    expect(acceptsStated).toBe(true);
    expect(Object.values(acceptsWithout)).not.toContain(true);
    expect(acceptsPostedWithNoAmount).toBe(false);
  });

  test.each(ROLES)(
    "[control:B08-S5-INSERT-ONE] %s lands one row, and its stated values, defaults and Space read back",
    async (role) => {
      await as(role, async ({ tx, spaceId, mine }) => {
        const stated = { ...STATED, accountId: mine, fingerprint: FINGERPRINT, ...WHOLE };
        const ids = await insertTransactions(tx, spaceId, [stated]);
        expect(ids).toHaveLength(1);
        expect(await rowsOf(tx, mine)).toEqual([
          expect.objectContaining({
            ...stated,
            id: ids[0],
            spaceId,
            effectiveDate: "2026-03-02",
            kind: "standard",
            flowType: "uncategorised",
            lockedFields: [],
          }),
        ]);
      });
    },
  );

  test.each(ROLES)(
    "[control:B08-S5-INSERT-MANY] %s lands more rows than one statement takes, each with all its columns, and gets the ids in the order given",
    async (role) => {
      await as(role, async ({ tx, spaceId, mine }) => {
        const importBatchId = crypto.randomUUID();
        await createImportBatch(tx, spaceId, {
          id: importBatchId,
          accountId: mine,
          source: "csv",
          fileSha256: FINGERPRINT,
          signage: "outflow_negative",
          status: "completed",
        });
        const [kept = ""] = await insertTransactions(tx, spaceId, [{ ...STATED, accountId: mine }]);
        const full = {
          ...STATED,
          ...WHOLE,
          accountId: mine,
          fingerprint: FINGERPRINT,
          authorizedDate: "2026-03-01",
          providerBankRef: "ref",
          pendingProviderId: "pending",
          originalAmountMinor: -99,
          originalCurrency: "USD",
          kind: "refund",
          flowType: "refund",
          flowTypeOverride: "income",
          categoryId: null,
          rawDescription: "RAW",
          displayName: "Shown",
          counterpartyName: "Other party",
          method: "card_purchase",
          mcc: "5411",
          paymentChannel: "online",
          providerCategory: "groceries",
          providerMode: "normal",
          providerMerchantId: "merchant",
          merchantId: null,
          merchantSource: "descriptor",
          merchantConfidence: 60,
          transferId: null,
          countryCode: "GB",
          countrySource: "mcc",
          countryConfidence: 60,
          lat: 51.5,
          lon: -0.1,
          recurringSeriesId: null,
          reconciledAt: "2026-03-03 00:00:00+00",
          mergedIntoId: kept,
          supersededById: kept,
          removedAt: "2026-03-04 00:00:00+00",
          lockedFields: ["notes"],
          splitsStale: true,
          synthetic: true,
          notes: "Note",
          manual: true,
          importBatchId,
        } as const satisfies Partial<NewTransaction>;
        const rows = Array.from(
          { length: TRANSACTIONS_INSERT_ROWS_PER_STATEMENT + 2 },
          (_, at) => ({
            ...full,
            providerTxnId: `row-${at}`,
            ...(at % 2 === 0 ? { id: crypto.randomUUID() } : {}),
          }),
        );
        expect([...Object.keys(rows[0] ?? {}), "spaceId", "effectiveDate"].sort()).toEqual(
          Object.keys(getTableColumns(transactions)).sort(),
        );

        const ids = await insertTransactions(tx, spaceId, rows);
        const stored = await tx
          .select()
          .from(transactions)
          .where(eq(transactions.importBatchId, importBatchId));
        const byId = new Map(stored.map((row) => [row.id, row]));
        expect(ids.map((id) => byId.get(id)?.providerTxnId)).toEqual(
          rows.map((row) => row.providerTxnId),
        );
        expect(byId.get(rows[0]?.id ?? "")).toEqual({
          ...full,
          id: rows[0]?.id ?? "",
          providerTxnId: "row-0",
          spaceId,
          effectiveDate: "2026-03-01",
        });
      });
    },
  );

  test.each(ROLES)(
    "[control:B08-S5-INSERT-ATOMIC] %s cannot use the Account of another Space, and no row of that call lands",
    async (role) => {
      await as(role, async ({ tx, spaceId, mine, foreign }) => {
        const own = { ...STATED, accountId: mine };
        const rows = Array.from({ length: TRANSACTIONS_INSERT_ROWS_PER_STATEMENT }, () => own);
        await expect(
          insertTransactions(tx, spaceId, [...rows, { ...own, accountId: foreign.accountId }]),
        ).rejects.toMatchObject(refusedWith("23503"));
        expect(await rowsOf(tx, mine)).toEqual([]);
        expect(await insertTransactions(tx, spaceId, [own])).toHaveLength(1);
        expect(await rowsOf(tx, mine)).toHaveLength(1);
      });
    },
  );

  test("[control:B08-S5-INSERT-SPACE] a User cannot insert into the Space of another User", async () => {
    await as("authenticated", async ({ tx, spaceId, mine, foreign }) => {
      await expect(
        insertTransactions(tx, foreign.spaceId, [{ ...STATED, accountId: foreign.accountId }]),
      ).rejects.toMatchObject(refusedWith("42501"));
      expect(await insertTransactions(tx, spaceId, [{ ...STATED, accountId: mine }])).toHaveLength(
        1,
      );
    });
  });

  test("[control:B08-S5-INSERT-SILENT] the insert writes no Activity, and a call with no row writes nothing", async () => {
    await as("sumdoor_service", async ({ tx, spaceId, mine }) => {
      const count = () => tx.$count(activities, eq(activities.spaceId, spaceId));
      const before = await count();
      await insertTransactions(tx, spaceId, [{ ...STATED, accountId: mine }]);
      expect(await insertTransactions(tx, spaceId, [])).toEqual([]);
      expect(await count()).toBe(before);
      expect(await rowsOf(tx, mine)).toHaveLength(1);
    });
  });
});

describe("a Transaction whose amount is not known", () => {
  const HELD = {
    ...STATED,
    ...ABSENT,
    status: "needs_review",
    amountMinor: null,
    rawDescription: "HELD FOR REVIEW",
  } as const;

  test.each(ROLES)(
    "[control:B08-S5-HELD-ROW] %s holds it with its foreign figure, and a list gives null and never 0",
    async (role) => {
      await as(role, async ({ tx, spaceId, mine }) => {
        const [id = ""] = await insertTransactions(tx, spaceId, [
          { ...HELD, accountId: mine, originalAmountMinor: -500, originalCurrency: "JPY" },
        ]);
        const filters = { accountId: mine };
        const { items } = await listTransactions(tx, spaceId, { filters });
        expect(items).toEqual([
          expect.objectContaining({
            id,
            amountMinor: null,
            baseAmountMinor: null,
            fingerprint: null,
            originalAmountMinor: -500,
            originalCurrency: "JPY",
          }),
        ]);
        for (const bound of [{ amountMinMinor: 0 }, { amountMaxMinor: 0 }]) {
          const bounded = await listTransactions(tx, spaceId, {
            filters: { ...filters, ...bound },
          });
          expect(bounded.items).toEqual([]);
        }
      });
    },
  );

  test("[control:B08-S5-HELD-UPDATE] it takes a new description with no fingerprint only, and an amount with one only", async () => {
    await as("authenticated", async ({ tx, spaceId, mine }) => {
      const [id = ""] = await insertTransactions(tx, spaceId, [{ ...HELD, accountId: mine }]);
      const describe = (fingerprint: string | null) =>
        updateTransactions(tx, spaceId, {
          ids: [id],
          actor: "system",
          patch: { rawDescription: "RENAMED" },
          fingerprint,
        });
      const resolve = (fingerprint: string | null) =>
        updateTransactions(tx, spaceId, {
          ids: [id],
          actor: "user",
          patch: { amountMinor: -420, status: "posted" },
          fingerprint,
        });
      await expect(describe(FINGERPRINT)).rejects.toMatchObject({ code: "invalid_patch" });
      expect(await describe(null)).toMatchObject({ ok: true });
      await expect(resolve(null)).rejects.toMatchObject({ code: "invalid_patch" });
      expect(await resolve(FINGERPRINT)).toMatchObject({
        ok: true,
        events: [{ payload: { transactionId: id } }],
      });
      expect(
        await tx
          .select({ amountMinor: transactions.amountMinor, status: transactions.status })
          .from(transactions)
          .where(inArray(transactions.id, [id])),
      ).toEqual([{ amountMinor: -420, status: "posted" }]);
    });
  });
});
