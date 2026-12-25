import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import type { Db } from "@sumdoor/db/queries/db";
import { createImportBatch } from "@sumdoor/db/queries/import-batches";
import { accounts, transactions } from "@sumdoor/db/schema";
import { openRoleTestDb, type RoleTestDb, type SeededPersonas } from "@sumdoor/db/test/roles";
import { eq } from "drizzle-orm";

import { recordTriggers } from "../../../__tests__/harness";
import {
  ACCOUNT_CREATE,
  type AccountWritten,
  changeAccount,
  createManualAccount,
  readAccount,
  revertAccountChange,
} from "../accounts";
import { accountCount, linkCandidates } from "../read-contracts";
import { readWallets, revertWalletChange, upsertWallet, type WalletWritten } from "../wallets";

const { hooks } = recordTriggers();
const UNDO_STALE = { ok: false, refusal: { code: "CONFLICT", reason: "undo_stale" } } as const;
const undosOf = (written: AccountWritten | WalletWritten) =>
  written.ok ? written.events.map(({ undo }) => undo) : written.refusal;
const ROLES = ["authenticated", "sumdoor_service"] as const;
type Role = (typeof ROLES)[number];

let helper: RoleTestDb;
let personas: SeededPersonas;

beforeAll(async () => {
  helper = await openRoleTestDb();
  personas = await helper.seededPersonas();
});
afterAll(() => helper.close());

function runAs<T>(role: Role, work: (tx: Db, spaceId: string) => Promise<T>): Promise<T> {
  const { userId, spaceId } = personas.owner;
  return helper.withRolledBackRole(role === "authenticated" ? { role, userId } : { role }, (tx) =>
    work(tx, spaceId),
  );
}

async function openAccount(tx: Db, spaceId: string, name: string, walletId?: string) {
  const input = ACCOUNT_CREATE.parse({ name, kind: "checking", currency: "GBP", walletId });
  const made = await createManualAccount(tx, spaceId, input);
  if (!made.ok) throw new Error(`the fixture was refused: ${made.refusal.code}`);
  return made.account;
}

const candidateOf = async (tx: Db, spaceId: string, id: string) =>
  (await linkCandidates(tx, spaceId)).find(({ accountId }) => accountId === id);

describe("accountCount", () => {
  test.each(ROLES)("as %s counts a disabled Account and none of another Space", async (role) => {
    await runAs(role, async (tx, spaceId) => {
      const before = await accountCount(tx, spaceId);
      const { id } = await openAccount(tx, spaceId, "Counted");
      expect(await accountCount(tx, spaceId)).toBe(before + 1);
      await changeAccount(tx, spaceId, id, { enabled: false }, hooks);
      expect(await accountCount(tx, spaceId)).toBe(before + 1);
    });
  });

  test("the owner counts none of the other User's Accounts, which the service counts", async () => {
    const theirs = personas.other.spaceId;
    expect(await runAs("authenticated", (tx) => accountCount(tx, theirs))).toBe(0);
    expect(await runAs("sumdoor_service", (tx) => accountCount(tx, theirs))).toBeGreaterThan(0);
  });
});

