import { afterAll, beforeAll, expect, test } from "bun:test";

import { eq } from "drizzle-orm";

import { accounts, merchants, transactions } from "../schema";
import { openRoleTestDb, type RoleTestDb } from "../test/roles";
import {
  applyMerchantProposals,
  type LockableTransactionColumn,
  MERCHANT_COLUMNS,
  planTransactionUpdateColumns,
  updateTransactions,
} from "./transactions";

let helper: RoleTestDb;
beforeAll(async () => {
  helper = await openRoleTestDb();
});
afterAll(async () => {
  await helper?.close();
});

test("[control:B18-LOCKS] I5_locked_fields_survive protects the whole assignment and country evidence", () => {
  const country = ["country_code", "country_source", "country_confidence"] as const;
  for (const group of [MERCHANT_COLUMNS, country]) {
    for (const lock of group) {
      const plan = planTransactionUpdateColumns([lock], [...group, "display_name"], "system");
      expect(plan.skippedLockedFields).toEqual([...group]);
      expect(plan.columnsToWrite).toEqual(["display_name"]);
    }
  }
});

test("[control:B18-WRITE] Ledger locks visible rows, checks the original inputs and returns only actual per-ID changes", async () => {
  const {
    owner: { spaceId },
  } = await helper.seededPersonas();
  await helper.withRolledBackRole({ role: "sumdoor_service" }, async (db) => {
    const [account] = await db
      .select()
      .from(accounts)
      .where(eq(accounts.spaceId, spaceId))
      .limit(1);
    if (!account) throw new Error("missing Account");
    const merchantId = crypto.randomUUID();
    await db
      .insert(merchants)
      .values({ id: merchantId, canonicalName: "Birch", slug: merchantId, status: "approved" });
    const snapshot = {
      baseAmountMinor: -5,
      baseCurrency: "GBP",
      fxRate: "1.0000000000",
      fxRateDate: "2026-12-01",
      fingerprint: "a".repeat(64),
    };
    const [first, second] = await db
      .insert(transactions)
      .values(
        [["merchant_source", "country_code", "flow_type", "display_name", "category_id"], []].map(
          (lockedFields) => ({
            ...snapshot,
            spaceId,
            accountId: account.id,
            currency: account.currency,
            status: "posted" as const,
            amountMinor: -5,
            bookedDate: "2026-12-01",
            lockedFields,
          }),
        ),
      )
      .returning();
    if (!first || !second) throw new Error("missing rows");
    const patch = {
      merchantId,
      merchantSource: "exact" as const,
      merchantConfidence: 95,
      countryCode: "IE",
      countrySource: "merchant" as const,
      countryConfidence: 95,
      displayName: "Birch",
      categoryId: null,
    };
    const proposal = { expected: second, patch, flowFor: () => "income" as const };
    const missing = crypto.randomUUID();
    const refused = await applyMerchantProposals(db, spaceId, [
      proposal,
      { ...proposal, expected: { ...first, id: missing } },
    ]);
    expect(refused).toMatchObject({ ok: false, missingIds: [missing], changed: [], events: [] });
    const result = await applyMerchantProposals(db, spaceId, [
      proposal,
      { ...proposal, expected: first },
    ]);
    expect(result.changed).toMatchObject([
      { ...patch, ...snapshot, id: second.id, flowType: "income" },
    ]);
    const skipped: LockableTransactionColumn[] = [
      ...MERCHANT_COLUMNS,
      "country_code",
      "country_source",
      "country_confidence",
      "category_id",
      "display_name",
      "flow_type",
    ];
    expect([...(result.skippedLockedFields.get(first.id) ?? [])].sort()).toEqual(skipped.sort());
    expect(result.events).toMatchObject([
      { event: "transaction.updated", keyParts: [second.id], undo: null },
    ]);
    const replay = await applyMerchantProposals(db, spaceId, [proposal]);
    expect(replay).toMatchObject({ staleIds: [], changed: [], events: [] });
    const stale = await applyMerchantProposals(db, spaceId, [
      { ...proposal, expected: { ...second, merchantSource: "user" } },
    ]);
    expect(stale).toMatchObject({ staleIds: [second.id], changed: [], events: [] });
    for (const invalid of [
      { merchantConfidence: 101 },
      { merchantConfidence: -1 },
      { countryConfidence: 0.5 },
      { countryCode: "uk" },
      { merchantId: "bad" },
      { countrySource: null },
    ]) {
      await expect(
        updateTransactions(db, spaceId, {
          ids: [second.id],
          actor: "system",
          patch: { ...patch, ...invalid },
        }),
      ).rejects.toMatchObject({ code: "invalid_patch" });
    }
    const assigned = await updateTransactions(db, spaceId, {
      ids: [second.id],
      actor: "user",
      patch: { merchantId, merchantSource: "user", merchantConfidence: 100 },
    });
    expect(assigned.events[0]?.undo).toBeNull();
    expect(assigned.items[0]?.addedLockedFields).toEqual([...MERCHANT_COLUMNS]);
    expect(assigned.events[0]?.payload.diff).toContainEqual({
      field: "merchant_source",
      old: "exact",
      new: "user",
    });
  });
});

test("a stale proposal leaves the entire Merchant batch unchanged", async () => {
  const {
    owner: { spaceId },
  } = await helper.seededPersonas();
  await helper.withRolledBackRole({ role: "sumdoor_service" }, async (db) => {
    const [account] = await db
      .select()
      .from(accounts)
      .where(eq(accounts.spaceId, spaceId))
      .limit(1);
    if (!account) throw new Error("missing Account");
    const [fresh, stale] = await db
      .insert(transactions)
      .values(
        ["Birch", "Cedar"].map((rawDescription) => ({
          spaceId,
          accountId: account.id,
          currency: account.currency,
          rawDescription,
          amountMinor: -5,
          bookedDate: "2026-12-01",
          status: "posted" as const,
        })),
      )
      .returning();
    if (!fresh || !stale) throw new Error("missing Transactions");
    const proposal = {
      patch: {
        displayName: "New name",
        merchantId: null,
        merchantConfidence: null,
        merchantSource: "descriptor" as const,
      },
      flowFor: () => "essential_regular" as const,
    };
    const result = await applyMerchantProposals(db, spaceId, [
      { ...proposal, expected: fresh },
      { ...proposal, expected: { ...stale, rawDescription: "Previous description" } },
    ]);
    const [stored] = await db.select().from(transactions).where(eq(transactions.id, fresh.id));
    expect({ result, stored }).toMatchObject({
      result: { ok: true, staleIds: [stale.id], changed: [], events: [] },
      stored: fresh,
    });
  });
});
