import { expect, test } from "bun:test";

import { importPresets } from "../schema";
import { openOwnerTestDb } from "../test/owner";
import { inRole, openRoleTestDb } from "../test/roles";
import { createAccount } from "./accounts";
import { createImportBatch, getImportBatchById, updateImportBatch } from "./import-batches";
import {
  failImport,
  listTransactionPresets,
  lockImport,
  startImport,
  storeImportMapping,
} from "./imports";

test("the query excludes trades and hands the service the unparsed JSON value", async () => {
  const helper = await openOwnerTestDb();
  try {
    await helper.withRolledBackTransaction(async (tx) => {
      const values = {
        mapping: "1968",
        signage: "outflow_positive",
        dateFormat: "mdy",
        decimalSeparator: "point",
      } as const;
      await tx.insert(importPresets).values([
        { ...values, slug: "probe-trades", target: "trades" },
        { ...values, slug: "probe-json" },
      ]);
      const result = await listTransactionPresets(tx);
      expect(result.filter((row) => row.slug.startsWith("probe-"))).toEqual([
        { ...values, slug: "probe-json", target: "transactions" },
      ]);
    });
  } finally {
    await helper.close();
  }
});

test("the owner and another User see the same eight global presets", async () => {
  const helper = await openRoleTestDb();
  try {
    const { owner, other } = await helper.seededPersonas();
    for (const { userId } of [owner, other]) {
      const rows = await helper.withRolledBackRole(
        { role: "authenticated", userId },
        listTransactionPresets,
      );
      expect(rows.map((row) => row.slug)).toEqual([
        "amex-uk",
        "barclays",
        "chase",
        "monzo",
        "n26",
        "revolut",
        "starling",
        "wise",
      ]);
    }
  } finally {
    await helper.close();
  }
});

test("[control:B11-STORE] only the owning Space can set a pending CSV mapping and signage", async () => {
  const helper = await openRoleTestDb();
  try {
    const { owner, other } = await helper.seededPersonas();
    await helper.withRolledBackRole({ role: "authenticated", userId: owner.userId }, async (tx) => {
      const { account } = await createAccount(tx, owner.spaceId, {
        name: "CSV target",
        kind: "checking",
        classification: "asset",
        currency: "EUR",
        manual: false,
      });
      const id = crypto.randomUUID();
      const batch = await createImportBatch(tx, owner.spaceId, {
        id,
        accountId: account.id,
        source: "csv",
        fileSha256: "a".repeat(64),
        filePath: `${owner.spaceId}/imports/${id}.csv`,
        signage: "outflow_negative",
        mapping: { preset: "previous" },
      });
      expect(batch?.status).toBe("pending");
      const mapping = {
        date: "Booked",
        description: "Memo",
        amount: "Total (EUR)",
        currency_code: "EUR",
        header_line: 2,
        date_format: "ymd",
        decimal_separator: "point",
        delimiter: "comma",
        encoding: "utf-8",
      };
      const signage = "outflow_positive";
      await inRole(tx, { role: "authenticated", userId: other.userId }, async (foreign) => {
        expect(await storeImportMapping(foreign, owner.spaceId, id, mapping, signage)).toBeNull();
        expect(await getImportBatchById(foreign, owner.spaceId, id)).toBeNull();
      });
      expect(await storeImportMapping(tx, other.spaceId, id, mapping, signage)).toBeNull();
      expect(await storeImportMapping(tx, owner.spaceId, id, mapping, signage)).toEqual({
        mapping,
        signage,
      });
      const saved = await getImportBatchById(tx, owner.spaceId, id);
      expect(saved?.mapping).toEqual(mapping);
      expect(saved?.signage).toBe(signage);
      expect(
        await storeImportMapping(tx, owner.spaceId, crypto.randomUUID(), mapping, signage),
      ).toBeNull();
      const replacement = { preset: "replacement" };
      for (const patch of [
        { status: "running" },
        { status: "completed" },
        { status: "failed" },
        { status: "pending", undoneAt: "2026-01-02T12:00:00Z" },
        { undoneAt: null, filePath: null },
      ] as const) {
        expect(await updateImportBatch(tx, owner.spaceId, id, patch)).not.toBeNull();
        expect(
          await storeImportMapping(tx, owner.spaceId, id, replacement, "outflow_negative"),
        ).toBeNull();
        expect(await getImportBatchById(tx, owner.spaceId, id)).toMatchObject({ mapping, signage });
      }
      const ofx = await createImportBatch(tx, owner.spaceId, {
        accountId: account.id,
        source: "ofx",
        fileSha256: "b".repeat(64),
        filePath: owner.spaceId + "/imports/sample.ofx",
        signage: "outflow_negative",
      });
      if (!ofx) throw Error("Expected an OFX batch");
      expect(await storeImportMapping(tx, owner.spaceId, ofx.id, mapping, signage)).toBeNull();
    });
  } finally {
    await helper.close();
  }
});

test("invalid mapping writes fail before SQL", async () => {
  const helper = await openOwnerTestDb();
  try {
    const spaceId = crypto.randomUUID();
    const id = crypto.randomUUID();
    const mapping = { date: "Booked" };
    const signage = "outflow_negative";
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    const { statements } = await helper.countStatements(async () => {
      await expect(
        storeImportMapping(helper.db, "bad", id, mapping, signage),
      ).rejects.toMatchObject({
        name: "ImportBatchesQueryError",
        code: "invalid_space_id",
      });
      await expect(
        storeImportMapping(helper.db, spaceId, "bad", mapping, signage),
      ).rejects.toMatchObject({
        name: "ImportBatchesQueryError",
        code: "invalid_import_batch_id",
      });
      const invalid = { name: "ImportBatchesQueryError", code: "invalid_input" };
      await expect(
        Reflect.apply(storeImportMapping, undefined, [helper.db, spaceId, id, mapping, "bad"]),
      ).rejects.toMatchObject(invalid);
      for (const value of [
        [],
        "x",
        42,
        true,
        null,
        {},
        { toJSON: () => "x" },
        circular,
        { nested: [Number.NaN] },
        { bad: "\0" },
        { bad: "\ud800" },
      ]) {
        await expect(
          Reflect.apply(storeImportMapping, undefined, [helper.db, spaceId, id, value, signage]),
        ).rejects.toMatchObject(invalid);
      }
    });
    expect(statements).toBe(0);
  } finally {
    await helper.close();
  }
});

test("[control:B11-START] the first start alone stamps the batch and failure preserves that time", async () => {
  const helper = await openRoleTestDb();
  try {
    const { owner } = await helper.seededPersonas();
    await helper.withRolledBackRole({ role: "sumdoor_service" }, async (tx) => {
      const { account } = await createAccount(tx, owner.spaceId, {
        name: "CSV start",
        kind: "checking",
        classification: "asset",
        currency: "EUR",
        manual: false,
      });
      const id = crypto.randomUUID();
      await createImportBatch(tx, owner.spaceId, {
        accountId: account.id,
        id,
        filePath: owner.spaceId + "/imports/" + id + ".csv",
        source: "csv",
        fileSha256: "e".repeat(64),
        signage: "outflow_positive",
      });
      expect((await lockImport(tx, id))?.status).toBe("pending");
      const started = await startImport(tx, id);
      expect(started?.startedAt).toBeString();
      expect(await startImport(tx, id)).toBeUndefined();
      await failImport(tx, id);
      expect(await startImport(tx, id)).toBeUndefined();
      expect(await lockImport(tx, id)).toMatchObject({
        status: "failed",
        rowCount: 0,
        startedAt: started?.startedAt,
      });
    });
  } finally {
    await helper.close();
  }
});