describe("linkCandidates", () => {
  test.each(ROLES)("as %s gives each Account of the Space with its identity", async (role) => {
    await runAs(role, async (tx, spaceId) => {
      const wallet = await upsertWallet(tx, spaceId, { name: "Candidates" });
      if (!wallet.ok) throw new Error("the Wallet was refused");
      const { id } = await openAccount(tx, spaceId, "Candidate", wallet.wallet.id);
      await tx
        .update(accounts)
        .set({ providerAccountId: "p-1", persistentAccountId: "s-1", mask: "0042", enabled: false })
        .where(eq(accounts.id, id));

      const candidates = await linkCandidates(tx, spaceId);
      expect(candidates).toHaveLength(await accountCount(tx, spaceId));
      expect(candidates.find(({ accountId }) => accountId === id)).toEqual({
        accountId: id,
        connectionId: null,
        walletInstitutionId: null,
        providerAccountId: "p-1",
        persistentAccountId: "s-1",
        mask: "0042",
        currency: "GBP",
        kind: "checking",
        classification: "asset",
        name: "Candidate",
        enabled: false,
        manual: false,
        syncFromDateDefault: null,
      });
    });
  });

  test("the owner reads none of the other User's Accounts, which the service reads", async () => {
    const theirs = personas.other.spaceId;
    expect(await runAs("authenticated", (tx) => linkCandidates(tx, theirs))).toEqual([]);
    const read = await runAs("sumdoor_service", (tx) => linkCandidates(tx, theirs));
    expect(read.length).toBeGreaterThan(0);
    const mine = await runAs("sumdoor_service", (tx, spaceId) => linkCandidates(tx, spaceId));
    const mineIds = new Set(mine.map(({ accountId }) => accountId));
    expect(read.filter(({ accountId }) => mineIds.has(accountId))).toEqual([]);
  });

  test.each(ROLES)(
    "as %s starts a sync the day after the latest visible imported or synced Transaction",
    async (role) => {
      await runAs(role, async (tx, spaceId) => {
        const { id: accountId } = await openAccount(tx, spaceId, "Synced");
        const syncFrom = async () =>
          (await candidateOf(tx, spaceId, accountId))?.syncFromDateDefault;
        const add = async (
          row: Omit<
            typeof transactions.$inferInsert,
            "spaceId" | "accountId" | "amountMinor" | "currency" | "status"
          >,
        ) => {
          const id = crypto.randomUUID();
          await tx.insert(transactions).values({
            id,
            spaceId,
            accountId,
            amountMinor: -100,
            currency: "GBP",
            status: "posted",
            ...row,
          });
          return id;
        };

        const byHand = await add({ bookedDate: "2026-09-30" });
        expect(await syncFrom()).toBeNull();

        await add({ bookedDate: "2024-02-28", providerTxnId: "synced" });
        expect(await syncFrom()).toBe("2024-02-29");

        const batch = await createImportBatch(tx, spaceId, {
          accountId,
          source: "csv",
          fileSha256: "a".repeat(64),
          signage: "outflow_negative",
        });
        await add({ bookedDate: "2025-12-31", importBatchId: batch?.id });
        expect(await syncFrom()).toBe("2026-01-01");

        await add({ bookedDate: "2026-06-01", providerTxnId: "merged", mergedIntoId: byHand });
        await add({
          bookedDate: "2026-06-02",
          providerTxnId: "superseded",
          supersededById: byHand,
        });
        await add({
          bookedDate: "2026-06-03",
          providerTxnId: "removed",
          removedAt: "2026-06-04T00:00:00Z",
        });
        expect(await syncFrom()).toBe("2026-01-01");
      });
    },
  );
});

