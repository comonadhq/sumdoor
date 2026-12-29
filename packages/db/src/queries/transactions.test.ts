import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { eq, sql } from "drizzle-orm";

import * as dbRoot from "../index";
import {
  accounts,
  attachments,
  categories,
  importBatches,
  tags,
  transactions,
  transactionSplits,
  transactionTags,
  wallets,
} from "../schema";
import { openOwnerTestDb, type OwnerTestDb } from "../test/owner";
import { inRole, openRoleTestDb, type RoleTestDb, type SeededPersonas } from "../test/roles";
import { MinorUnitsError } from "../types";
import type { Db } from "./db";
import {
  getTransactionById,
  isRemovableTransaction,
  listTransactions,
  LOCKABLE_TRANSACTION_COLUMNS,
  lockVisibleTransactionsByIds,
  planTransactionUpdateColumns,
  removeTransactions,
  restoreTransaction,
  searchTransactions,
  TRANSACTION_FX_SNAPSHOT_COLUMNS,
  type TransactionFilters,
  TRANSACTIONS_LIST_DEFAULT_LIMIT,
  TRANSACTIONS_LIST_MAX_LIMIT,
  TransactionsQueryError,
  updateTransactions,
  updateTransactionSnapshot,
  visibleTransactionsWhere,
} from "./transactions";

const REPO_ROOT = resolve(import.meta.dir, "../../../..");
const API_SRC_DIR = join(REPO_ROOT, "apps/api/src");
const TRANSACTIONS_QUERY_FILE = join(import.meta.dir, "transactions.ts");

let helper: RoleTestDb;
let ownerHelper: OwnerTestDb;
let personas: SeededPersonas;

beforeAll(async () => {
  helper = await openRoleTestDb();
  ownerHelper = await openOwnerTestDb();
  personas = await helper.seededPersonas();
});

afterAll(async () => {
  await ownerHelper?.close();
  await helper?.close();
});

function assertNoBigInt(value: unknown, path = "root"): void {
  if (typeof value === "bigint") {
    throw new Error(`unexpected bigint at ${path}`);
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      assertNoBigInt(value[i], `${path}[${i}]`);
    }
    return;
  }
  if (typeof value === "object" && value !== null) {
    for (const [key, nested] of Object.entries(value)) {
      assertNoBigInt(nested, `${path}.${key}`);
    }
  }
}

async function seedWalletAndAccount(
  tx: Db,
  spaceId: string,
  name: string,
  currency: string,
): Promise<{ readonly walletId: string; readonly accountId: string }> {
  const [wallet] = await tx
    .insert(wallets)
    .values({ spaceId, name: `${name} Wallet` })
    .returning({ id: wallets.id });
  if (wallet === undefined) {
    throw new Error("expected inserted wallet");
  }
  const [account] = await tx
    .insert(accounts)
    .values({
      spaceId,
      walletId: wallet.id,
      name,
      kind: "checking",
      classification: "asset",
      currency,
      manual: true,
    })
    .returning({ id: accounts.id });
  if (account === undefined) {
    throw new Error("expected inserted account");
  }
  return { walletId: wallet.id, accountId: account.id };
}

