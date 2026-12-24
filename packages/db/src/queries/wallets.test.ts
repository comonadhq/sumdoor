import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

import * as dbRoot from "../index";
import { openRoleTestDb, type RoleTestDb, type SeededPersonas } from "../test/roles";
import { createWallet, getWalletById, listWallets, lockWallet, updateWallet } from "./wallets";

const REPO_ROOT = resolve(import.meta.dir, "../../../..");
const API_SRC_DIR = join(REPO_ROOT, "apps/api/src");
const WALLETS_QUERY_FILE = join(import.meta.dir, "wallets.ts");

let helper: RoleTestDb;
let personas: SeededPersonas;

beforeAll(async () => {
  helper = await openRoleTestDb();
  personas = await helper.seededPersonas();
});

afterAll(async () => {
  await helper?.close();
});

describe("packages/db/src/queries/wallets.ts", () => {
  test("[control:B07-S6-WALLETS-CRUD] creates, lists case-insensitively, gets, and renames Wallets under authenticated role", async () => {
    await helper.withRolledBackRole(
      { role: "authenticated", userId: personas.owner.userId },
      async (tx) => {
        const callerId = "33333333-3333-4333-8333-333333333333";
        const wZRes = await createWallet(tx, personas.owner.spaceId, {
          id: callerId,
          name: "Zeta",
        });
        const wZ = wZRes.wallet;
        expect(wZRes.events).toEqual([
          {
            event: "wallet.created",
            keyParts: [callerId],
            payload: { walletId: callerId },
            undo: null,
          },
        ]);
        const { wallet: wBeta } = await createWallet(tx, personas.owner.spaceId, { name: "beta" });
        const { wallet: wA } = await createWallet(tx, personas.owner.spaceId, { name: "Amex" });
        const { wallet: wDup } = await createWallet(tx, personas.owner.spaceId, { name: "amex" });

        expect(wZ.id).toBe(callerId);
        expect(wZ.institutionId).toBeNull();
        expect(wDup.id).not.toBe(wA.id);

        const listed = await listWallets(tx, personas.owner.spaceId);
        const createdIds = new Set([wZ.id, wBeta.id, wA.id, wDup.id]);
        const subset = listed.filter((row) => createdIds.has(row.id));
        const expectedAmexOrder = [wA.id, wDup.id].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
        expect(subset.map((row) => row.id)).toEqual([...expectedAmexOrder, wBeta.id, wZ.id]);

        const fetched = await getWalletById(tx, personas.owner.spaceId, wZ.id);
        expect(fetched?.name).toBe("Zeta");

        const renamed = await updateWallet(tx, personas.owner.spaceId, wZ.id, {
          name: "Wise Multi-Currency",
        });
        expect(renamed?.wallet.name).toBe("Wise Multi-Currency");
        expect(renamed?.events).toEqual([
          {
            event: "wallet.updated",
            keyParts: [wZ.id],
            payload: { walletId: wZ.id, fields: ["name"] },
            undo: {
              op: "wallet.update",
              walletId: wZ.id,
              before: { name: "Zeta" },
              after: { name: "Wise Multi-Currency" },
            },
          },
        ]);
        const walletNoop = await updateWallet(tx, personas.owner.spaceId, wZ.id, {
          name: "Wise Multi-Currency",
        });
        expect(walletNoop?.events).toEqual([]);
        await expect(
          updateWallet(tx, personas.owner.spaceId, wZ.id, { name: "bad\uD800wallet" }),
        ).rejects.toMatchObject({ name: "WalletsQueryError", code: "invalid_patch" });
        await expect(
          createWallet(tx, personas.owner.spaceId, { name: "bad\u0000wallet" }),
        ).rejects.toMatchObject({ name: "WalletsQueryError", code: "invalid_input" });
        expect(
          await updateWallet(tx, personas.owner.spaceId, "44444444-4444-4444-8444-444444444444", {
            name: "Missing",
          }),
        ).toBeNull();

        await expect(
          createWallet(tx, personas.owner.spaceId, { name: "  " }),
        ).rejects.toMatchObject({ name: "WalletsQueryError", code: "invalid_input" });
        await expect(
          updateWallet(tx, personas.owner.spaceId, wZ.id, { name: "" }),
        ).rejects.toMatchObject({ name: "WalletsQueryError", code: "invalid_patch" });
        await expect(
          updateWallet(
            tx,
            personas.owner.spaceId,
            wZ.id,
            Object.assign({ name: "Valid Name" }, { institutionId: null }),
          ),
        ).rejects.toMatchObject({ name: "WalletsQueryError", code: "invalid_patch" });
      },
    );
  });

  test("[control:B07-S6-WALLETS-ISOLATION] enforces Space isolation on every read and write under BYPASSRLS beside positive controls", async () => {
    await helper.withRolledBackRole({ role: "sumdoor_service" }, async (tx) => {
      const { wallet: ownerWallet } = await createWallet(tx, personas.owner.spaceId, {
        name: "Owner Vault",
      });
      const { wallet: otherWallet } = await createWallet(tx, personas.other.spaceId, {
        name: "Other Vault",
      });

      const ownerList = await listWallets(tx, personas.owner.spaceId);
      const otherList = await listWallets(tx, personas.other.spaceId);
      expect(ownerList.some((row) => row.id === ownerWallet.id)).toBe(true);
      expect(ownerList.some((row) => row.id === otherWallet.id)).toBe(false);
      expect(otherList.some((row) => row.id === otherWallet.id)).toBe(true);
      expect(otherList.some((row) => row.id === ownerWallet.id)).toBe(false);

      expect((await getWalletById(tx, personas.owner.spaceId, ownerWallet.id))?.id).toBe(
        ownerWallet.id,
      );
      expect(await getWalletById(tx, personas.other.spaceId, ownerWallet.id)).toBeNull();
      expect(await lockWallet(tx, personas.other.spaceId, ownerWallet.id)).toBeNull();

      expect(
        await updateWallet(tx, personas.other.spaceId, ownerWallet.id, { name: "Hijacked" }),
      ).toBeNull();
      expect((await getWalletById(tx, personas.owner.spaceId, ownerWallet.id))?.name).toBe(
        "Owner Vault",
      );
    });
  });

  test("resolves via @sumdoor/db/queries/wallets from apps/api with no root export, client import, or relations()", () => {
    const resolved = Bun.resolveSync("@sumdoor/db/queries/wallets", API_SRC_DIR);
    expect(resolved).toBe(WALLETS_QUERY_FILE);
    expect("listWallets" in dbRoot).toBe(false);

    const source = readFileSync(WALLETS_QUERY_FILE, "utf8");
    expect(source).not.toContain("../client");
    expect(source).not.toContain("process.env");
    expect(source).not.toContain("relations(");
    expect(source).not.toContain("with:");
  });
});