describe("the inverse of an update, run as the caller", () => {
  test("restores the name and enabled that the undo holds", async () => {
    await runAs("authenticated", async (tx, spaceId) => {
      const account = await openAccount(tx, spaceId, "Before");
      const changed = await changeAccount(
        tx,
        spaceId,
        account.id,
        {
          name: "After",
          enabled: false,
        },
        hooks,
      );
      if (!changed.ok) throw new Error("the change was refused");
      const reverted = await revertAccountChange(tx, spaceId, changed.events[0]?.undo, hooks);
      expect(undosOf(reverted)).toEqual([null]);
      expect(await readAccount(tx, spaceId, account.id)).toEqual(account);
    });
  });

  test("puts an Account back in the Wallet it left", async () => {
    await runAs("authenticated", async (tx, spaceId) => {
      const saved = await upsertWallet(tx, spaceId, { name: "Left" });
      if (!saved.ok) throw new Error("the Wallet was refused");
      const account = await openAccount(tx, spaceId, "Moved", saved.wallet.id);
      const changed = await changeAccount(tx, spaceId, account.id, { walletId: null }, hooks);
      if (!changed.ok) throw new Error("the change was refused");
      expect(changed.account.walletId).toBeNull();
      const reverted = await revertAccountChange(tx, spaceId, changed.events[0]?.undo, hooks);
      expect(undosOf(reverted)).toEqual([null]);
      expect(await readAccount(tx, spaceId, account.id)).toEqual(account);
    });
  });

  test("[control:B08-S1-UNDO] changes nothing once a row names the Account whose classification it would move", async () => {
    await runAs("authenticated", async (tx, spaceId) => {
      const account = await openAccount(tx, spaceId, "Classified");
      const changed = await changeAccount(
        tx,
        spaceId,
        account.id,
        {
          name: "Renamed",
          classification: "liability",
        },
        hooks,
      );
      if (!changed.ok) throw new Error("the change was refused");
      await tx.insert(transactions).values({
        spaceId,
        accountId: account.id,
        bookedDate: "2026-05-01",
        amountMinor: -100,
        currency: "GBP",
        status: "posted",
      });
      expect(await revertAccountChange(tx, spaceId, changed.events[0]?.undo, hooks)).toEqual({
        ok: false,
        refusal: { code: "CONFLICT", reason: "account_has_rows" },
      });
      expect(await readAccount(tx, spaceId, account.id)).toEqual(changed.account);
    });
  });

  test("restores the name of a Wallet", async () => {
    await runAs("authenticated", async (tx, spaceId) => {
      const saved = await upsertWallet(tx, spaceId, { name: "Before" });
      if (!saved.ok) throw new Error("the Wallet was refused");
      const { wallet } = saved;
      const renamed = await upsertWallet(tx, spaceId, { id: wallet.id, name: "After" });
      if (!renamed.ok) throw new Error("the rename was refused");
      const reverted = await revertWalletChange(tx, spaceId, renamed.events[0]?.undo);
      expect(undosOf(reverted)).toEqual([null]);
      expect(await readWallets(tx, spaceId)).toMatchObject({
        data: expect.arrayContaining([wallet]),
      });
    });
  });

  test("[control:B08-S1-UNDO-STALE] refuses the undo of an Account whose field changed again, and keeps the later value", async () => {
    await runAs("authenticated", async (tx, spaceId) => {
      const { id } = await openAccount(tx, spaceId, "A");
      const first = await changeAccount(tx, spaceId, id, { name: "B", enabled: false }, hooks);
      if (!first.ok) throw new Error("the first change was refused");
      const second = await changeAccount(tx, spaceId, id, { name: "C" }, hooks);
      if (!second.ok) throw new Error("the second change was refused");
      expect(await revertAccountChange(tx, spaceId, first.events[0]?.undo, hooks)).toEqual(
        UNDO_STALE,
      );
      expect(await readAccount(tx, spaceId, id)).toEqual(second.account);
    });
  });

  test("refuses the undo of an Account that moved to another Wallet, and keeps that Wallet", async () => {
    await runAs("authenticated", async (tx, spaceId) => {
      const { id } = await openAccount(tx, spaceId, "Moved twice");
      const move = async (name: string) => {
        const saved = await upsertWallet(tx, spaceId, { name });
        if (!saved.ok) throw new Error("the Wallet was refused");
        const moved = await changeAccount(tx, spaceId, id, { walletId: saved.wallet.id }, hooks);
        if (!moved.ok) throw new Error("the move was refused");
        return moved;
      };
      const first = await move("B");
      const second = await move("C");
      expect(await revertAccountChange(tx, spaceId, first.events[0]?.undo, hooks)).toEqual(
        UNDO_STALE,
      );
      expect(await readAccount(tx, spaceId, id)).toEqual(second.account);
    });
  });

  test("[control:B08-S1-UNDO-STALE-WALLET] refuses the undo of a Wallet that was renamed again, and keeps the later name", async () => {
    await runAs("authenticated", async (tx, spaceId) => {
      const saved = await upsertWallet(tx, spaceId, { name: "A" });
      if (!saved.ok) throw new Error("the Wallet was refused");
      const { id } = saved.wallet;
      const first = await upsertWallet(tx, spaceId, { id, name: "B" });
      if (!first.ok) throw new Error("the first rename was refused");
      await upsertWallet(tx, spaceId, { id, name: "C" });
      expect(await revertWalletChange(tx, spaceId, first.events[0]?.undo)).toEqual(UNDO_STALE);
      expect(await readWallets(tx, spaceId)).toMatchObject({
        data: expect.arrayContaining([{ ...saved.wallet, name: "C" }]),
      });
    });
  });
});