describe("packages/db/src/queries/transactions.ts", () => {
  test("[control:B07-S5-TRANSACTIONS-LIST] lists in (effective_date, id) descending order with tie-breaking across pages, enforces limit bounds and cursor validation, and returns safe-integer numbers only", async () => {
    await helper.withRolledBackRole({ role: "sumdoor_service" }, async (tx) => {
      const { accountId } = await seedWalletAndAccount(
        tx,
        personas.owner.spaceId,
        "List GBP",
        "GBP",
      );
      const batchRows = Array.from({ length: 55 }, (_, idx) => {
        const day = String((idx % 10) + 1).padStart(2, "0");
        return {
          spaceId: personas.owner.spaceId,
          accountId,
          bookedDate: `2026-03-${day}`,
          amountMinor: idx % 2 === 0 ? -(idx + 1) * 100 : (idx + 1) * 100,
          currency: "GBP",
          baseAmountMinor: idx % 2 === 0 ? -(idx + 1) * 100 : (idx + 1) * 100,
          baseCurrency: "GBP",
          fxRate: "1.0000000000",
          fxRateDate: `2026-03-${day}`,
          status: "posted" as const,
          kind: "standard" as const,
          flowType: idx % 2 === 0 ? ("uncategorised" as const) : ("income" as const),
          rawDescription: `LIST ROW ${idx}`,
          manual: true,
        };
      });
      await tx.insert(transactions).values(batchRows);

      expect(TRANSACTIONS_LIST_DEFAULT_LIMIT).toBe(50);
      expect(TRANSACTIONS_LIST_MAX_LIMIT).toBe(200);

      const defaultFirst = await listTransactions(tx, personas.owner.spaceId, {
        filters: { accountId },
      });
      expect(defaultFirst.items).toHaveLength(50);
      expect(defaultFirst.nextCursor).not.toBeNull();
      assertNoBigInt(defaultFirst);
      for (const item of defaultFirst.items) {
        expect(typeof item.amountMinor).toBe("number");
        expect(Number.isSafeInteger(item.amountMinor)).toBe(true);
        if (item.baseAmountMinor !== null) {
          expect(Number.isSafeInteger(item.baseAmountMinor)).toBe(true);
        }
      }

      const defaultSecond = await listTransactions(tx, personas.owner.spaceId, {
        filters: { accountId },
        cursor: defaultFirst.nextCursor ?? undefined,
      });
      expect(defaultSecond.items).toHaveLength(5);
      expect(defaultSecond.nextCursor).toBeNull();

      const allItems = [...defaultFirst.items, ...defaultSecond.items];
      expect(allItems).toHaveLength(55);
      const uniqueIds = new Set(allItems.map((row) => row.id));
      expect(uniqueIds.size).toBe(55);

      for (let i = 1; i < allItems.length; i += 1) {
        const prev = allItems[i - 1];
        const curr = allItems[i];
        if (prev === undefined || curr === undefined) {
          throw new Error("expected consecutive items");
        }
        const ordered =
          prev.effectiveDate > curr.effectiveDate ||
          (prev.effectiveDate === curr.effectiveDate && prev.id > curr.id);
        expect(ordered).toBe(true);
      }

      const sameDayAccount = await seedWalletAndAccount(
        tx,
        personas.owner.spaceId,
        "Tie GBP",
        "GBP",
      );
      await tx.insert(transactions).values([
        {
          spaceId: personas.owner.spaceId,
          accountId: sameDayAccount.accountId,
          bookedDate: "2026-03-10",
          authorizedDate: "2026-03-01",
          amountMinor: -100,
          currency: "GBP",
          status: "posted",
          kind: "standard",
          flowType: "uncategorised",
          rawDescription: "AUTHORIZED EARLIER",
          manual: true,
        },
        ...Array.from({ length: 5 }, (_, idx) => ({
          spaceId: personas.owner.spaceId,
          accountId: sameDayAccount.accountId,
          bookedDate: "2026-03-05",
          amountMinor: -(idx + 1) * 100,
          currency: "GBP",
          status: "posted" as const,
          kind: "standard" as const,
          flowType: "uncategorised" as const,
          rawDescription: `SAME DAY ${idx}`,
          manual: true,
        })),
      ]);

      const pagedTieIds: string[] = [];
      let tieCursor: string | undefined;
      let tiePages = 0;
      while (true) {
        const page = await listTransactions(tx, personas.owner.spaceId, {
          filters: { accountId: sameDayAccount.accountId },
          cursor: tieCursor,
          limit: 2,
        });
        tiePages += 1;
        for (const row of page.items) {
          pagedTieIds.push(row.id);
        }
        if (page.nextCursor === null) break;
        tieCursor = page.nextCursor;
      }
      expect(tiePages).toBe(3);
      expect(pagedTieIds).toHaveLength(6);
      expect(new Set(pagedTieIds).size).toBe(6);

      const orderedTie = await listTransactions(tx, personas.owner.spaceId, {
        filters: { accountId: sameDayAccount.accountId },
        limit: 10,
      });
      expect(orderedTie.items.map((r) => r.id)).toEqual(pagedTieIds);
      expect(orderedTie.items[orderedTie.items.length - 1]?.rawDescription).toBe(
        "AUTHORIZED EARLIER",
      );
      expect(orderedTie.items[orderedTie.items.length - 1]?.effectiveDate).toBe("2026-03-01");

      const maxAllowed = await listTransactions(tx, personas.owner.spaceId, {
        filters: { accountId },
        limit: 200,
      });
      expect(maxAllowed.items).toHaveLength(55);
      expect(maxAllowed.nextCursor).toBeNull();

      for (const badLimit of [0, -1, 201, 1.5, Number.NaN]) {
        await expect(
          listTransactions(tx, personas.owner.spaceId, { limit: badLimit }),
        ).rejects.toMatchObject({ name: "TransactionsQueryError", code: "invalid_limit" });
      }

      const validCursor = defaultFirst.nextCursor;
      if (validCursor === null) throw new Error("expected valid cursor");
      const base64urlAlphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
      const lastChar = validCursor[validCursor.length - 1];
      if (lastChar === undefined) throw new Error("expected non-empty cursor");
      const lastIndex = base64urlAlphabet.indexOf(lastChar);
      if (lastIndex < 0) throw new Error("expected base64url cursor character");
      const flippedChar = base64urlAlphabet[lastIndex ^ 1];
      if (flippedChar === undefined) throw new Error("expected flipped base64url character");
      const corruptedTrailingBits = `${validCursor.slice(0, -1)}${flippedChar}`;
      expect(corruptedTrailingBits).not.toBe(validCursor);
      expect(
        Buffer.from(corruptedTrailingBits, "base64url").equals(
          Buffer.from(validCursor, "base64url"),
        ),
      ).toBe(true);
      const badCursors = [
        "",
        "not!base64url",
        "a",
        "a".repeat(513),
        corruptedTrailingBits,
        Buffer.from(JSON.stringify({ v: 1, d: "2026-02-29", i: crypto.randomUUID() })).toString(
          "base64url",
        ),
        Buffer.from(JSON.stringify({ v: 1, d: "0000-01-01", i: crypto.randomUUID() })).toString(
          "base64url",
        ),
        Buffer.from(
          JSON.stringify({ v: 1, d: "2026-03-01", i: crypto.randomUUID(), m: "fts" }),
        ).toString("base64url"),
      ];
      for (const badCursor of badCursors) {
        await expect(
          listTransactions(tx, personas.owner.spaceId, { cursor: badCursor }),
        ).rejects.toMatchObject({ name: "TransactionsQueryError", code: "invalid_cursor" });
      }
    });
  });

  test("[control:B07-S5-TRANSACTIONS-FILTERS] applies all nine filters, hides merged/superseded/removed rows while keeping excluded rows, and rejects 2^53 amount bounds", async () => {
    await helper.withRolledBackRole({ role: "sumdoor_service" }, async (tx) => {
      const gbp = await seedWalletAndAccount(tx, personas.owner.spaceId, "Filter GBP", "GBP");
      const eur = await seedWalletAndAccount(tx, personas.owner.spaceId, "Filter EUR", "EUR");

      const [batch] = await tx
        .insert(importBatches)
        .values({
          spaceId: personas.owner.spaceId,
          accountId: gbp.accountId,
          source: "csv",
          fileSha256: "a".repeat(64),
          mapping: {},
          signage: "outflow_negative",
          rowCount: 1,
          status: "completed",
        })
        .returning({ id: importBatches.id });
      if (batch === undefined) throw new Error("expected import batch");

      const [tag] = await tx
        .insert(tags)
        .values({
          spaceId: personas.owner.spaceId,
          name: `Holiday-${crypto.randomUUID().slice(0, 8)}`,
        })
        .returning({ id: tags.id });
      if (tag === undefined) throw new Error("expected tag");

      const inserted = await tx
        .insert(transactions)
        .values([
          {
            spaceId: personas.owner.spaceId,
            accountId: gbp.accountId,
            bookedDate: "2024-01-10",
            amountMinor: -5000,
            currency: "GBP",
            status: "posted",
            kind: "standard",
            flowType: "discretionary_irregular",
            rawDescription: "OUTFLOW LOWER BOUND",
            importBatchId: batch.id,
            manual: true,
          },
          {
            spaceId: personas.owner.spaceId,
            accountId: gbp.accountId,
            bookedDate: "2024-01-15",
            amountMinor: -1000,
            currency: "GBP",
            status: "excluded",
            kind: "refund",
            flowType: "refund",
            rawDescription: "USER EXCLUDED VISIBLE",
            manual: true,
          },
          {
            spaceId: personas.owner.spaceId,
            accountId: eur.accountId,
            bookedDate: "2024-01-20",
            amountMinor: 2500,
            currency: "EUR",
            status: "pending",
            kind: "transfer",
            flowType: "transfer",
            rawDescription: "INFLOW UPPER BOUND",
            manual: true,
          },
          {
            spaceId: personas.owner.spaceId,
            accountId: gbp.accountId,
            bookedDate: "2024-01-25",
            amountMinor: -9000,
            currency: "GBP",
            status: "posted",
            kind: "standard",
            flowType: "essential_regular",
            rawDescription: "OUTSIDE RANGE LOW",
            manual: true,
          },
          {
            spaceId: personas.owner.spaceId,
            accountId: eur.accountId,
            bookedDate: "2024-01-26",
            amountMinor: 9000,
            currency: "EUR",
            status: "posted",
            kind: "standard",
            flowType: "income",
            rawDescription: "OUTSIDE RANGE HIGH",
            manual: true,
          },
          {
            spaceId: personas.owner.spaceId,
            accountId: gbp.accountId,
            bookedDate: "2024-01-05",
            amountMinor: -9500,
            currency: "GBP",
            status: "posted",
            kind: "standard",
            flowType: "uncategorised",
            rawDescription: "BEFORE DATE FROM",
            manual: true,
          },
          {
            spaceId: personas.owner.spaceId,
            accountId: gbp.accountId,
            bookedDate: "2024-01-02",
            authorizedDate: "2024-01-12",
            amountMinor: -9600,
            currency: "GBP",
            status: "posted",
            kind: "standard",
            flowType: "uncategorised",
            rawDescription: "AUTHORIZED INSIDE BOOKED BEFORE",
            manual: true,
          },
          {
            spaceId: personas.owner.spaceId,
            accountId: gbp.accountId,
            bookedDate: "2024-01-14",
            authorizedDate: "2024-01-04",
            amountMinor: -9700,
            currency: "GBP",
            status: "posted",
            kind: "standard",
            flowType: "uncategorised",
            rawDescription: "AUTHORIZED BEFORE BOOKED INSIDE",
            manual: true,
          },
        ])
        .returning({ id: transactions.id, rawDescription: transactions.rawDescription });

      const firstId = inserted[0]?.id;
      const excludedId = inserted[1]?.id;
      if (firstId === undefined || excludedId === undefined) {
        throw new Error("expected inserted transactions");
      }

      await tx.insert(transactionTags).values({
        spaceId: personas.owner.spaceId,
        transactionId: firstId,
        tagId: tag.id,
      });

      const hidden = await tx
        .insert(transactions)
        .values([
          {
            spaceId: personas.owner.spaceId,
            accountId: gbp.accountId,
            bookedDate: "2024-01-16",
            amountMinor: -1200,
            currency: "GBP",
            status: "posted",
            kind: "standard",
            flowType: "uncategorised",
            rawDescription: "HIDDEN MERGED ROW",
            mergedIntoId: firstId,
            manual: true,
          },
          {
            spaceId: personas.owner.spaceId,
            accountId: gbp.accountId,
            bookedDate: "2024-01-17",
            amountMinor: -1300,
            currency: "GBP",
            status: "pending",
            kind: "standard",
            flowType: "uncategorised",
            rawDescription: "HIDDEN SUPERSEDED ROW",
            supersededById: firstId,
            manual: true,
          },
          {
            spaceId: personas.owner.spaceId,
            accountId: gbp.accountId,
            bookedDate: "2024-01-18",
            amountMinor: -1400,
            currency: "GBP",
            status: "excluded",
            kind: "standard",
            flowType: "uncategorised",
            rawDescription: "HIDDEN REMOVED ROW",
            removedAt: "2024-01-19T00:00:00Z",
            manual: true,
          },
        ])
        .returning({ id: transactions.id });

      const byAccountGbp = await listTransactions(tx, personas.owner.spaceId, {
        filters: { accountId: gbp.accountId },
      });
      expect(byAccountGbp.items).toHaveLength(6);
      expect(byAccountGbp.items.some((r) => r.status === "excluded")).toBe(true);
      expect((await getTransactionById(tx, personas.owner.spaceId, excludedId))?.status).toBe(
        "excluded",
      );
      for (const hiddenRow of hidden) {
        expect(byAccountGbp.items.some((r) => r.id === hiddenRow.id)).toBe(false);
        expect(await getTransactionById(tx, personas.owner.spaceId, hiddenRow.id)).toBeNull();
      }

      const byCurrencyEur = await listTransactions(tx, personas.owner.spaceId, {
        filters: { currency: "eur", dateFrom: "2024-01-01", dateTo: "2024-01-31" },
      });
      expect(byCurrencyEur.items).toHaveLength(2);

      const byStatus = await listTransactions(tx, personas.owner.spaceId, {
        filters: { status: "excluded", dateFrom: "2024-01-01", dateTo: "2024-01-31" },
      });
      expect(byStatus.items).toHaveLength(1);
      expect(byStatus.items[0]?.rawDescription).toBe("USER EXCLUDED VISIBLE");

      const byKind = await listTransactions(tx, personas.owner.spaceId, {
        filters: { kind: "transfer", dateFrom: "2024-01-01", dateTo: "2024-01-31" },
      });
      expect(byKind.items).toHaveLength(1);

      const byFlowType = await listTransactions(tx, personas.owner.spaceId, {
        filters: {
          flowType: "discretionary_irregular",
          dateFrom: "2024-01-01",
          dateTo: "2024-01-31",
        },
      });
      expect(byFlowType.items).toHaveLength(1);

      const byTag = await listTransactions(tx, personas.owner.spaceId, {
        filters: { tagId: tag.id },
      });
      expect(byTag.items).toHaveLength(1);
      expect(byTag.items[0]?.id).toBe(firstId);

      const byBatch = await listTransactions(tx, personas.owner.spaceId, {
        filters: { importBatchId: batch.id },
      });
      expect(byBatch.items).toHaveLength(1);
      expect(byBatch.items[0]?.id).toBe(firstId);

      const byDateRange = await listTransactions(tx, personas.owner.spaceId, {
        filters: { dateFrom: "2024-01-10", dateTo: "2024-01-20" },
      });
      expect(byDateRange.items.map((r) => r.rawDescription)).toEqual([
        "INFLOW UPPER BOUND",
        "USER EXCLUDED VISIBLE",
        "AUTHORIZED INSIDE BOOKED BEFORE",
        "OUTFLOW LOWER BOUND",
      ]);

      const bySignedAmountRange = await listTransactions(tx, personas.owner.spaceId, {
        filters: {
          dateFrom: "2024-01-01",
          dateTo: "2024-01-31",
          amountMinMinor: -5000,
          amountMaxMinor: 2500,
        },
      });
      expect(new Set(bySignedAmountRange.items.map((r) => r.amountMinor))).toEqual(
        new Set([-5000, -1000, 2500]),
      );

      await expect(
        listTransactions(tx, personas.owner.spaceId, {
          filters: { amountMaxMinor: 2 ** 53 },
        }),
      ).rejects.toThrow(MinorUnitsError);
      await expect(
        listTransactions(tx, personas.owner.spaceId, {
          filters: { amountMinMinor: -(2 ** 53) },
        }),
      ).rejects.toThrow(MinorUnitsError);
      await expect(
        listTransactions(tx, personas.owner.spaceId, {
          filters: { dateFrom: "2026-02-29" },
        }),
      ).rejects.toThrow(TransactionsQueryError);
      await expect(
        listTransactions(tx, personas.owner.spaceId, {
          filters: { dateFrom: "2026-01-20", dateTo: "2026-01-10" },
        }),
      ).rejects.toThrow(/dateFrom must not be after dateTo/);
      await expect(
        listTransactions(tx, personas.owner.spaceId, {
          filters: { amountMinMinor: -1000, amountMaxMinor: -5000 },
        }),
      ).rejects.toThrow(/amountMinMinor must not exceed amountMaxMinor/);
    });
  });

  test("[control:B09-S1-FILTER-VALUES] a filter with several values keeps a row that matches any of them, and refuses an empty list and an unknown word", async () => {
    await helper.withRolledBackRole({ role: "sumdoor_service" }, async (tx) => {
      const { spaceId } = personas.owner;
      const gbp = await seedWalletAndAccount(tx, spaceId, "Values GBP", "GBP");
      const eur = await seedWalletAndAccount(tx, spaceId, "Values EUR", "EUR");
      const accountId = [gbp.accountId, eur.accountId];
      const [first, second, third] = [
        crypto.randomUUID(),
        crypto.randomUUID(),
        crypto.randomUUID(),
      ];
      const row = { spaceId, amountMinor: -100 };
      await tx.insert(transactions).values([
        {
          ...row,
          id: first,
          accountId: gbp.accountId,
          currency: "GBP",
          bookedDate: "2024-01-03",
          status: "pending",
          flowType: "refund",
        },
        {
          ...row,
          id: second,
          accountId: eur.accountId,
          currency: "EUR",
          bookedDate: "2024-01-02",
          status: "posted",
          flowType: "income",
        },
        {
          ...row,
          id: third,
          accountId: eur.accountId,
          currency: "EUR",
          bookedDate: "2024-01-01",
          status: "excluded",
          kind: "adjustment",
        },
      ]);
      const [tag, unused] = await tx
        .insert(tags)
        .values([
          { spaceId, name: `Values ${first}` },
          { spaceId, name: `Values ${second}` },
        ])
        .returning({ id: tags.id });
      if (tag === undefined || unused === undefined) throw new Error("expected two tags");
      await tx.insert(transactionTags).values({ spaceId, transactionId: third, tagId: tag.id });

      const listed = async (filters: TransactionFilters) =>
        (await listTransactions(tx, spaceId, { filters: { accountId, ...filters } })).items.map(
          ({ id }) => id,
        );
      expect(await listed({})).toEqual([first, second, third]);
      expect(await listed({ accountId: [eur.accountId] })).toEqual([second, third]);
      expect(await listed({ status: ["pending", "excluded"] })).toEqual([first, third]);
      expect(await listed({ currency: ["gbp", "EUR"] })).toEqual([first, second, third]);
      expect(await listed({ flowType: ["income", "refund"] })).toEqual([first, second]);
      expect(await listed({ kind: ["adjustment", "refund"] })).toEqual([third]);
      expect(await listed({ tagId: [tag.id, unused.id] })).toEqual([third]);
      for (const filters of [
        { status: [] },
        JSON.parse('{"status":["posted","cleared"]}'),
        { accountId: ["not-an-id"] },
      ]) {
        await expect(listTransactions(tx, spaceId, { filters })).rejects.toMatchObject({
          code: "invalid_filter",
        });
      }
    });
  });

  test("[control:B09-S2-SYNTHETIC-FILTER] filters by synthetic boolean with cross-Space isolation under BYPASSRLS beside a positive control", async () => {
    await helper.withRolledBackRole({ role: "sumdoor_service" }, async (tx) => {
      const ownerAcc = await seedWalletAndAccount(tx, personas.owner.spaceId, "Synth Owner", "GBP");
      const otherAcc = await seedWalletAndAccount(tx, personas.other.spaceId, "Synth Other", "GBP");
      const token = `SYNTHTOKEN${crypto.randomUUID().replaceAll("-", "").slice(0, 8).toUpperCase()}`;
      const [ownerSynthId, ownerRealId, otherSynthId, otherRealId] = [
        crypto.randomUUID(),
        crypto.randomUUID(),
        crypto.randomUUID(),
        crypto.randomUUID(),
      ];

      await tx.insert(transactions).values([
        {
          id: ownerSynthId,
          spaceId: personas.owner.spaceId,
          accountId: ownerAcc.accountId,
          bookedDate: "2024-02-10",
          amountMinor: -400,
          currency: "GBP",
          status: "posted",
          kind: "adjustment",
          flowType: "uncategorised",
          rawDescription: `OWNER SYNTHETIC ${token}`,
          synthetic: true,
          manual: true,
        },
        {
          id: ownerRealId,
          spaceId: personas.owner.spaceId,
          accountId: ownerAcc.accountId,
          bookedDate: "2024-02-09",
          amountMinor: -500,
          currency: "GBP",
          status: "posted",
          kind: "standard",
          flowType: "uncategorised",
          rawDescription: `OWNER REAL ${token}`,
          synthetic: false,
          manual: true,
        },
        {
          id: otherSynthId,
          spaceId: personas.other.spaceId,
          accountId: otherAcc.accountId,
          bookedDate: "2024-02-10",
          amountMinor: -600,
          currency: "GBP",
          status: "posted",
          kind: "adjustment",
          flowType: "uncategorised",
          rawDescription: `OTHER SYNTHETIC ${token}`,
          synthetic: true,
          manual: true,
        },
        {
          id: otherRealId,
          spaceId: personas.other.spaceId,
          accountId: otherAcc.accountId,
          bookedDate: "2024-02-09",
          amountMinor: -700,
          currency: "GBP",
          status: "posted",
          kind: "standard",
          flowType: "uncategorised",
          rawDescription: `OTHER REAL ${token}`,
          synthetic: false,
          manual: true,
        },
      ]);

      const unlinked = await listTransactions(tx, personas.owner.spaceId, {
        filters: { transfer: false, accountId: [ownerAcc.accountId] },
      });
      expect(unlinked.items.map((r) => r.id)).toEqual([ownerSynthId, ownerRealId]);
      expect(
        (
          await searchTransactions(tx, personas.owner.spaceId, {
            query: token,
            filters: { transfer: true },
          })
        ).items,
      ).toEqual([]);
      await expect(
        listTransactions(tx, personas.owner.spaceId, {
          filters: JSON.parse('{"transfer":"false"}'),
        }),
      ).rejects.toThrow("transfer must be a boolean");
      const ownerOnlySynth = await listTransactions(tx, personas.owner.spaceId, {
        filters: { synthetic: true },
        limit: 200,
      });
      expect(ownerOnlySynth.items.some((r) => r.id === ownerSynthId)).toBe(true);
      expect(ownerOnlySynth.items.some((r) => r.id === ownerRealId)).toBe(false);
      expect(ownerOnlySynth.items.some((r) => r.id === otherSynthId)).toBe(false);
      expect(
        ownerOnlySynth.items.every((r) => r.synthetic && r.spaceId === personas.owner.spaceId),
      ).toBe(true);

      const otherOnlySynth = await listTransactions(tx, personas.other.spaceId, {
        filters: { synthetic: true },
        limit: 200,
      });
      expect(otherOnlySynth.items.some((r) => r.id === otherSynthId)).toBe(true);
      expect(otherOnlySynth.items.some((r) => r.id === ownerSynthId)).toBe(false);

      const ownerOnlyReal = await listTransactions(tx, personas.owner.spaceId, {
        filters: { accountId: ownerAcc.accountId, synthetic: false },
      });
      expect(ownerOnlyReal.items.map((r) => r.id)).toEqual([ownerRealId]);

      const ownerUnfiltered = await listTransactions(tx, personas.owner.spaceId, {
        filters: { accountId: ownerAcc.accountId },
      });
      expect(ownerUnfiltered.items.map((r) => r.id)).toEqual([ownerSynthId, ownerRealId]);

      const ownerSearchSynth = await searchTransactions(tx, personas.owner.spaceId, {
        query: token,
        filters: { synthetic: true },
      });
      expect(ownerSearchSynth.items.map((r) => r.id)).toEqual([ownerSynthId]);
      const otherSearchSynth = await searchTransactions(tx, personas.other.spaceId, {
        query: token,
        filters: { synthetic: true },
      });
      expect(otherSearchSynth.items.map((r) => r.id)).toEqual([otherSynthId]);

      await expect(
        listTransactions(tx, personas.owner.spaceId, {
          filters: JSON.parse('{"synthetic":"true"}'),
        }),
      ).rejects.toMatchObject({ code: "invalid_filter" });
    });
  });

  test("[control:B07-S5-TRANSACTIONS-GET] returns Transaction with Splits, Tags, Attachments, and decimal fxRate text", async () => {
    await helper.withRolledBackRole({ role: "sumdoor_service" }, async (tx) => {
      const { accountId } = await seedWalletAndAccount(
        tx,
        personas.owner.spaceId,
        "Detail EUR",
        "EUR",
      );
      const [txn] = await tx
        .insert(transactions)
        .values({
          spaceId: personas.owner.spaceId,
          accountId,
          bookedDate: "2026-04-02",
          amountMinor: -10000,
          currency: "EUR",
          baseAmountMinor: -8550,
          baseCurrency: "GBP",
          fxRate: "0.8550000000",
          fxRateDate: "2026-04-02",
          originalAmountMinor: -10800,
          originalCurrency: "USD",
          status: "posted",
          kind: "standard",
          flowType: "discretionary_irregular",
          rawDescription: "HOTEL PARIS CHECKOUT",
          manual: true,
        })
        .returning({ id: transactions.id });
      if (txn === undefined) throw new Error("expected transaction");

      const [category] = await tx
        .select({ id: categories.id })
        .from(categories)
        .where(eq(categories.slug, "groceries"))
        .limit(1);
      if (!category) throw new Error("Missing Groceries");
      await tx.insert(transactionSplits).values([
        {
          categoryId: category.id,
          spaceId: personas.owner.spaceId,
          transactionId: txn.id,
          amountMinor: -7000,
          currency: "EUR",
          flowType: "discretionary_irregular",
          note: "Room",
        },
        {
          spaceId: personas.owner.spaceId,
          transactionId: txn.id,
          amountMinor: -3000,
          currency: "EUR",
          flowType: "discretionary_irregular",
          note: "Breakfast",
          categoryId: category.id,
        },
      ]);
      const filters = { accountId, categoryId: [category.id] };
      const listed = await listTransactions(tx, personas.owner.spaceId, { filters });
      expect(listed.items.map((row) => row.id)).toEqual([txn.id]);
      const searched = await searchTransactions(tx, personas.owner.spaceId, {
        filters,
        query: "HOTEL",
      });
      expect(searched.items.map((row) => row.id)).toEqual([txn.id]);

      const tagSuffix = crypto.randomUUID().slice(0, 8);
      const workTagName = `Work-${tagSuffix}`;
      const parisTagName = `Paris-${tagSuffix}`;
      const [tagA, tagB] = await tx
        .insert(tags)
        .values([
          { spaceId: personas.owner.spaceId, name: workTagName },
          { spaceId: personas.owner.spaceId, name: parisTagName },
        ])
        .returning({ id: tags.id });
      if (tagA === undefined || tagB === undefined) throw new Error("expected tags");

      await tx.insert(transactionTags).values([
        { spaceId: personas.owner.spaceId, transactionId: txn.id, tagId: tagA.id },
        { spaceId: personas.owner.spaceId, transactionId: txn.id, tagId: tagB.id },
      ]);

      await tx.insert(attachments).values({
        spaceId: personas.owner.spaceId,
        transactionId: txn.id,
        path: `${personas.owner.spaceId}/attachments/hotel-receipt.pdf`,
        kind: "receipt",
        extracted: "1968",
      });

      const detail = await getTransactionById(tx, personas.owner.spaceId, txn.id);
      expect(detail).not.toBeNull();
      if (detail === null) throw new Error("expected detail");

      assertNoBigInt(detail);
      expect(detail.amountMinor).toBe(-10000);
      expect(detail.baseAmountMinor).toBe(-8550);
      expect(detail.originalAmountMinor).toBe(-10800);
      expect(detail.fxRate).toBe("0.8550000000");
      expect(detail.splits).toHaveLength(2);
      expect(detail.splits.map((s) => s.amountMinor).sort((a, b) => a - b)).toEqual([-7000, -3000]);
      expect(detail.tags.map((t) => t.name)).toEqual([parisTagName, workTagName]);
      expect(detail.attachments).toHaveLength(1);
      expect(detail.attachments[0]?.kind).toBe("receipt");
      expect(detail.attachments[0]?.extracted).toBe("1968");

      const [bareTxn] = await tx
        .insert(transactions)
        .values({
          spaceId: personas.owner.spaceId,
          accountId,
          bookedDate: "2026-04-03",
          amountMinor: -500,
          currency: "EUR",
          status: "posted",
          kind: "standard",
          flowType: "uncategorised",
          rawDescription: "BARE ROW",
          manual: true,
        })
        .returning({ id: transactions.id });
      if (bareTxn === undefined) throw new Error("expected bare transaction");

      const bareDetail = await getTransactionById(tx, personas.owner.spaceId, bareTxn.id);
      expect(bareDetail?.fxRate).toBeNull();
      expect(bareDetail?.splits).toEqual([]);
      expect(bareDetail?.tags).toEqual([]);
      expect(bareDetail?.attachments).toEqual([]);

      expect(await getTransactionById(tx, personas.owner.spaceId, crypto.randomUUID())).toBeNull();
      await expect(
        getTransactionById(tx, personas.owner.spaceId, "not-a-uuid"),
      ).rejects.toMatchObject({
        name: "TransactionsQueryError",
        code: "invalid_transaction_id",
      });

      const authDetail = await inRole(
        tx,
        { role: "authenticated", userId: personas.owner.userId },
        (authTx) => getTransactionById(authTx, personas.owner.spaceId, txn.id),
      );
      expect(authDetail?.id).toBe(txn.id);
      expect(authDetail?.splits).toHaveLength(2);
      expect(authDetail?.tags).toHaveLength(2);
      expect(authDetail?.attachments).toHaveLength(1);
    });
  });

  test("[control:B07-S5-TRANSACTIONS-SEARCH] supports FTS, trigram word-similarity fallback, filters, non-mixing cursor continuity, punctuation safety, and authenticated execution", async () => {
    await helper.withRolledBackTransaction(async (tx) => {
      const seeded = await inRole(tx, { role: "sumdoor_service" }, async (svcTx) => {
        const { accountId } = await seedWalletAndAccount(
          svcTx,
          personas.owner.spaceId,
          "Search GBP",
          "GBP",
        );
        const rows = await svcTx
          .insert(transactions)
          .values([
            {
              spaceId: personas.owner.spaceId,
              accountId,
              bookedDate: "2026-05-01",
              amountMinor: -3200,
              currency: "GBP",
              status: "posted",
              kind: "standard",
              flowType: "essential_regular",
              rawDescription: "WAITROSE SUPERMARKET LONDON CENTRAL",
              displayName: "Aldi NiceName",
              counterpartyName: "Ocado Counterparty Ltd",
              manual: true,
            },
            {
              spaceId: personas.owner.spaceId,
              accountId,
              bookedDate: "2026-05-02",
              amountMinor: -1800,
              currency: "GBP",
              status: "posted",
              kind: "standard",
              flowType: "essential_regular",
              rawDescription: "WAITROSE SUPERMARKET BRISTOL NORTH",
              manual: true,
            },
            {
              spaceId: personas.owner.spaceId,
              accountId,
              bookedDate: "2026-05-03",
              amountMinor: -1299,
              currency: "GBP",
              status: "pending",
              kind: "standard",
              flowType: "essential_regular",
              rawDescription: "MONTHLY SUBSCRIPTION PLAN LONDON",
              manual: true,
            },
            {
              spaceId: personas.owner.spaceId,
              accountId,
              bookedDate: "2026-05-04",
              amountMinor: -450,
              currency: "GBP",
              status: "posted",
              kind: "standard",
              flowType: "discretionary_irregular",
              rawDescription: "CAFÉ ROASTERS AT&T: SHOP",
              manual: true,
            },
            {
              spaceId: personas.owner.spaceId,
              accountId,
              bookedDate: "2026-05-05",
              amountMinor: -999,
              currency: "GBP",
              status: "posted",
              kind: "standard",
              flowType: "uncategorised",
              rawDescription: "WAITROSE SUPERMARKET HIDDEN REMOVED",
              removedAt: "2026-05-06T00:00:00Z",
              manual: true,
            },
            {
              spaceId: personas.owner.spaceId,
              accountId,
              bookedDate: "2026-05-06",
              amountMinor: -777,
              currency: "GBP",
              status: "excluded",
              kind: "standard",
              flowType: "uncategorised",
              rawDescription: "WAITROSE SUPERMARKET EXCLUDED VISIBLE",
              manual: true,
            },
          ])
          .returning({ id: transactions.id });
        const canonicalId = rows[0]?.id;
        if (canonicalId === undefined) throw new Error("expected canonical search row");
        const hiddenSearchRows = await svcTx
          .insert(transactions)
          .values([
            {
              spaceId: personas.owner.spaceId,
              accountId,
              bookedDate: "2026-05-07",
              amountMinor: -888,
              currency: "GBP",
              status: "posted",
              kind: "standard",
              flowType: "uncategorised",
              rawDescription: "WAITROSE SUPERMARKET HIDDEN MERGED",
              mergedIntoId: canonicalId,
              manual: true,
            },
            {
              spaceId: personas.owner.spaceId,
              accountId,
              bookedDate: "2026-05-08",
              amountMinor: -889,
              currency: "GBP",
              status: "pending",
              kind: "standard",
              flowType: "uncategorised",
              rawDescription: "WAITROSE SUPERMARKET HIDDEN SUPERSEDED",
              supersededById: canonicalId,
              manual: true,
            },
          ])
          .returning({ id: transactions.id });
        return {
          accountId,
          rows,
          excludedId: rows[5]?.id,
          hiddenIds: [rows[4]?.id, ...hiddenSearchRows.map((r) => r.id)],
        };
      });

      await inRole(tx, { role: "authenticated", userId: personas.owner.userId }, async (authTx) => {
        const ftsAll = await searchTransactions(authTx, personas.owner.spaceId, {
          query: "waitrose",
          filters: { accountId: seeded.accountId },
        });
        expect(ftsAll.matchMode).toBe("fts");
        expect(ftsAll.items).toHaveLength(3);
        expect(ftsAll.items.some((r) => r.id === seeded.excludedId)).toBe(true);
        for (const hiddenId of seeded.hiddenIds) {
          expect(ftsAll.items.some((r) => r.id === hiddenId)).toBe(false);
        }

        const ftsFirst = await searchTransactions(authTx, personas.owner.spaceId, {
          query: "waitrose",
          filters: { accountId: seeded.accountId, status: "posted" },
          limit: 1,
        });
        expect(ftsFirst.matchMode).toBe("fts");
        expect(ftsFirst.items).toHaveLength(1);
        expect(ftsFirst.items[0]?.effectiveDate).toBe("2026-05-02");
        expect(ftsFirst.nextCursor).not.toBeNull();

        const ftsSecond = await searchTransactions(authTx, personas.owner.spaceId, {
          query: "waitrose",
          filters: { accountId: seeded.accountId, status: "posted" },
          limit: 1,
          cursor: ftsFirst.nextCursor ?? undefined,
        });
        expect(ftsSecond.matchMode).toBe("fts");
        expect(ftsSecond.items).toHaveLength(1);
        expect(ftsSecond.items[0]?.effectiveDate).toBe("2026-05-01");
        expect(ftsSecond.nextCursor).toBeNull();

        const trgmPositiveControl = await searchTransactions(authTx, personas.owner.spaceId, {
          query: "supermrket",
          filters: { accountId: seeded.accountId },
        });
        expect(trgmPositiveControl.matchMode).toBe("trgm");
        expect(trgmPositiveControl.items).toHaveLength(3);
        expect(trgmPositiveControl.items.some((r) => r.id === seeded.excludedId)).toBe(true);
        for (const hiddenId of seeded.hiddenIds) {
          expect(trgmPositiveControl.items.some((r) => r.id === hiddenId)).toBe(false);
        }

        const futureFtsCursor = Buffer.from(
          JSON.stringify({ v: 1, d: "2026-06-01", i: crypto.randomUUID(), m: "fts" }),
        ).toString("base64url");
        const ftsNoFallbackMix = await searchTransactions(authTx, personas.owner.spaceId, {
          query: "supermrket",
          filters: { accountId: seeded.accountId },
          cursor: futureFtsCursor,
        });
        expect(ftsNoFallbackMix).toEqual({ items: [], nextCursor: null, matchMode: "fts" });

        const displayNameHit = await searchTransactions(authTx, personas.owner.spaceId, {
          query: "nicename",
          filters: { accountId: seeded.accountId },
        });
        expect(displayNameHit.matchMode).toBe("fts");
        expect(displayNameHit.items).toHaveLength(1);

        const counterpartyHit = await searchTransactions(authTx, personas.owner.spaceId, {
          query: "ocado",
          filters: { accountId: seeded.accountId },
        });
        expect(counterpartyHit.matchMode).toBe("fts");
        expect(counterpartyHit.items).toHaveLength(1);

        const futureTrgmCursor = Buffer.from(
          JSON.stringify({ v: 1, d: "2026-06-01", i: crypto.randomUUID(), m: "trgm" }),
        ).toString("base64url");
        const trgmNoFtsMix = await searchTransactions(authTx, personas.owner.spaceId, {
          query: "ocado",
          filters: { accountId: seeded.accountId },
          cursor: futureTrgmCursor,
        });
        expect(trgmNoFtsMix).toEqual({ items: [], nextCursor: null, matchMode: "trgm" });

        const unaccentHit = await searchTransactions(authTx, personas.owner.spaceId, {
          query: "cafe",
          filters: { accountId: seeded.accountId },
        });
        expect(unaccentHit.matchMode).toBe("fts");
        expect(unaccentHit.items).toHaveLength(1);

        const accentedQueryHit = await searchTransactions(authTx, personas.owner.spaceId, {
          query: "café",
          filters: { accountId: seeded.accountId },
        });
        expect(accentedQueryHit.matchMode).toBe("fts");
        expect(accentedQueryHit.items).toHaveLength(1);
        expect(accentedQueryHit.items[0]?.id).toBe(unaccentHit.items[0]?.id);

        const omittedTenLetter = await searchTransactions(authTx, personas.owner.spaceId, {
          query: "supermrket",
          filters: { accountId: seeded.accountId, status: "posted" },
          limit: 1,
        });
        expect(omittedTenLetter.matchMode).toBe("trgm");
        expect(omittedTenLetter.items).toHaveLength(1);
        expect(omittedTenLetter.items[0]?.effectiveDate).toBe("2026-05-02");
        expect(omittedTenLetter.nextCursor).not.toBeNull();

        const omittedPageTwo = await searchTransactions(authTx, personas.owner.spaceId, {
          query: "supermrket",
          filters: { accountId: seeded.accountId, status: "posted" },
          limit: 1,
          cursor: omittedPageTwoCursor(omittedTenLetter.nextCursor),
        });
        expect(omittedPageTwo.matchMode).toBe("trgm");
        expect(omittedPageTwo.items).toHaveLength(1);
        expect(omittedPageTwo.items[0]?.effectiveDate).toBe("2026-05-01");
        expect(omittedPageTwo.nextCursor).toBeNull();

        const omittedShortLast = await searchTransactions(authTx, personas.owner.spaceId, {
          query: "waitros",
          filters: { accountId: seeded.accountId, status: "posted" },
        });
        expect(omittedShortLast.matchMode).toBe("trgm");
        expect(omittedShortLast.items).toHaveLength(2);

        await authTx.execute(
          sql`select set_config('pg_trgm.word_similarity_threshold', '0.8', true)`,
        );
        const underHighSessionGuc = await searchTransactions(authTx, personas.owner.spaceId, {
          query: "supermrket",
          filters: { accountId: seeded.accountId, status: "posted" },
        });
        expect(underHighSessionGuc.matchMode).toBe("trgm");
        expect(underHighSessionGuc.items).toHaveLength(2);
        const restoredGuc = await authTx.execute(
          sql`select current_setting('pg_trgm.word_similarity_threshold') as threshold`,
        );
        expect(restoredGuc[0]?.threshold).toBe("0.8");
        await authTx.execute(
          sql`select set_config('pg_trgm.word_similarity_threshold', '0.6', true)`,
        );

        const replacedTenLetter = await searchTransactions(authTx, personas.owner.spaceId, {
          query: "supermerket",
          filters: { accountId: seeded.accountId, status: "posted" },
        });
        expect(replacedTenLetter.matchMode).toBe("trgm");
        expect(replacedTenLetter.items).toHaveLength(2);

        const replacedEightLetter = await searchTransactions(authTx, personas.owner.spaceId, {
          query: "waitrase",
          filters: { accountId: seeded.accountId },
        });
        expect(replacedEightLetter.matchMode).toBeNull();
        expect(replacedEightLetter.items).toEqual([]);

        const swappedTenLetter = await searchTransactions(authTx, personas.owner.spaceId, {
          query: "supermakret",
          filters: { accountId: seeded.accountId },
        });
        expect(swappedTenLetter.matchMode).toBeNull();
        expect(swappedTenLetter.items).toEqual([]);

        const swappedTwelveLetter = await searchTransactions(authTx, personas.owner.spaceId, {
          query: "subscritpion",
          filters: { accountId: seeded.accountId },
        });
        expect(swappedTwelveLetter.matchMode).toBeNull();
        expect(swappedTwelveLetter.items).toEqual([]);

        const prefixFourLetters = await searchTransactions(authTx, personas.owner.spaceId, {
          query: "wait",
          filters: { accountId: seeded.accountId, status: "posted" },
        });
        expect(prefixFourLetters.matchMode).toBe("trgm");
        expect(prefixFourLetters.items).toHaveLength(2);

        const unrelated = await searchTransactions(authTx, personas.owner.spaceId, {
          query: "plumber",
          filters: { accountId: seeded.accountId },
        });
        expect(unrelated.matchMode).toBeNull();
        expect(unrelated.items).toEqual([]);

        const filteredSearch = await searchTransactions(authTx, personas.owner.spaceId, {
          query: "london",
          filters: { accountId: seeded.accountId, status: "pending" },
        });
        expect(filteredSearch.matchMode).toBe("fts");
        expect(filteredSearch.items).toHaveLength(1);
        expect(filteredSearch.items[0]?.rawDescription).toBe("MONTHLY SUBSCRIPTION PLAN LONDON");

        const punctOnly = await searchTransactions(authTx, personas.owner.spaceId, {
          query: "!!! & : | '\" \\ \0",
          filters: { accountId: seeded.accountId },
        });
        expect(punctOnly).toEqual({ items: [], nextCursor: null, matchMode: null });

        const punctWithCursor = await searchTransactions(authTx, personas.owner.spaceId, {
          query: "!!!",
          filters: { accountId: seeded.accountId },
          cursor: ftsFirst.nextCursor ?? undefined,
        });
        expect(punctWithCursor).toEqual({ items: [], nextCursor: null, matchMode: "fts" });

        const trailingNul = await searchTransactions(authTx, personas.owner.spaceId, {
          query: "waitrose\0",
          filters: { accountId: seeded.accountId, status: "posted" },
        });
        expect(trailingNul.matchMode).toBe("fts");
        expect(trailingNul.items).toHaveLength(2);

        const interiorNul = await searchTransactions(authTx, personas.owner.spaceId, {
          query: "wait\0rose",
          filters: { accountId: seeded.accountId, status: "posted" },
        });
        expect(interiorNul.items).toEqual([]);

        const punctWithWords = await searchTransactions(authTx, personas.owner.spaceId, {
          query: "AT&T: shop!",
          filters: { accountId: seeded.accountId },
        });
        expect(punctWithWords.matchMode).toBe("fts");
        expect(punctWithWords.items).toHaveLength(1);

        const listCursor = Buffer.from(
          JSON.stringify({ v: 1, d: "2026-05-02", i: crypto.randomUUID() }),
        ).toString("base64url");
        await expect(
          searchTransactions(authTx, personas.owner.spaceId, {
            query: "waitrose",
            cursor: listCursor,
          }),
        ).rejects.toMatchObject({ name: "TransactionsQueryError", code: "invalid_cursor" });
        await expect(
          searchTransactions(authTx, personas.owner.spaceId, {
            query: "waitrose",
            limit: 201,
          }),
        ).rejects.toMatchObject({ name: "TransactionsQueryError", code: "invalid_limit" });
        await expect(
          searchTransactions(authTx, "not-a-uuid", {
            query: "waitrose",
          }),
        ).rejects.toMatchObject({ name: "TransactionsQueryError", code: "invalid_space_id" });
      });
    });
  });

  test("[control:B07-S5-SPACE-ISOLATION] enforces Space isolation across list, get, and search when RLS is bypassed (sumdoor_service)", async () => {
    await helper.withRolledBackRole({ role: "sumdoor_service" }, async (tx) => {
      const ownerAcc = await seedWalletAndAccount(tx, personas.owner.spaceId, "Owner Iso", "GBP");
      const otherAcc = await seedWalletAndAccount(tx, personas.other.spaceId, "Other Iso", "GBP");
      const token = `ISOTOKEN${crypto.randomUUID().replaceAll("-", "").slice(0, 8).toUpperCase()}`;

      const [ownerTxn] = await tx
        .insert(transactions)
        .values({
          spaceId: personas.owner.spaceId,
          accountId: ownerAcc.accountId,
          bookedDate: "2026-06-01",
          amountMinor: -2100,
          currency: "GBP",
          status: "posted",
          kind: "standard",
          flowType: "uncategorised",
          rawDescription: `OWNER ONLY ${token}`,
          manual: true,
        })
        .returning({ id: transactions.id });
      if (ownerTxn === undefined) throw new Error("expected owner txn");

      await tx.insert(transactions).values({
        spaceId: personas.other.spaceId,
        accountId: otherAcc.accountId,
        bookedDate: "2026-06-01",
        amountMinor: -3300,
        currency: "GBP",
        status: "posted",
        kind: "standard",
        flowType: "uncategorised",
        rawDescription: "OTHER SPACE ROW",
        manual: true,
      });

      const ownerList = await listTransactions(tx, personas.owner.spaceId, {
        filters: { accountId: ownerAcc.accountId },
      });
      expect(ownerList.items.map((r) => r.id)).toEqual([ownerTxn.id]);
      const crossList = await listTransactions(tx, personas.other.spaceId, {
        filters: { accountId: ownerAcc.accountId },
      });
      expect(crossList.items).toEqual([]);
      const otherUnfiltered = await listTransactions(tx, personas.other.spaceId, { limit: 200 });
      expect(otherUnfiltered.items.some((r) => r.rawDescription === "OTHER SPACE ROW")).toBe(true);
      expect(otherUnfiltered.items.some((r) => r.id === ownerTxn.id)).toBe(false);

      const ownerGet = await getTransactionById(tx, personas.owner.spaceId, ownerTxn.id);
      expect(ownerGet?.id).toBe(ownerTxn.id);
      const crossGet = await getTransactionById(tx, personas.other.spaceId, ownerTxn.id);
      expect(crossGet).toBeNull();

      const ownerSearch = await searchTransactions(tx, personas.owner.spaceId, { query: token });
      expect(ownerSearch.items.map((r) => r.id)).toEqual([ownerTxn.id]);
      const crossSearch = await searchTransactions(tx, personas.other.spaceId, { query: token });
      expect(crossSearch.items).toEqual([]);

      const misspelt = `${token.slice(0, 11)}${token.slice(12)}`;
      const ownerFuzzy = await searchTransactions(tx, personas.owner.spaceId, { query: misspelt });
      expect(ownerFuzzy.matchMode).toBe("trgm");
      expect(ownerFuzzy.items.map((r) => r.id)).toEqual([ownerTxn.id]);
      const crossFuzzy = await searchTransactions(tx, personas.other.spaceId, { query: misspelt });
      expect(crossFuzzy).toEqual({ items: [], nextCursor: null, matchMode: null });
    });
  });

  test("[control:B07-S5-SEARCH-ISOLATION] gives a User no search row, mode or cursor of another User's Space, beside each User's own hit", async () => {
    await helper.withRolledBackTransaction(async (tx) => {
      const seedDescribed = async (
        serviceTx: Db,
        spaceId: string,
        name: string,
      ): Promise<string[]> => {
        const { accountId } = await seedWalletAndAccount(serviceTx, spaceId, name, "GBP");
        const rows = await serviceTx
          .insert(transactions)
          .values(
            ["2026-06-01", "2026-06-02"].map((bookedDate) => ({
              spaceId,
              accountId,
              bookedDate,
              amountMinor: -2100,
              currency: "GBP",
              status: "posted" as const,
              kind: "standard" as const,
              flowType: "uncategorised" as const,
              rawDescription: "QUILLFEATHER SUPERMARKET",
              manual: true,
            })),
          )
          .returning({ id: transactions.id });
        return rows.map((row) => row.id).reverse();
      };
      const seeded = await inRole(tx, { role: "sumdoor_service" }, async (serviceTx) => ({
        owner: await seedDescribed(serviceTx, personas.owner.spaceId, "Owner Search"),
        other: await seedDescribed(serviceTx, personas.other.spaceId, "Other Search"),
      }));

      for (const [reader, target] of [
        ["owner", "other"],
        ["other", "owner"],
      ] as const) {
        await inRole(
          tx,
          { role: "authenticated", userId: personas[reader].userId },
          async (authTx) => {
            for (const [query, matchMode] of [
              ["quillfeather", "fts"],
              ["quillfether", "trgm"],
            ] as const) {
              const own = await searchTransactions(authTx, personas[reader].spaceId, {
                query,
                limit: 1,
              });
              expect(own.matchMode).toBe(matchMode);
              expect(own.items.map((row) => row.id)).toEqual(seeded[reader].slice(0, 1));
              const cursor = own.nextCursor ?? undefined;
              expect(cursor).toBeDefined();

              const foreign = await searchTransactions(authTx, personas[target].spaceId, { query });
              expect(foreign).toEqual({ items: [], nextCursor: null, matchMode: null });
              const foreignPage = await searchTransactions(authTx, personas[target].spaceId, {
                query,
                cursor,
              });
              expect(foreignPage).toEqual({ items: [], nextCursor: null, matchMode });
              const unknown = await searchTransactions(authTx, crypto.randomUUID(), { query });
              expect(unknown).toEqual(foreign);
            }
          },
        );
      }
    });
  });

  test("resolves @sumdoor/db/queries/transactions from apps/api, exports no query or test helper from root @sumdoor/db, reads no env/client, and uses no relations() or relational with:", () => {
    const resolved = Bun.resolveSync("@sumdoor/db/queries/transactions", API_SRC_DIR);
    expect(resolved).toBe(TRANSACTIONS_QUERY_FILE);

    expect("transactions" in dbRoot).toBe(true);
    expect("listTransactions" in dbRoot).toBe(false);
    expect("buildListTransactionsQuery" in dbRoot).toBe(false);
    expect("getTransactionById" in dbRoot).toBe(false);
    expect("searchTransactions" in dbRoot).toBe(false);
    expect("visibleTransactionsWhere" in dbRoot).toBe(false);
    expect("openOwnerTestDb" in dbRoot).toBe(false);
    expect("deriveOwnerDatabaseUrl" in dbRoot).toBe(false);

    const source = readFileSync(TRANSACTIONS_QUERY_FILE, "utf8");
    expect(source).not.toMatch(/\brelations\s*\(/);
    expect(source).not.toMatch(/\bdb\.query\./);
    expect(source).not.toContain("../client");
    expect(source).not.toContain("process.env");
    expect(source).not.toContain("Bun.env");
    expect("updateTransactions" in dbRoot).toBe(false);
    expect("LOCKABLE_TRANSACTION_COLUMNS" in dbRoot).toBe(false);
  });
});

describe("I5_locked_fields_survive", () => {
  test("[control:B07-S6-LOCKED-FIELDS-I5] honours locked_fields and atomic FX snapshot locks for non-user updates, writes locked columns for user updates, enforces fingerprint coupling, and isolates Spaces under BYPASSRLS", async () => {
    await helper.withRolledBackRole({ role: "sumdoor_service" }, async (tx) => {
      const { accountId: ownerAccId } = await seedWalletAndAccount(
        tx,
        personas.owner.spaceId,
        "I5 Owner Acc",
        "EUR",
      );
      const { accountId: otherAccId } = await seedWalletAndAccount(
        tx,
        personas.other.spaceId,
        "I5 Other Acc",
        "EUR",
      );

      const { catInitial, catNew } = await inRole(
        tx,
        { role: "authenticated", userId: personas.owner.userId },
        async (ownerTx) => {
          const [initialCat] = await ownerTx
            .insert(categories)
            .values({
              spaceId: personas.owner.spaceId,
              slug: "i5-initial-cat",
              name: "Initial Cat",
              flowTypeDefault: "essential_regular",
            })
            .returning({ id: categories.id });
          const [nextCat] = await ownerTx
            .insert(categories)
            .values({
              spaceId: personas.owner.spaceId,
              slug: "i5-new-cat",
              name: "New Cat",
              flowTypeDefault: "discretionary_irregular",
            })
            .returning({ id: categories.id });
          if (!initialCat || !nextCat) {
            throw new Error("expected seeded owner categories");
          }
          return { catInitial: initialCat, catNew: nextCat };
        },
      );
      const otherSpaceCat = await inRole(
        tx,
        { role: "authenticated", userId: personas.other.userId },
        async (otherTx) => {
          const [cat] = await otherTx
            .insert(categories)
            .values({
              spaceId: personas.other.spaceId,
              slug: "i5-other-space-cat",
              name: "Other Space Cat",
              flowTypeDefault: "discretionary_irregular",
            })
            .returning({ id: categories.id });
          if (!cat) {
            throw new Error("expected seeded other category");
          }
          return cat;
        },
      );

      const oldFingerprint = "1".repeat(64);
      const newFingerprint = "2".repeat(64);

      const inserted = await tx
        .insert(transactions)
        .values([
          {
            spaceId: personas.owner.spaceId,
            accountId: ownerAccId,
            bookedDate: "2026-04-01",
            amountMinor: -2_500,
            currency: "EUR",
            baseAmountMinor: -2_100,
            baseCurrency: "GBP",
            fxRate: "0.8400000000",
            fxRateDate: "2026-04-01",
            status: "posted",
            flowType: "essential_regular",
            categoryId: catInitial.id,
            rawDescription: "ORIGINAL LOCKED DESC",
            fingerprint: oldFingerprint,
            notes: "initial note",
            lockedFields: ["category_id", "flow_type", "base_amount_minor", "raw_description"],
          },
          {
            spaceId: personas.owner.spaceId,
            accountId: ownerAccId,
            bookedDate: "2026-04-02",
            amountMinor: -3_000,
            currency: "EUR",
            baseAmountMinor: -2_520,
            baseCurrency: "GBP",
            fxRate: "0.8400000000",
            fxRateDate: "2026-04-02",
            status: "posted",
            flowType: "uncategorised",
            categoryId: catInitial.id,
            rawDescription: "ORIGINAL UNLOCKED DESC",
            fingerprint: oldFingerprint,
            notes: "unlocked note",
            lockedFields: [],
          },
          {
            spaceId: personas.owner.spaceId,
            accountId: ownerAccId,
            bookedDate: "2026-04-03",
            amountMinor: -900,
            currency: "EUR",
            status: "posted",
            rawDescription: "REMOVED ROW",
            removedAt: "2026-04-04T00:00:00Z",
          },
          {
            spaceId: personas.other.spaceId,
            accountId: otherAccId,
            bookedDate: "2026-04-01",
            amountMinor: -1_000,
            currency: "EUR",
            status: "posted",
            rawDescription: "OTHER SPACE ROW",
            notes: "other space original",
          },
        ])
        .returning({ id: transactions.id });

      const lockedRowId = inserted[0]?.id;
      const unlockedRowId = inserted[1]?.id;
      const hiddenRowId = inserted[2]?.id;
      const otherRowId = inserted[3]?.id;
      if (!lockedRowId || !unlockedRowId || !hiddenRowId || !otherRowId) {
        throw new Error("expected 4 seeded transactions");
      }

      const sysResult = await updateTransactions(tx, personas.owner.spaceId, {
        ids: [lockedRowId, unlockedRowId],
        actor: "system",
        patch: {
          categoryId: catNew.id,
          flowType: "discretionary_irregular",
          notes: "system note",
        },
      });
      expect(sysResult.ok).toBe(true);
      expect(sysResult.missingIds).toEqual([]);
      expect(sysResult.items.length).toBe(2);
      assertNoBigInt(sysResult);

      const sysLocked = sysResult.items[0];
      const sysUnlocked = sysResult.items[1];
      expect(sysLocked?.skippedLockedFields).toEqual(["flow_type", "category_id"]);
      expect(sysLocked?.updatedFields).toEqual(["notes"]);
      expect(sysLocked?.transaction.categoryId).toBe(catInitial.id);
      expect(sysLocked?.transaction.flowType).toBe("essential_regular");
      expect(sysLocked?.transaction.notes).toBe("system note");

      expect(sysUnlocked?.skippedLockedFields).toEqual([]);
      expect(sysUnlocked?.updatedFields).toEqual(["flow_type", "category_id", "notes"]);
      expect(sysUnlocked?.transaction.categoryId).toBe(catNew.id);
      expect(sysUnlocked?.transaction.flowType).toBe("discretionary_irregular");
      expect(sysUnlocked?.transaction.notes).toBe("system note");

      const beforeAllLockedMsgs = await inRole(
        tx,
        { role: "authenticated", userId: personas.owner.userId },
        (authTx) =>
          authTx.execute(
            sql`select count(*)::int as cnt from realtime.messages where topic = ${`space:${personas.owner.spaceId}`} and payload ->> 'table' = 'transactions' and payload ->> 'operation' = 'UPDATE' and payload -> 'record' ->> 'id' = ${lockedRowId}`,
          ),
      );
      const allLockedNoop = await updateTransactions(tx, personas.owner.spaceId, {
        ids: [lockedRowId],
        actor: "system",
        patch: { categoryId: catNew.id, flowType: "discretionary_irregular" },
      });
      const afterAllLockedMsgs = await inRole(
        tx,
        { role: "authenticated", userId: personas.owner.userId },
        (authTx) =>
          authTx.execute(
            sql`select count(*)::int as cnt from realtime.messages where topic = ${`space:${personas.owner.spaceId}`} and payload ->> 'table' = 'transactions' and payload ->> 'operation' = 'UPDATE' and payload -> 'record' ->> 'id' = ${lockedRowId}`,
          ),
      );
      expect(allLockedNoop.ok).toBe(true);
      expect(allLockedNoop.items[0]?.updatedFields).toEqual([]);
      expect(allLockedNoop.items[0]?.skippedLockedFields).toEqual(["flow_type", "category_id"]);
      expect(allLockedNoop.events).toEqual([]);
      expect(allLockedNoop.items[0]?.transaction.categoryId).toBe(catInitial.id);
      expect(allLockedNoop.items[0]?.transaction.flowType).toBe("essential_regular");
      expect(
        Number(afterAllLockedMsgs[0]?.cnt ?? 0) - Number(beforeAllLockedMsgs[0]?.cnt ?? 0),
      ).toBe(0);

      const mixedAllLocked = await updateTransactions(tx, personas.owner.spaceId, {
        ids: [lockedRowId, unlockedRowId],
        actor: "system",
        patch: { categoryId: catInitial.id, flowType: "essential_regular" },
      });
      expect(mixedAllLocked.ok).toBe(true);
      expect(mixedAllLocked.items).toHaveLength(2);
      expect(mixedAllLocked.items[0]?.updatedFields).toEqual([]);
      expect(mixedAllLocked.items[0]?.skippedLockedFields).toEqual(["flow_type", "category_id"]);
      expect(mixedAllLocked.items[1]?.updatedFields).toEqual(["flow_type", "category_id"]);
      expect(mixedAllLocked.events).toHaveLength(1);
      expect(mixedAllLocked.events[0]?.keyParts).toEqual([unlockedRowId]);
      await updateTransactions(tx, personas.owner.spaceId, {
        ids: [unlockedRowId],
        actor: "system",
        patch: { categoryId: catNew.id, flowType: "discretionary_irregular" },
      });

      const fxResult = await updateTransactions(tx, personas.owner.spaceId, {
        ids: [lockedRowId, unlockedRowId],
        actor: "system",
        patch: {
          baseAmountMinor: -2_750,
          baseCurrency: "USD",
          fxRate: "0.9166666667",
          fxRateDate: "2026-04-10",
          notes: "fx unlocked note",
        },
      });
      expect(fxResult.ok).toBe(true);
      expect(fxResult.items[0]?.updatedFields).toEqual(["notes"]);
      expect(fxResult.items[0]?.skippedLockedFields).toEqual([
        "base_amount_minor",
        "base_currency",
        "fx_rate",
        "fx_rate_date",
      ]);
      expect(fxResult.items[0]?.transaction.baseAmountMinor).toBe(-2_100);
      expect(fxResult.items[0]?.transaction.baseCurrency).toBe("GBP");
      expect(fxResult.items[0]?.transaction.fxRate).toBe("0.8400000000");
      expect(fxResult.items[0]?.transaction.fxRateDate).toBe("2026-04-01");
      expect(fxResult.items[0]?.transaction.notes).toBe("fx unlocked note");

      expect(fxResult.items[1]?.updatedFields).toEqual([
        "base_amount_minor",
        "base_currency",
        "fx_rate",
        "fx_rate_date",
        "notes",
      ]);
      expect(fxResult.items[1]?.skippedLockedFields).toEqual([]);
      expect(fxResult.items[1]?.transaction.baseAmountMinor).toBe(-2_750);
      expect(fxResult.items[1]?.transaction.baseCurrency).toBe("USD");
      expect(fxResult.items[1]?.transaction.fxRate).toBe("0.9166666667");
      expect(fxResult.items[1]?.transaction.fxRateDate).toBe("2026-04-10");
      expect(fxResult.items[1]?.transaction.notes).toBe("fx unlocked note");

      const [fxRateLockedRow] = await tx
        .insert(transactions)
        .values({
          spaceId: personas.owner.spaceId,
          accountId: ownerAccId,
          bookedDate: "2026-04-02",
          amountMinor: -1_500,
          currency: "EUR",
          baseAmountMinor: -1_260,
          baseCurrency: "GBP",
          fxRate: "0.8400000000",
          fxRateDate: "2026-04-02",
          status: "posted",
          lockedFields: ["fx_rate"],
        })
        .returning({ id: transactions.id });
      if (fxRateLockedRow === undefined) {
        throw new Error("expected fx_rate-locked transaction");
      }
      const fxRateLockedAttempt = await updateTransactions(tx, personas.owner.spaceId, {
        ids: [fxRateLockedRow.id],
        actor: "system",
        patch: {
          baseAmountMinor: -1_400,
          baseCurrency: "USD",
          fxRate: "0.9333333333",
          fxRateDate: "2026-04-11",
        },
      });
      expect(fxRateLockedAttempt.ok).toBe(true);
      expect(fxRateLockedAttempt.items[0]?.updatedFields).toEqual([]);
      expect(fxRateLockedAttempt.events).toEqual([]);
      expect(fxRateLockedAttempt.items[0]?.skippedLockedFields).toEqual([
        "base_amount_minor",
        "base_currency",
        "fx_rate",
        "fx_rate_date",
      ]);
      expect(fxRateLockedAttempt.items[0]?.transaction.baseAmountMinor).toBe(-1_260);
      expect(fxRateLockedAttempt.items[0]?.transaction.baseCurrency).toBe("GBP");
      expect(fxRateLockedAttempt.items[0]?.transaction.fxRate).toBe("0.8400000000");
      expect(fxRateLockedAttempt.items[0]?.transaction.fxRateDate).toBe("2026-04-02");

      for (const fxCol of ["base_currency", "fx_rate", "fx_rate_date"] as const) {
        expect(
          planTransactionUpdateColumns(
            [fxCol],
            ["base_amount_minor", "base_currency", "fx_rate", "fx_rate_date"],
            "system",
          ),
        ).toEqual({
          columnsToWrite: [],
          skippedLockedFields: ["base_amount_minor", "base_currency", "fx_rate", "fx_rate_date"],
          addedLockedFields: [],
          nextLockedFields: [fxCol],
        });
      }

      const userResult = await updateTransactions(tx, personas.owner.spaceId, {
        ids: [lockedRowId],
        actor: "user",
        patch: {
          categoryId: catNew.id,
          flowType: "discretionary_irregular",
          baseAmountMinor: -2_200,
          baseCurrency: "GBP",
          fxRate: "0.8800000000",
          fxRateDate: "2026-04-12",
        },
      });
      expect(userResult.items[0]?.skippedLockedFields).toEqual([]);
      expect(userResult.items[0]?.addedLockedFields).toEqual([
        "base_currency",
        "fx_rate",
        "fx_rate_date",
      ]);
      expect(userResult.items[0]?.transaction.lockedFields).toEqual([
        "category_id",
        "flow_type",
        "base_amount_minor",
        "raw_description",
        "base_currency",
        "fx_rate",
        "fx_rate_date",
      ]);
      for (const lockedName of userResult.items[0]?.addedLockedFields ?? []) {
        expect(LOCKABLE_TRANSACTION_COLUMNS).toContain(lockedName);
      }
      expect(userResult.items[0]?.transaction.categoryId).toBe(catNew.id);
      expect(userResult.items[0]?.transaction.flowType).toBe("discretionary_irregular");
      expect(userResult.items[0]?.transaction.baseAmountMinor).toBe(-2_200);
      expect(userResult.items[0]?.transaction.fxRate).toBe("0.8800000000");

      await expect(
        callUpdateTransactionsRaw(tx, personas.owner.spaceId, {
          ids: [unlockedRowId],
          actor: "user",
          patch: { amountMinor: -3_100 },
        }),
      ).rejects.toMatchObject({ name: "TransactionsQueryError", code: "missing_fingerprint" });
      await expect(
        callUpdateTransactionsRaw(tx, personas.owner.spaceId, {
          ids: [unlockedRowId],
          actor: "user",
          patch: { rawDescription: "MISSING FP DESC" },
        }),
      ).rejects.toMatchObject({ name: "TransactionsQueryError", code: "missing_fingerprint" });
      await expect(
        callUpdateTransactionsRaw(tx, personas.owner.spaceId, null),
      ).rejects.toMatchObject({ name: "TransactionsQueryError", code: "invalid_input" });
      expect(
        (await getTransactionById(tx, personas.owner.spaceId, unlockedRowId))?.amountMinor,
      ).toBe(-3_000);

      const lockedDescAttempt = await updateTransactions(tx, personas.owner.spaceId, {
        ids: [lockedRowId],
        actor: "system",
        patch: { rawDescription: "SHOULD NOT WRITE", notes: "unlocked beside locked desc" },
        fingerprint: newFingerprint,
      });
      expect(lockedDescAttempt.items[0]?.skippedLockedFields).toEqual(["raw_description"]);
      expect(lockedDescAttempt.items[0]?.updatedFields).toEqual(["notes"]);
      expect(lockedDescAttempt.items[0]?.transaction.rawDescription).toBe("ORIGINAL LOCKED DESC");
      expect(lockedDescAttempt.items[0]?.transaction.fingerprint).toBe(oldFingerprint);
      expect(lockedDescAttempt.items[0]?.transaction.notes).toBe("unlocked beside locked desc");
      expect(lockedDescAttempt.events).toEqual([
        {
          event: "transaction.updated",
          keyParts: [lockedRowId],
          payload: {
            transactionId: lockedRowId,
            diff: [{ field: "notes", old: "fx unlocked note", new: "unlocked beside locked desc" }],
            lockedFields: [
              "category_id",
              "flow_type",
              "base_amount_minor",
              "raw_description",
              "base_currency",
              "fx_rate",
              "fx_rate_date",
            ],
          },
          undo: {
            op: "transaction.revert",
            transactionId: lockedRowId,
            columns: {
              before: { notes: "fx unlocked note" },
              after: { notes: "unlocked beside locked desc" },
            },
          },
        },
      ]);

      await expect(
        updateTransactions(tx, personas.owner.spaceId, {
          ids: [lockedRowId],
          actor: "system",
          patch: { amountMinor: -2_900, rawDescription: "PARTIAL LOCK DESC" },
          fingerprint: newFingerprint,
        }),
      ).rejects.toMatchObject({ name: "TransactionsQueryError", code: "invalid_patch" });

      await expect(
        updateTransactions(tx, personas.owner.spaceId, {
          ids: [lockedRowId, unlockedRowId],
          actor: "user",
          patch: { amountMinor: -3_200 },
          fingerprint: newFingerprint,
        }),
      ).rejects.toMatchObject({ name: "TransactionsQueryError", code: "invalid_patch" });

      const amountOnlyFingerprint = "3".repeat(64);
      const amountOnlyUpdated = await updateTransactions(tx, personas.owner.spaceId, {
        ids: [unlockedRowId],
        actor: "user",
        patch: { amountMinor: -3_250 },
        fingerprint: amountOnlyFingerprint,
      });
      expect(amountOnlyUpdated.items[0]?.transaction.amountMinor).toBe(-3_250);
      expect(amountOnlyUpdated.items[0]?.transaction.fingerprint).toBe(amountOnlyFingerprint);
      expect(amountOnlyUpdated.events).toEqual([
        {
          event: "transaction.updated",
          keyParts: [unlockedRowId],
          payload: {
            transactionId: unlockedRowId,
            diff: [
              { field: "amount_minor", old: -3_000, new: -3_250 },
              { field: "fingerprint", old: oldFingerprint, new: amountOnlyFingerprint },
              { field: "locked_fields", old: [], new: ["amount_minor"] },
            ],
            lockedFields: ["amount_minor"],
          },
          undo: {
            op: "transaction.revert",
            transactionId: unlockedRowId,
            columns: {
              before: {
                amount_minor: -3_000,
                fingerprint: oldFingerprint,
                locked_fields: [],
              },
              after: {
                amount_minor: -3_250,
                fingerprint: amountOnlyFingerprint,
                locked_fields: ["amount_minor"],
              },
            },
          },
        },
      ]);

      const beforeMessagesRows = await inRole(
        tx,
        { role: "authenticated", userId: personas.owner.userId },
        (authTx) =>
          authTx.execute(
            sql`select count(*)::int as cnt from realtime.messages where topic = ${`space:${personas.owner.spaceId}`} and payload ->> 'table' = 'transactions' and payload ->> 'operation' = 'UPDATE' and payload -> 'record' ->> 'id' = ${unlockedRowId}`,
          ),
      );
      const fpUpdated = await updateTransactions(tx, personas.owner.spaceId, {
        ids: [unlockedRowId],
        actor: "user",
        patch: { amountMinor: -3_500, rawDescription: "UPDATED DESC" },
        fingerprint: newFingerprint,
      });
      const afterMessagesRows = await inRole(
        tx,
        { role: "authenticated", userId: personas.owner.userId },
        (authTx) =>
          authTx.execute(
            sql`select count(*)::int as cnt from realtime.messages where topic = ${`space:${personas.owner.spaceId}`} and payload ->> 'table' = 'transactions' and payload ->> 'operation' = 'UPDATE' and payload -> 'record' ->> 'id' = ${unlockedRowId}`,
          ),
      );
      expect(fpUpdated.items[0]?.transaction.amountMinor).toBe(-3_500);
      expect(fpUpdated.items[0]?.transaction.rawDescription).toBe("UPDATED DESC");
      expect(fpUpdated.items[0]?.transaction.fingerprint).toBe(newFingerprint);
      expect(fpUpdated.events).toEqual([
        {
          event: "transaction.updated",
          keyParts: [unlockedRowId],
          payload: {
            transactionId: unlockedRowId,
            diff: [
              { field: "amount_minor", old: -3_250, new: -3_500 },
              { field: "raw_description", old: "ORIGINAL UNLOCKED DESC", new: "UPDATED DESC" },
              { field: "fingerprint", old: amountOnlyFingerprint, new: newFingerprint },
              {
                field: "locked_fields",
                old: ["amount_minor"],
                new: ["amount_minor", "raw_description"],
              },
            ],
            lockedFields: ["amount_minor", "raw_description"],
          },
          undo: {
            op: "transaction.revert",
            transactionId: unlockedRowId,
            columns: {
              before: {
                amount_minor: -3_250,
                raw_description: "ORIGINAL UNLOCKED DESC",
                fingerprint: amountOnlyFingerprint,
                locked_fields: ["amount_minor"],
              },
              after: {
                amount_minor: -3_500,
                raw_description: "UPDATED DESC",
                fingerprint: newFingerprint,
                locked_fields: ["amount_minor", "raw_description"],
              },
            },
          },
        },
      ]);
      expect(Number(afterMessagesRows[0]?.cnt ?? 0) - Number(beforeMessagesRows[0]?.cnt ?? 0)).toBe(
        1,
      );

      await expect(
        updateTransactions(tx, personas.owner.spaceId, {
          ids: [unlockedRowId],
          actor: "user",
          patch: { amountMinor: -3_550 },
          fingerprint: null,
        }),
      ).rejects.toMatchObject({ name: "TransactionsQueryError", code: "invalid_patch" });

      await expect(
        updateTransactions(tx, personas.owner.spaceId, {
          ids: [unlockedRowId],
          actor: "user",
          patch: { rawDescription: "   \t\n" },
          fingerprint: newFingerprint,
        }),
      ).rejects.toMatchObject({ name: "TransactionsQueryError", code: "invalid_patch" });

      const blankDescNullFp = await updateTransactions(tx, personas.owner.spaceId, {
        ids: [unlockedRowId],
        actor: "user",
        patch: { rawDescription: "   \t\n" },
        fingerprint: null,
      });
      expect(blankDescNullFp.items[0]?.transaction.rawDescription).toBe("   \t\n");
      expect(blankDescNullFp.items[0]?.transaction.fingerprint).toBeNull();
      expect(blankDescNullFp.items[0]?.addedLockedFields).toEqual([]);
      expect(blankDescNullFp.items[0]?.transaction.lockedFields).toEqual([
        "amount_minor",
        "raw_description",
      ]);
      expect(blankDescNullFp.events).toEqual([
        {
          event: "transaction.updated",
          keyParts: [unlockedRowId],
          payload: {
            transactionId: unlockedRowId,
            diff: [
              { field: "raw_description", old: "UPDATED DESC", new: "   \t\n" },
              { field: "fingerprint", old: newFingerprint, new: null },
            ],
            lockedFields: ["amount_minor", "raw_description"],
          },
          undo: {
            op: "transaction.revert",
            transactionId: unlockedRowId,
            columns: {
              before: { raw_description: "UPDATED DESC", fingerprint: newFingerprint },
              after: { raw_description: "   \t\n", fingerprint: null },
            },
          },
        },
      ]);

      const nullFpUpdated = await updateTransactions(tx, personas.owner.spaceId, {
        ids: [unlockedRowId],
        actor: "user",
        patch: { rawDescription: null },
        fingerprint: null,
      });
      expect(nullFpUpdated.items[0]?.transaction.rawDescription).toBeNull();
      expect(nullFpUpdated.items[0]?.transaction.fingerprint).toBeNull();
      expect(nullFpUpdated.events).toEqual([
        {
          event: "transaction.updated",
          keyParts: [unlockedRowId],
          payload: {
            transactionId: unlockedRowId,
            diff: [{ field: "raw_description", old: "   \t\n", new: null }],
            lockedFields: ["amount_minor", "raw_description"],
          },
          undo: {
            op: "transaction.revert",
            transactionId: unlockedRowId,
            columns: {
              before: { raw_description: "   \t\n" },
              after: { raw_description: null },
            },
          },
        },
      ]);

      await expect(
        updateTransactions(tx, personas.owner.spaceId, {
          ids: [unlockedRowId],
          actor: "user",
          patch: { amountMinor: -3_600 },
          fingerprint: newFingerprint,
        }),
      ).rejects.toMatchObject({ name: "TransactionsQueryError", code: "invalid_patch" });

      await expect(
        callUpdateTransactionsRaw(tx, personas.owner.spaceId, {
          ids: [unlockedRowId],
          actor: "user",
          patch: { notes: "no fp allowed" },
          fingerprint: newFingerprint,
        }),
      ).rejects.toMatchObject({ name: "TransactionsQueryError", code: "invalid_patch" });
      await expect(
        callUpdateTransactionsRaw(tx, personas.owner.spaceId, {
          ids: [unlockedRowId],
          actor: "user",
          patch: { baseAmountMinor: -100 },
        }),
      ).rejects.toMatchObject({ name: "TransactionsQueryError", code: "invalid_patch" });
      await expect(
        callUpdateTransactionsRaw(tx, personas.owner.spaceId, {
          ids: [],
          actor: "user",
          patch: { notes: "empty ids" },
        }),
      ).rejects.toMatchObject({ name: "TransactionsQueryError", code: "invalid_ids" });
      await expect(
        callUpdateTransactionsRaw(tx, personas.owner.spaceId, {
          ids: [unlockedRowId],
          actor: "bot",
          patch: { notes: "bad actor" },
        }),
      ).rejects.toMatchObject({ name: "TransactionsQueryError", code: "invalid_actor" });
      await expect(
        callUpdateTransactionsRaw(tx, personas.owner.spaceId, {
          ids: [unlockedRowId],
          actor: "user",
          patch: { currency: "USD" },
        }),
      ).rejects.toMatchObject({ name: "TransactionsQueryError", code: "invalid_patch" });
      await expect(
        callUpdateTransactionsRaw(tx, personas.owner.spaceId, {
          ids: [unlockedRowId],
          actor: "user",
          patch: { lockedFields: [] },
        }),
      ).rejects.toMatchObject({ name: "TransactionsQueryError", code: "invalid_patch" });
      await expect(
        callUpdateTransactionsRaw(tx, personas.owner.spaceId, {
          ids: [unlockedRowId],
          actor: "user",
          patch: {
            baseAmountMinor: null,
            baseCurrency: "GBP",
            fxRate: "0.8400000000",
            fxRateDate: "2026-04-04",
          },
        }),
      ).rejects.toMatchObject({ name: "TransactionsQueryError", code: "invalid_patch" });
      await expect(
        updateTransactions(tx, personas.owner.spaceId, {
          ids: [unlockedRowId],
          actor: "user",
          patch: {
            baseAmountMinor: -100,
            baseCurrency: "XXX",
            fxRate: "0.8400000000",
            fxRateDate: "2026-04-04",
          },
        }),
      ).rejects.toMatchObject({ name: "TransactionsQueryError", code: "invalid_patch" });
      await expect(
        updateTransactions(tx, personas.owner.spaceId, {
          ids: [unlockedRowId],
          actor: "user",
          patch: {
            baseAmountMinor: -100,
            baseCurrency: "GBP",
            fxRate: "0",
            fxRateDate: "2026-04-04",
          },
        }),
      ).rejects.toMatchObject({ name: "TransactionsQueryError", code: "invalid_patch" });

      const clearedFx = await updateTransactions(tx, personas.owner.spaceId, {
        ids: [unlockedRowId],
        actor: "user",
        patch: {
          baseAmountMinor: null,
          baseCurrency: null,
          fxRate: null,
          fxRateDate: null,
        },
      });
      expect(clearedFx.ok).toBe(true);
      expect(clearedFx.items[0]?.transaction.baseAmountMinor).toBeNull();
      expect(clearedFx.items[0]?.transaction.baseCurrency).toBeNull();
      expect(clearedFx.items[0]?.transaction.fxRate).toBeNull();
      expect(clearedFx.items[0]?.transaction.fxRateDate).toBeNull();
      await expect(
        updateTransactions(tx, personas.owner.spaceId, {
          ids: [unlockedRowId],
          actor: "user",
          patch: { categoryId: otherSpaceCat.id },
        }),
      ).rejects.toMatchObject({ name: "TransactionsQueryError", code: "invalid_category_id" });
      await expect(
        updateTransactions(tx, personas.owner.spaceId, {
          ids: [unlockedRowId],
          actor: "user",
          patch: { bookedDate: null },
        }),
      ).rejects.toMatchObject({ name: "TransactionsQueryError", code: "invalid_patch" });

      const allColumnsPatch = {
        bookedDate: "2026-04-05",
        authorizedDate: "2026-04-04",
        amountMinor: -4_200,
        baseAmountMinor: -3_500,
        baseCurrency: "GBP",
        fxRate: "0.8333333333",
        fxRateDate: "2026-04-04",
        status: "excluded" as const,
        kind: "refund" as const,
        flowType: "refund" as const,
        flowTypeOverride: "refund" as const,
        categoryId: catInitial.id,
        rawDescription: "ALL COLUMNS",
        displayName: "Nice Refund",
        counterpartyName: "Shop",
        reconciledAt: "2026-04-06T12:00:00Z",
        removedAt: null,
        splitsStale: true,
        notes: "all fields",
        merchantId: null,
        merchantSource: null,
        merchantConfidence: null,
        countryCode: null,
        countrySource: null,
        countryConfidence: null,
      };
      const allUpdated = await updateTransactions(tx, personas.owner.spaceId, {
        ids: [unlockedRowId],
        actor: "user",
        patch: allColumnsPatch,
        fingerprint: newFingerprint,
      });
      expect(allUpdated.items[0]?.updatedFields).toEqual(
        LOCKABLE_TRANSACTION_COLUMNS.filter(
          (col) =>
            col !== "removed_at" && !col.startsWith("merchant_") && !col.startsWith("country_"),
        ),
      );
      expect(allUpdated.items[0]?.transaction.lockedFields).toEqual(
        expect.arrayContaining([...LOCKABLE_TRANSACTION_COLUMNS]),
      );
      const allTxn = allUpdated.items[0]?.transaction;
      expect(allTxn?.bookedDate).toBe("2026-04-05");
      expect(allTxn?.authorizedDate).toBe("2026-04-04");
      expect(allTxn?.amountMinor).toBe(-4_200);
      expect(allTxn?.baseAmountMinor).toBe(-3_500);
      expect(allTxn?.baseCurrency).toBe("GBP");
      expect(allTxn?.fxRate).toBe("0.8333333333");
      expect(allTxn?.fxRateDate).toBe("2026-04-04");
      expect(allTxn?.status).toBe("excluded");
      expect(allTxn?.kind).toBe("refund");
      expect(allTxn?.flowType).toBe("refund");
      expect(allTxn?.flowTypeOverride).toBe("refund");
      expect(allTxn?.categoryId).toBe(catInitial.id);
      expect(allTxn?.rawDescription).toBe("ALL COLUMNS");
      expect(allTxn?.displayName).toBe("Nice Refund");
      expect(allTxn?.counterpartyName).toBe("Shop");
      expect(allTxn?.removedAt).toBeNull();
      expect(allTxn?.splitsStale).toBe(true);
      expect(allTxn?.notes).toBe("all fields");
      expect(allTxn?.fingerprint).toBe(newFingerprint);
      expect(allUpdated.events).toEqual([
        {
          event: "transaction.updated",
          keyParts: [unlockedRowId],
          payload: {
            transactionId: unlockedRowId,
            diff: [
              { field: "booked_date", old: "2026-04-02", new: "2026-04-05" },
              { field: "authorized_date", old: null, new: "2026-04-04" },
              { field: "amount_minor", old: -3_500, new: -4_200 },
              { field: "base_amount_minor", old: null, new: -3_500 },
              { field: "base_currency", old: null, new: "GBP" },
              { field: "fx_rate", old: null, new: "0.8333333333" },
              { field: "fx_rate_date", old: null, new: "2026-04-04" },
              { field: "status", old: "posted", new: "excluded" },
              { field: "kind", old: "standard", new: "refund" },
              { field: "flow_type", old: "discretionary_irregular", new: "refund" },
              { field: "flow_type_override", old: null, new: "refund" },
              { field: "category_id", old: catNew.id, new: catInitial.id },
              { field: "raw_description", old: null, new: "ALL COLUMNS" },
              { field: "display_name", old: null, new: "Nice Refund" },
              { field: "counterparty_name", old: null, new: "Shop" },
              { field: "reconciled_at", old: null, new: allTxn?.reconciledAt ?? null },
              { field: "splits_stale", old: false, new: true },
              { field: "notes", old: "fx unlocked note", new: "all fields" },
              { field: "fingerprint", old: null, new: newFingerprint },
              {
                field: "locked_fields",
                old: [
                  "amount_minor",
                  "raw_description",
                  "base_amount_minor",
                  "base_currency",
                  "fx_rate",
                  "fx_rate_date",
                ],
                new: allTxn?.lockedFields ?? [],
              },
            ],
            lockedFields: allTxn?.lockedFields ?? [],
          },
          undo: {
            op: "transaction.revert",
            transactionId: unlockedRowId,
            columns: {
              before: {
                booked_date: "2026-04-02",
                authorized_date: null,
                amount_minor: -3_500,
                base_amount_minor: null,
                base_currency: null,
                fx_rate: null,
                fx_rate_date: null,
                status: "posted",
                kind: "standard",
                flow_type: "discretionary_irregular",
                flow_type_override: null,
                category_id: catNew.id,
                raw_description: null,
                display_name: null,
                counterparty_name: null,
                reconciled_at: null,
                splits_stale: false,
                notes: "fx unlocked note",
                fingerprint: null,
                locked_fields: [
                  "amount_minor",
                  "raw_description",
                  "base_amount_minor",
                  "base_currency",
                  "fx_rate",
                  "fx_rate_date",
                ],
              },
              after: {
                booked_date: "2026-04-05",
                authorized_date: "2026-04-04",
                amount_minor: -4_200,
                base_amount_minor: -3_500,
                base_currency: "GBP",
                fx_rate: "0.8333333333",
                fx_rate_date: "2026-04-04",
                status: "excluded",
                kind: "refund",
                flow_type: "refund",
                flow_type_override: "refund",
                category_id: catInitial.id,
                raw_description: "ALL COLUMNS",
                display_name: "Nice Refund",
                counterparty_name: "Shop",
                reconciled_at: allTxn?.reconciledAt ?? null,
                splits_stale: true,
                notes: "all fields",
                fingerprint: newFingerprint,
                locked_fields: allTxn?.lockedFields ?? [],
              },
            },
          },
        },
      ]);

      const readBackReconciledAt = allTxn?.reconciledAt;
      expect(typeof readBackReconciledAt).toBe("string");
      if (typeof readBackReconciledAt !== "string") {
        throw new Error("expected persisted reconciledAt string");
      }
      const tsRoundTrip = await updateTransactions(tx, personas.owner.spaceId, {
        ids: [unlockedRowId],
        actor: "user",
        patch: { reconciledAt: readBackReconciledAt },
      });
      expect(tsRoundTrip.items[0]?.transaction.reconciledAt).toBe(readBackReconciledAt);
      expect(tsRoundTrip.items[0]?.updatedFields).toEqual([]);
      expect(tsRoundTrip.items[0]?.addedLockedFields).toEqual([]);
      expect(tsRoundTrip.events).toEqual([]);

      const tsEquivalentOffset = await updateTransactions(tx, personas.owner.spaceId, {
        ids: [unlockedRowId],
        actor: "user",
        patch: { reconciledAt: "2026-04-06T14:00:00.000000000+02:00" },
      });
      expect(tsEquivalentOffset.items[0]?.updatedFields).toEqual([]);
      expect(tsEquivalentOffset.events).toEqual([]);

      const tsOneMicroDiff = await updateTransactions(tx, personas.owner.spaceId, {
        ids: [unlockedRowId],
        actor: "user",
        patch: { reconciledAt: "2026-04-06T12:00:00.000001Z" },
      });
      expect(tsOneMicroDiff.items[0]?.updatedFields).toEqual(["reconciled_at"]);
      expect(tsOneMicroDiff.events).toHaveLength(1);

      const tsHalfEvenDown = await updateTransactions(tx, personas.owner.spaceId, {
        ids: [unlockedRowId],
        actor: "user",
        patch: { reconciledAt: "2026-04-06T12:00:00.0000005Z" },
      });
      expect(tsHalfEvenDown.items[0]?.updatedFields).toEqual(["reconciled_at"]);
      expect(tsHalfEvenDown.items[0]?.transaction.reconciledAt).toBe(readBackReconciledAt);
      expect(tsHalfEvenDown.events).toHaveLength(1);

      const tsHalfEvenDownNoop = await updateTransactions(tx, personas.owner.spaceId, {
        ids: [unlockedRowId],
        actor: "user",
        patch: { reconciledAt: "2026-04-06T12:00:00.0000005Z" },
      });
      expect(tsHalfEvenDownNoop.items[0]?.updatedFields).toEqual([]);
      expect(tsHalfEvenDownNoop.events).toEqual([]);

      const tsHalfEvenUp = await updateTransactions(tx, personas.owner.spaceId, {
        ids: [unlockedRowId],
        actor: "user",
        patch: { reconciledAt: "2026-04-06T12:00:00.0000015Z" },
      });
      expect(tsHalfEvenUp.items[0]?.updatedFields).toEqual(["reconciled_at"]);
      expect(tsHalfEvenUp.events).toHaveLength(1);
      const tsHalfEvenUpNoop = await updateTransactions(tx, personas.owner.spaceId, {
        ids: [unlockedRowId],
        actor: "user",
        patch: { reconciledAt: "2026-04-06T12:00:00.000002Z" },
      });
      expect(tsHalfEvenUpNoop.items[0]?.updatedFields).toEqual([]);
      expect(tsHalfEvenUpNoop.events).toEqual([]);

      const tsFloatTieDown = await updateTransactions(tx, personas.owner.spaceId, {
        ids: [unlockedRowId],
        actor: "user",
        patch: { reconciledAt: "2026-04-06T12:00:00.0001255Z" },
      });
      expect(tsFloatTieDown.items[0]?.updatedFields).toEqual(["reconciled_at"]);
      expect(tsFloatTieDown.events).toHaveLength(1);
      const tsFloatTieDownNoop = await updateTransactions(tx, personas.owner.spaceId, {
        ids: [unlockedRowId],
        actor: "user",
        patch: { reconciledAt: "2026-04-06T12:00:00.0001255Z" },
      });
      expect(tsFloatTieDownNoop.items[0]?.updatedFields).toEqual([]);
      expect(tsFloatTieDownNoop.events).toEqual([]);

      const tsFloatTieUp = await updateTransactions(tx, personas.owner.spaceId, {
        ids: [unlockedRowId],
        actor: "user",
        patch: { reconciledAt: "2026-04-06T12:00:00.0001265Z" },
      });
      expect(tsFloatTieUp.items[0]?.updatedFields).toEqual(["reconciled_at"]);
      expect(tsFloatTieUp.events).toHaveLength(1);
      const tsFloatTieUpNoop = await updateTransactions(tx, personas.owner.spaceId, {
        ids: [unlockedRowId],
        actor: "user",
        patch: { reconciledAt: "2026-04-06T12:00:00.0001265Z" },
      });
      expect(tsFloatTieUpNoop.items[0]?.updatedFields).toEqual([]);
      expect(tsFloatTieUpNoop.events).toEqual([]);

      const fxRateSetShort = await updateTransactions(tx, personas.owner.spaceId, {
        ids: [unlockedRowId],
        actor: "user",
        patch: {
          baseAmountMinor: -3_500,
          baseCurrency: "GBP",
          fxRate: "0.84",
          fxRateDate: "2026-04-04",
        },
      });
      expect(fxRateSetShort.items[0]?.transaction.fxRate).toBe("0.8400000000");
      expect(fxRateSetShort.items[0]?.updatedFields).toEqual(["fx_rate"]);
      expect(fxRateSetShort.events).toHaveLength(1);

      const fxRatePaddedNoop = await updateTransactions(tx, personas.owner.spaceId, {
        ids: [unlockedRowId],
        actor: "user",
        patch: {
          baseAmountMinor: -3_500,
          baseCurrency: "GBP",
          fxRate: "0.84",
          fxRateDate: "2026-04-04",
        },
      });
      expect(fxRatePaddedNoop.items[0]?.updatedFields).toEqual([]);
      expect(fxRatePaddedNoop.events).toEqual([]);

      await expect(
        updateTransactions(tx, personas.owner.spaceId, {
          ids: [unlockedRowId],
          actor: "user",
          patch: { notes: "bad\uD800surrogate" },
        }),
      ).rejects.toMatchObject({ name: "TransactionsQueryError", code: "invalid_patch" });
      await expect(
        updateTransactions(tx, personas.owner.spaceId, {
          ids: [unlockedRowId],
          actor: "user",
          patch: { displayName: "bad\u0000nul" },
        }),
      ).rejects.toMatchObject({ name: "TransactionsQueryError", code: "invalid_patch" });

      const offsetBoundaryPos = await updateTransactions(tx, personas.owner.spaceId, {
        ids: [unlockedRowId],
        actor: "user",
        patch: { reconciledAt: "2026-04-06T12:00:00+15:00" },
      });
      expect(typeof offsetBoundaryPos.items[0]?.transaction.reconciledAt).toBe("string");
      const offsetBoundaryNeg = await updateTransactions(tx, personas.owner.spaceId, {
        ids: [unlockedRowId],
        actor: "user",
        patch: { reconciledAt: "2026-04-06T12:00:00-15:59" },
      });
      expect(typeof offsetBoundaryNeg.items[0]?.transaction.reconciledAt).toBe("string");

      await expect(
        updateTransactions(tx, personas.owner.spaceId, {
          ids: [unlockedRowId],
          actor: "user",
          patch: { reconciledAt: "2026-04-06T12:00:00+16:00" },
        }),
      ).rejects.toMatchObject({ name: "TransactionsQueryError", code: "invalid_patch" });

      const { accountId: secondOwnerAccId } = await seedWalletAndAccount(
        tx,
        personas.owner.spaceId,
        "I5 Second Owner EUR Acc",
        "EUR",
      );
      const multiFpRows = await tx
        .insert(transactions)
        .values([
          {
            spaceId: personas.owner.spaceId,
            accountId: ownerAccId,
            bookedDate: "2026-04-07",
            amountMinor: -5_000,
            currency: "EUR",
            status: "posted",
            rawDescription: "MULTI FP ROW",
          },
          {
            spaceId: personas.owner.spaceId,
            accountId: ownerAccId,
            bookedDate: "2026-04-08",
            amountMinor: -5_000,
            currency: "EUR",
            status: "posted",
            rawDescription: "MULTI FP ROW",
          },
          {
            spaceId: personas.owner.spaceId,
            accountId: secondOwnerAccId,
            bookedDate: "2026-04-09",
            amountMinor: -5_000,
            currency: "EUR",
            status: "posted",
            rawDescription: "MULTI FP ROW",
          },
        ])
        .returning({ id: transactions.id });
      const sameAccA = multiFpRows[0]?.id;
      const sameAccB = multiFpRows[1]?.id;
      const otherAccRow = multiFpRows[2]?.id;
      if (!sameAccA || !sameAccB || !otherAccRow) {
        throw new Error("expected multi-row fingerprint rows");
      }

      const sharedFp = "4".repeat(64);
      const sameTupleUpdated = await updateTransactions(tx, personas.owner.spaceId, {
        ids: [sameAccA, sameAccB],
        actor: "user",
        patch: { amountMinor: -5_100, rawDescription: "MULTI FP UPDATED" },
        fingerprint: sharedFp,
      });
      expect(sameTupleUpdated.ok).toBe(true);
      expect(sameTupleUpdated.items.map((item) => item.transaction.fingerprint)).toEqual([
        sharedFp,
        sharedFp,
      ]);

      await expect(
        updateTransactions(tx, personas.owner.spaceId, {
          ids: [sameAccA, otherAccRow],
          actor: "user",
          patch: { amountMinor: -5_200, rawDescription: "CROSS ACC FP" },
          fingerprint: sharedFp,
        }),
      ).rejects.toMatchObject({ name: "TransactionsQueryError", code: "invalid_patch" });

      const softRemoved = await updateTransactions(tx, personas.owner.spaceId, {
        ids: [otherAccRow],
        actor: "user",
        patch: { removedAt: "2026-04-10T09:00:00Z" },
      });
      expect(softRemoved.ok).toBe(true);
      const removedAtValue = softRemoved.items[0]?.transaction.removedAt;
      expect(typeof removedAtValue).toBe("string");
      expect(softRemoved.events).toEqual([
        {
          event: "transaction.updated",
          keyParts: [otherAccRow],
          payload: {
            transactionId: otherAccRow,
            diff: [
              { field: "removed_at", old: null, new: removedAtValue ?? null },
              { field: "locked_fields", old: [], new: ["removed_at"] },
            ],
            lockedFields: ["removed_at"],
          },
          undo: {
            op: "transaction.revert",
            transactionId: otherAccRow,
            columns: {
              before: { removed_at: null, locked_fields: [] },
              after: { removed_at: removedAtValue ?? null, locked_fields: ["removed_at"] },
            },
          },
        },
      ]);
      expect(await getTransactionById(tx, personas.owner.spaceId, otherAccRow)).toBeNull();
      expect(
        planTransactionUpdateColumns(
          [...LOCKABLE_TRANSACTION_COLUMNS],
          [...LOCKABLE_TRANSACTION_COLUMNS],
          "system",
        ),
      ).toEqual({
        columnsToWrite: [],
        skippedLockedFields: [...LOCKABLE_TRANSACTION_COLUMNS],
        addedLockedFields: [],
        nextLockedFields: [...LOCKABLE_TRANSACTION_COLUMNS],
      });
      expect(planTransactionUpdateColumns(["notes"], ["category_id", "notes"], "user")).toEqual({
        columnsToWrite: ["category_id", "notes"],
        skippedLockedFields: [],
        addedLockedFields: ["category_id"],
        nextLockedFields: ["notes", "category_id"],
      });

      const freshLockRow = await tx
        .insert(transactions)
        .values({
          spaceId: personas.owner.spaceId,
          accountId: ownerAccId,
          bookedDate: "2026-04-11",
          amountMinor: -1_750,
          currency: "EUR",
          status: "posted",
          notes: "initial note",
          lockedFields: [],
        })
        .returning({ id: transactions.id });
      const freshLockId = freshLockRow[0]?.id;
      if (freshLockId === undefined) throw new Error("expected fresh lock transaction");

      const sysBeforeUser = await updateTransactions(tx, personas.owner.spaceId, {
        ids: [freshLockId],
        actor: "system",
        patch: { notes: "system note before user" },
      });
      expect(sysBeforeUser.items[0]?.addedLockedFields).toEqual([]);
      expect(sysBeforeUser.items[0]?.transaction.lockedFields).toEqual([]);

      const userLocksNotes = await updateTransactions(tx, personas.owner.spaceId, {
        ids: [freshLockId],
        actor: "user",
        patch: { notes: "user edited note" },
      });
      expect(userLocksNotes.items[0]?.addedLockedFields).toEqual(["notes"]);
      expect(userLocksNotes.items[0]?.transaction.lockedFields).toEqual(["notes"]);
      expect(userLocksNotes.events).toEqual([
        {
          event: "transaction.updated",
          keyParts: [freshLockId],
          payload: {
            transactionId: freshLockId,
            diff: [
              { field: "notes", old: "system note before user", new: "user edited note" },
              { field: "locked_fields", old: [], new: ["notes"] },
            ],
            lockedFields: ["notes"],
          },
          undo: {
            op: "transaction.revert",
            transactionId: freshLockId,
            columns: {
              before: {
                notes: "system note before user",
                locked_fields: [],
              },
              after: {
                notes: "user edited note",
                locked_fields: ["notes"],
              },
            },
          },
        },
      ]);

      const sysAfterUser = await updateTransactions(tx, personas.owner.spaceId, {
        ids: [freshLockId],
        actor: "system",
        patch: { notes: "system overwrite blocked", displayName: "Unlocked Display" },
      });
      expect(sysAfterUser.items[0]?.skippedLockedFields).toEqual(["notes"]);
      expect(sysAfterUser.items[0]?.updatedFields).toEqual(["display_name"]);
      expect(sysAfterUser.items[0]?.transaction.notes).toBe("user edited note");
      expect(sysAfterUser.items[0]?.transaction.displayName).toBe("Unlocked Display");
      expect(sysAfterUser.items[0]?.transaction.lockedFields).toEqual(["notes"]);
      expect(sysAfterUser.events).toEqual([
        {
          event: "transaction.updated",
          keyParts: [freshLockId],
          payload: {
            transactionId: freshLockId,
            diff: [{ field: "display_name", old: null, new: "Unlocked Display" }],
            lockedFields: ["notes"],
          },
          undo: {
            op: "transaction.revert",
            transactionId: freshLockId,
            columns: {
              before: {
                display_name: null,
              },
              after: {
                display_name: "Unlocked Display",
              },
            },
          },
        },
      ]);

      const sysNoop = await updateTransactions(tx, personas.owner.spaceId, {
        ids: [freshLockId],
        actor: "system",
        patch: { displayName: "Unlocked Display" },
      });
      expect(sysNoop.ok).toBe(true);
      expect(sysNoop.items[0]?.updatedFields).toEqual([]);
      expect(sysNoop.events).toEqual([]);

      const sysPartialNoop = await updateTransactions(tx, personas.owner.spaceId, {
        ids: [freshLockId],
        actor: "system",
        patch: { displayName: "Unlocked Display", counterpartyName: "Corner Shop" },
      });
      expect(sysPartialNoop.items[0]?.updatedFields).toEqual(["counterparty_name"]);
      expect(sysPartialNoop.events).toEqual([
        {
          event: "transaction.updated",
          keyParts: [freshLockId],
          payload: {
            transactionId: freshLockId,
            diff: [{ field: "counterparty_name", old: null, new: "Corner Shop" }],
            lockedFields: ["notes"],
          },
          undo: {
            op: "transaction.revert",
            transactionId: freshLockId,
            columns: {
              before: { counterparty_name: null },
              after: { counterparty_name: "Corner Shop" },
            },
          },
        },
      ]);

      const userRelockAlreadyLocked = await updateTransactions(tx, personas.owner.spaceId, {
        ids: [freshLockId],
        actor: "user",
        patch: { notes: "user edited note v2" },
      });
      expect(userRelockAlreadyLocked.items[0]?.addedLockedFields).toEqual([]);
      expect(userRelockAlreadyLocked.events).toEqual([
        {
          event: "transaction.updated",
          keyParts: [freshLockId],
          payload: {
            transactionId: freshLockId,
            diff: [{ field: "notes", old: "user edited note", new: "user edited note v2" }],
            lockedFields: ["notes"],
          },
          undo: {
            op: "transaction.revert",
            transactionId: freshLockId,
            columns: {
              before: { notes: "user edited note" },
              after: { notes: "user edited note v2" },
            },
          },
        },
      ]);

      const hiddenRes = await updateTransactions(tx, personas.owner.spaceId, {
        ids: [hiddenRowId],
        actor: "user",
        patch: { notes: "should not write hidden" },
      });
      expect(hiddenRes).toEqual({
        ok: false,
        items: [],
        missingIds: [hiddenRowId],
        events: [],
      });

      const crossRes = await updateTransactions(tx, personas.other.spaceId, {
        ids: [otherRowId, lockedRowId],
        actor: "user",
        patch: { notes: "cross-space attempt" },
      });
      expect(crossRes).toEqual({
        ok: false,
        items: [],
        missingIds: [lockedRowId],
        events: [],
      });
      expect((await getTransactionById(tx, personas.other.spaceId, otherRowId))?.notes).toBe(
        "other space original",
      );
      expect((await getTransactionById(tx, personas.owner.spaceId, lockedRowId))?.notes).toBe(
        "unlocked beside locked desc",
      );

      const authResult = await inRole(
        tx,
        { role: "authenticated", userId: personas.owner.userId },
        (authTx) =>
          updateTransactions(authTx, personas.owner.spaceId, {
            ids: [lockedRowId],
            actor: "user",
            patch: { notes: "auth user edit" },
          }),
      );
      expect(authResult.items[0]?.transaction.notes).toBe("auth user edit");
    });

    await ownerHelper.withRolledBackTransaction(async (rootTx) => {
      const [globalCat] = await rootTx
        .insert(categories)
        .values({
          spaceId: null,
          slug: "b07-s6-i5-global-cat",
          name: null,
          labels: { "en-GB": "Global Dining" },
          flowTypeDefault: "discretionary_irregular",
        })
        .returning({ id: categories.id });
      if (globalCat === undefined) {
        throw new Error("expected seeded global category");
      }

      await inRole(
        rootTx,
        { role: "authenticated", userId: personas.owner.userId },
        async (authTx) => {
          const { accountId } = await seedWalletAndAccount(
            authTx,
            personas.owner.spaceId,
            "I5 Global Cat Acc",
            "GBP",
          );
          const [txn] = await authTx
            .insert(transactions)
            .values({
              spaceId: personas.owner.spaceId,
              accountId,
              bookedDate: "2026-04-01",
              amountMinor: -1_000,
              currency: "GBP",
              status: "posted",
              manual: true,
            })
            .returning({ id: transactions.id });
          if (txn === undefined) {
            throw new Error("expected seeded global category transaction");
          }

          const updated = await updateTransactions(authTx, personas.owner.spaceId, {
            ids: [txn.id],
            actor: "user",
            patch: { categoryId: globalCat.id },
          });
          expect(updated.ok).toBe(true);
          expect(updated.items[0]?.transaction.categoryId).toBe(globalCat.id);
        },
      );
    });
  });

  test("updateTransactionSnapshot writes the four snapshot columns of a hidden row under its locks, and no other column", async () => {
    await helper.withRolledBackRole({ role: "sumdoor_service" }, async (tx) => {
      const { spaceId } = personas.owner;
      const { accountId } = await seedWalletAndAccount(tx, spaceId, "Hidden snapshot", "EUR");
      const row = {
        spaceId,
        accountId,
        bookedDate: "2026-04-01",
        amountMinor: -500,
        currency: "EUR",
        status: "posted",
      } as const;
      const rowId = async (extra: Partial<typeof transactions.$inferInsert>) => {
        const [inserted] = await tx
          .insert(transactions)
          .values({ ...row, ...extra })
          .returning({ id: transactions.id });
        if (inserted === undefined) throw new Error("expected inserted transaction");
        return inserted.id;
      };
      const stored = async (id: string) => {
        const [found] = await tx.select().from(transactions).where(eq(transactions.id, id));
        if (found === undefined) throw new Error("expected stored transaction");
        return found;
      };
      const kept = await rowId({});
      const older = {
        baseAmountMinor: -420,
        baseCurrency: "GBP",
        fxRate: "0.8400000000",
        fxRateDate: "2026-04-01",
      };
      const newer = { ...older, baseAmountMinor: -425, fxRate: "0.8500000000" };

      for (const hiddenBy of [
        { removedAt: "2026-04-02T00:00:00Z" },
        { mergedIntoId: kept },
        { supersededById: kept },
      ]) {
        const id = await rowId({ ...older, ...hiddenBy });
        const before = await stored(id);
        const written = await updateTransactionSnapshot(tx, spaceId, id, newer);
        expect(written.events.map(({ event, payload }) => [event, payload.diff])).toEqual([
          [
            "transaction.updated",
            [
              { field: "base_amount_minor", old: -420, new: -425 },
              { field: "fx_rate", old: "0.8400000000", new: "0.8500000000" },
            ],
          ],
        ]);
        expect(await stored(id)).toEqual({ ...before, ...newer });
        expect((await updateTransactionSnapshot(tx, spaceId, id, newer)).events).toEqual([]);
        const visibleOnly = await updateTransactions(tx, spaceId, {
          ids: [id],
          actor: "system",
          patch: older,
        });
        expect(visibleOnly.missingIds).toEqual([id]);
      }

      for (const column of TRANSACTION_FX_SNAPSHOT_COLUMNS) {
        const id = await rowId({
          ...older,
          removedAt: "2026-04-02T00:00:00Z",
          lockedFields: [column],
        });
        const before = await stored(id);
        const refused = await updateTransactionSnapshot(tx, spaceId, id, newer);
        expect(refused.items[0]?.skippedLockedFields).toEqual([...TRANSACTION_FX_SNAPSHOT_COLUMNS]);
        expect(refused.events).toEqual([]);
        expect(await stored(id)).toEqual(before);
      }

      const wider = { ...newer, notes: "not a snapshot column" };
      await updateTransactionSnapshot(tx, spaceId, kept, wider);
      expect(await stored(kept)).toMatchObject({ ...newer, notes: null });
      expect(await updateTransactionSnapshot(tx, personas.other.spaceId, kept, older)).toEqual({
        ok: false,
        items: [],
        missingIds: [kept],
        events: [],
      });
    });
  });

  test("[control:B07-S6-TRANSACTIONS-AGGREGATE-GUARD] SQL aggregate over transactions.amount_minor inside minorUnits guard throws MinorUnitsError on 9007199254740991 + 2 and excludes merged, superseded, and removed rows via visibleTransactionsWhere()", async () => {
    await helper.withRolledBackRole({ role: "sumdoor_service" }, async (tx) => {
      const { accountId } = await seedWalletAndAccount(
        tx,
        personas.owner.spaceId,
        "Agg Guard Acc",
        "GBP",
      );
      const [canonical] = await tx
        .insert(transactions)
        .values({
          spaceId: personas.owner.spaceId,
          accountId,
          bookedDate: "2026-04-01",
          amountMinor: 1_000,
          currency: "GBP",
          status: "posted",
        })
        .returning({ id: transactions.id });
      if (canonical === undefined) throw new Error("expected canonical txn");

      await tx.insert(transactions).values([
        {
          spaceId: personas.owner.spaceId,
          accountId,
          bookedDate: "2026-04-02",
          amountMinor: 250,
          currency: "GBP",
          status: "excluded",
        },
        {
          spaceId: personas.owner.spaceId,
          accountId,
          bookedDate: "2026-04-03",
          amountMinor: 5_000,
          currency: "GBP",
          status: "posted",
          mergedIntoId: canonical.id,
        },
        {
          spaceId: personas.owner.spaceId,
          accountId,
          bookedDate: "2026-04-04",
          amountMinor: 6_000,
          currency: "GBP",
          status: "pending",
          supersededById: canonical.id,
        },
        {
          spaceId: personas.owner.spaceId,
          accountId,
          bookedDate: "2026-04-05",
          amountMinor: 7_000,
          currency: "GBP",
          status: "posted",
          removedAt: "2026-04-06T00:00:00Z",
        },
      ]);

      const [visibleAgg] = await tx
        .select({
          total: sql<number>`sum(${transactions.amountMinor})`.mapWith(transactions.amountMinor),
        })
        .from(transactions)
        .where(
          sql`${eq(transactions.spaceId, personas.owner.spaceId)} and ${eq(transactions.accountId, accountId)} and ${visibleTransactionsWhere()}`,
        );
      expect(visibleAgg?.total).toBe(1_250);
      expect(Number.isSafeInteger(visibleAgg?.total)).toBe(true);

      const { accountId: overflowAccId } = await seedWalletAndAccount(
        tx,
        personas.owner.spaceId,
        "Agg Overflow Acc",
        "GBP",
      );
      await tx.insert(transactions).values([
        {
          spaceId: personas.owner.spaceId,
          accountId: overflowAccId,
          bookedDate: "2026-04-01",
          amountMinor: 9_007_199_254_740_991,
          currency: "GBP",
          status: "posted",
        },
        {
          spaceId: personas.owner.spaceId,
          accountId: overflowAccId,
          bookedDate: "2026-04-02",
          amountMinor: 2,
          currency: "GBP",
          status: "posted",
        },
      ]);

      await expect(
        tx
          .select({
            total: sql<number>`sum(${transactions.amountMinor})`.mapWith(transactions.amountMinor),
          })
          .from(transactions)
          .where(
            sql`${eq(transactions.spaceId, personas.owner.spaceId)} and ${eq(transactions.accountId, overflowAccId)} and ${visibleTransactionsWhere()}`,
          )
          .execute(),
      ).rejects.toThrow(MinorUnitsError);
    });
  });

  test("[control:B09-S3-REMOVE-QUERY] removeTransactions soft-removes manual and imported rows, refuses provider and synthetic rows all-or-nothing, and locks removed_at", async () => {
    await helper.withRolledBackRole({ role: "sumdoor_service" }, async (tx) => {
      const { accountId } = await seedWalletAndAccount(
        tx,
        personas.owner.spaceId,
        "B09 S3 Remove Acc",
        "GBP",
      );
      const { accountId: otherAccId } = await seedWalletAndAccount(
        tx,
        personas.other.spaceId,
        "B09 S3 Other Acc",
        "GBP",
      );

      const [batch] = await tx
        .insert(importBatches)
        .values({
          spaceId: personas.owner.spaceId,
          accountId,
          source: "csv",
          fileSha256: "e".repeat(64),
          mapping: {},
          signage: "outflow_negative",
          rowCount: 1,
          status: "completed",
        })
        .returning({ id: importBatches.id });
      if (batch === undefined) throw new Error("expected import batch");

      const inserted = await tx
        .insert(transactions)
        .values([
          {
            spaceId: personas.owner.spaceId,
            accountId,
            bookedDate: "2026-06-01",
            amountMinor: -1_000,
            currency: "GBP",
            status: "posted",
            manual: true,
          },
          {
            spaceId: personas.owner.spaceId,
            accountId,
            bookedDate: "2026-06-02",
            amountMinor: -2_000,
            currency: "GBP",
            status: "posted",
            manual: false,
            importBatchId: batch.id,
          },
          {
            spaceId: personas.owner.spaceId,
            accountId,
            bookedDate: "2026-06-03",
            amountMinor: -3_000,
            currency: "GBP",
            status: "posted",
            manual: false,
            providerTxnId: "prov-txn-1",
          },
          {
            spaceId: personas.owner.spaceId,
            accountId,
            bookedDate: "2026-06-04",
            amountMinor: -4_000,
            currency: "GBP",
            status: "posted",
            manual: true,
            synthetic: true,
          },
          {
            spaceId: personas.other.spaceId,
            accountId: otherAccId,
            bookedDate: "2026-06-05",
            amountMinor: -5_000,
            currency: "GBP",
            status: "posted",
            manual: true,
          },
        ])
        .returning();

      const [manualRow, importedRow, providerRow, syntheticRow, otherRow] = inserted;
      if (!manualRow || !importedRow || !providerRow || !syntheticRow || !otherRow) {
        throw new Error("expected five seeded transactions");
      }

      expect(isRemovableTransaction(manualRow)).toBe(true);
      expect(isRemovableTransaction(importedRow)).toBe(true);
      expect(isRemovableTransaction(providerRow)).toBe(false);
      expect(isRemovableTransaction(syntheticRow)).toBe(false);

      const lockedOrdered = await lockVisibleTransactionsByIds(tx, personas.owner.spaceId, [
        importedRow.id,
        manualRow.id,
        importedRow.id,
      ]);
      expect(lockedOrdered.ok).toBe(true);
      expect(lockedOrdered.rows.map((r) => r.id)).toEqual([importedRow.id, manualRow.id]);

      const mixedRefused = await removeTransactions(tx, personas.owner.spaceId, {
        ids: [manualRow.id, providerRow.id],
      });
      expect(mixedRefused).toEqual({
        ok: false,
        reason: "not_removable",
        items: [],
        missingIds: [],
        notRemovableIds: [providerRow.id],
        events: [],
      });
      expect(await getTransactionById(tx, personas.owner.spaceId, manualRow.id)).not.toBeNull();

      const syntheticRefused = await removeTransactions(tx, personas.owner.spaceId, {
        ids: [syntheticRow.id],
      });
      expect(syntheticRefused).toEqual({
        ok: false,
        reason: "not_removable",
        items: [],
        missingIds: [],
        notRemovableIds: [syntheticRow.id],
        events: [],
      });

      const foreignRefused = await removeTransactions(tx, personas.owner.spaceId, {
        ids: [manualRow.id, otherRow.id],
      });
      expect(foreignRefused).toEqual({
        ok: false,
        reason: "missing",
        items: [],
        missingIds: [otherRow.id],
        notRemovableIds: [],
        events: [],
      });
      expect(await getTransactionById(tx, personas.owner.spaceId, manualRow.id)).not.toBeNull();

      const countBefore = await tx
        .select({ id: transactions.id })
        .from(transactions)
        .where(eq(transactions.spaceId, personas.owner.spaceId));

      const removed = await removeTransactions(tx, personas.owner.spaceId, {
        ids: [manualRow.id, importedRow.id],
        removedAt: "2026-06-10T12:00:00Z",
      });
      expect(removed.ok).toBe(true);
      if (removed.ok) {
        expect(removed.items.map((item) => item.transaction.id)).toEqual([
          manualRow.id,
          importedRow.id,
        ]);
        for (const item of removed.items) {
          expect(item.transaction.removedAt).not.toBeNull();
          expect(item.transaction.lockedFields).toContain("removed_at");
        }
        expect(removed.events).toHaveLength(2);
        for (const event of removed.events) {
          expect(event.event).toBe("transaction.updated");
          expect(event.undo).toMatchObject({
            op: "transaction.revert",
            columns: { before: { removed_at: null } },
          });
        }
      }

      expect(await getTransactionById(tx, personas.owner.spaceId, manualRow.id)).toBeNull();
      expect(await getTransactionById(tx, personas.owner.spaceId, importedRow.id)).toBeNull();

      const countAfter = await tx
        .select({ id: transactions.id })
        .from(transactions)
        .where(eq(transactions.spaceId, personas.owner.spaceId));
      expect(countAfter.length).toBe(countBefore.length);

      const secondRemoval = await removeTransactions(tx, personas.owner.spaceId, {
        ids: [manualRow.id],
      });
      expect(secondRemoval).toEqual({
        ok: false,
        reason: "missing",
        items: [],
        missingIds: [manualRow.id],
        notRemovableIds: [],
        events: [],
      });
    });
  });
});

function omittedPageTwoCursor(cursor: string | null): string {
  if (cursor === null) {
    throw new Error("expected non-null cursor for trigram page two");
  }
  return cursor;
}

async function callUpdateTransactionsRaw(
  tx: Db,
  spaceId: string,
  rawInput: unknown,
): Promise<unknown> {
  return Reflect.apply(updateTransactions, undefined, [tx, spaceId, rawInput]);
}

test("[control:B09-S6-RESTORE] restoring named fields requires both their values and the exact lock list", async () => {
  await helper.withRolledBackRole(
    { role: "authenticated", userId: personas.owner.userId },
    async (db) => {
      const spaceId = personas.owner.spaceId;
      const { accountId } = await seedWalletAndAccount(db, spaceId, "Undo", "EUR");
      const id = crypto.randomUUID();
      const after = { notes: "edited", lockedFields: ["notes"] };
      const before = { notes: null, lockedFields: [] };
      await db.insert(transactions).values({
        id,
        spaceId,
        accountId,
        bookedDate: "2026-10-01",
        amountMinor: -100,
        currency: "EUR",
        status: "posted",
        manual: true,
        ...after,
      });
      expect(
        await restoreTransaction(db, spaceId, id, { ...after, notes: "stale" }, before),
      ).toBeUndefined();
      expect(
        await restoreTransaction(db, spaceId, id, { ...after, lockedFields: [] }, before),
      ).toBeUndefined();
      expect(await restoreTransaction(db, spaceId, id, after, before)).toMatchObject({
        ...before,
        amountMinor: -100,
        status: "posted",
      });
    },
  );
});
