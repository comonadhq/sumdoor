import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

import * as dbRoot from "../index";
import { openRoleTestDb, type RoleTestDb, type SeededPersonas } from "../test/roles";
import { createAccount } from "./accounts";
import * as importBatchQueries from "./import-batches";
import {
  createImportBatch,
  findCompletedImportBatchBySha256,
  getImportBatchById,
  listImportBatches,
  updateImportBatch,
} from "./import-batches";

const REPO_ROOT = resolve(import.meta.dir, "../../../..");
const API_SRC_DIR = join(REPO_ROOT, "apps/api/src");
const IMPORT_BATCHES_QUERY_FILE = join(import.meta.dir, "import-batches.ts");

const SHA_A = "a".repeat(64);
const SHA_B = "b".repeat(64);

let helper: RoleTestDb;
let personas: SeededPersonas;

beforeAll(async () => {
  helper = await openRoleTestDb();
  personas = await helper.seededPersonas();
});

afterAll(async () => {
  await helper?.close();
});

describe("packages/db/src/queries/import-batches.ts", () => {
  test("[control:B07-S6-IMPORT-BATCHES-CRUD] creates, lists, updates, and deduplicates completed non-undone Import batches under authenticated role with no delete query", async () => {
    await helper.withRolledBackRole(
      { role: "authenticated", userId: personas.owner.userId },
      async (tx) => {
        const { account } = await createAccount(tx, personas.owner.spaceId, {
          name: "CSV Account",
          kind: "checking",
          classification: "asset",
          currency: "GBP",
          manual: false,
        });
        const { account: otherAccount } = await createAccount(tx, personas.owner.spaceId, {
          name: "Second CSV Account",
          kind: "savings",
          classification: "asset",
          currency: "GBP",
          manual: false,
        });

        const callerId = "66666666-6666-4666-8666-666666666666";
        const pendingBatch = await createImportBatch(tx, personas.owner.spaceId, {
          id: callerId,
          accountId: account.id,
          source: "csv",
          filePath: `${personas.owner.spaceId}/imports/${callerId}.csv`,
          fileSha256: SHA_A,
          mapping: { date: "Date", amount: "Amount", description: "Description" },
          signage: "outflow_negative",
        });
        expect(pendingBatch?.id).toBe(callerId);
        expect(pendingBatch?.status).toBe("pending");
        expect(pendingBatch?.rowCount).toBe(0);
        expect(pendingBatch?.invalidRows).toEqual([]);
        expect(pendingBatch?.undoneAt).toBeNull();

        expect(
          await findCompletedImportBatchBySha256(tx, personas.owner.spaceId, account.id, SHA_A),
        ).toBeNull();

        const running = await updateImportBatch(tx, personas.owner.spaceId, callerId, {
          status: "running",
          signage: "outflow_positive",
        });
        expect(running?.status).toBe("running");
        if (running === null) throw new Error("expected running import batch");
        expect("events" in running).toBe(false);
        expect(
          await findCompletedImportBatchBySha256(tx, personas.owner.spaceId, account.id, SHA_A),
        ).toBeNull();

        const completed = await updateImportBatch(tx, personas.owner.spaceId, callerId, {
          status: "completed",
          rowCount: 120,
          invalidRows: [{ line: 4, reason: "date_unreadable" }],
          supersededFromDate: "2026-04-01",
          filePath: null,
        });
        expect(completed?.status).toBe("completed");
        expect(completed?.rowCount).toBe(120);
        expect(completed?.invalidRows).toEqual([{ line: 4, reason: "date_unreadable" }]);
        expect(completed?.supersededFromDate).toBe("2026-04-01");
        expect(completed?.filePath).toBeNull();

        expect(
          (await findCompletedImportBatchBySha256(tx, personas.owner.spaceId, account.id, SHA_A))
            ?.id,
        ).toBe(callerId);
        expect(
          await findCompletedImportBatchBySha256(tx, personas.owner.spaceId, account.id, SHA_B),
        ).toBeNull();
        expect(
          await findCompletedImportBatchBySha256(
            tx,
            personas.owner.spaceId,
            otherAccount.id,
            SHA_A,
          ),
        ).toBeNull();

        const undone = await updateImportBatch(tx, personas.owner.spaceId, callerId, {
          undoneAt: "2026-04-15T10:30:00.123Z",
        });
        expect(typeof undone?.undoneAt).toBe("string");
        if (undone === null || undone.undoneAt === null) {
          throw new Error("expected undoneAt timestamp");
        }
        expect(
          await findCompletedImportBatchBySha256(tx, personas.owner.spaceId, account.id, SHA_A),
        ).toBeNull();

        const roundTripped = await updateImportBatch(tx, personas.owner.spaceId, callerId, {
          undoneAt: undone.undoneAt,
        });
        expect(roundTripped?.undoneAt).toBe(undone.undoneAt);

        const maxOffsetPos = await updateImportBatch(tx, personas.owner.spaceId, callerId, {
          undoneAt: "2026-04-15T10:30:00+15:00",
        });
        expect(typeof maxOffsetPos?.undoneAt).toBe("string");
        const maxOffsetNeg = await updateImportBatch(tx, personas.owner.spaceId, callerId, {
          undoneAt: "2026-04-15T10:30:00-15:59",
        });
        expect(typeof maxOffsetNeg?.undoneAt).toBe("string");

        await expect(
          updateImportBatch(tx, personas.owner.spaceId, callerId, {
            undoneAt: "2026-04-15T10:30:00+16:00",
          }),
        ).rejects.toMatchObject({ name: "ImportBatchesQueryError", code: "invalid_patch" });

        const failedId = "77777777-7777-4777-8777-777777777777";
        const failedBatch = await createImportBatch(tx, personas.owner.spaceId, {
          id: failedId,
          accountId: account.id,
          source: "csv",
          fileSha256: SHA_B,
          signage: "outflow_negative",
          status: "failed",
        });
        expect(
          await findCompletedImportBatchBySha256(tx, personas.owner.spaceId, account.id, SHA_B),
        ).toBeNull();

        const otherAccountBatch = await createImportBatch(tx, personas.owner.spaceId, {
          accountId: otherAccount.id,
          source: "csv",
          fileSha256: SHA_B,
          signage: "outflow_negative",
          status: "failed",
        });
        expect(otherAccountBatch).not.toBeNull();

        const listedAll = await listImportBatches(tx, personas.owner.spaceId, {
          accountId: account.id,
        });
        expect(listedAll.map((row) => row.id)).toEqual([failedId, callerId]);
        expect(listedAll.some((row) => row.id === otherAccountBatch?.id)).toBe(false);
        const listedFailed = await listImportBatches(tx, personas.owner.spaceId, {
          accountId: account.id,
          status: "failed",
        });
        expect(listedFailed.map((row) => row.id)).toEqual([failedBatch?.id ?? ""]);

        await expect(
          updateImportBatch(
            tx,
            personas.owner.spaceId,
            callerId,
            Object.assign({ rowCount: 1 }, { fileSha256: SHA_B }),
          ),
        ).rejects.toMatchObject({ name: "ImportBatchesQueryError", code: "invalid_patch" });

        await expect(
          createImportBatch(tx, personas.owner.spaceId, {
            accountId: account.id,
            source: "csv",
            fileSha256: "not-sha256",
            signage: "outflow_negative",
          }),
        ).rejects.toMatchObject({ name: "ImportBatchesQueryError", code: "invalid_input" });

        await expect(
          updateImportBatch(tx, personas.owner.spaceId, callerId, { rowCount: -1 }),
        ).rejects.toMatchObject({ name: "ImportBatchesQueryError", code: "invalid_patch" });

        await expect(
          updateImportBatch(tx, personas.owner.spaceId, callerId, {}),
        ).rejects.toMatchObject({ name: "ImportBatchesQueryError", code: "invalid_patch" });

        await expect(
          updateImportBatch(tx, personas.owner.spaceId, callerId, {
            mapping: { a: Number.NaN },
          }),
        ).rejects.toMatchObject({ name: "ImportBatchesQueryError", code: "invalid_patch" });

        await expect(
          updateImportBatch(tx, personas.owner.spaceId, callerId, {
            mapping: { a: "bad\u0000nul" },
          }),
        ).rejects.toMatchObject({ name: "ImportBatchesQueryError", code: "invalid_patch" });

        await expect(
          updateImportBatch(tx, personas.owner.spaceId, callerId, {
            mapping: { nested: new Date() },
          }),
        ).rejects.toMatchObject({ name: "ImportBatchesQueryError", code: "invalid_patch" });

        await expect(
          updateImportBatch(tx, personas.owner.spaceId, callerId, {
            mapping: { toJSON: () => "custom" },
          }),
        ).rejects.toMatchObject({ name: "ImportBatchesQueryError", code: "invalid_patch" });

        await expect(
          updateImportBatch(tx, personas.owner.spaceId, callerId, {
            invalidRows: [{ line: Number.POSITIVE_INFINITY, reason: "bad" }],
          }),
        ).rejects.toMatchObject({ name: "ImportBatchesQueryError", code: "invalid_patch" });

        await expect(
          updateImportBatch(tx, personas.owner.spaceId, callerId, {
            invalidRows: Object.assign([], { toJSON: () => ({ notAnArray: true }) }),
          }),
        ).rejects.toMatchObject({ name: "ImportBatchesQueryError", code: "invalid_patch" });

        await expect(
          updateImportBatch(tx, personas.owner.spaceId, callerId, {
            invalidRows: Object.assign([1], { extra: "bad" }),
          }),
        ).rejects.toMatchObject({ name: "ImportBatchesQueryError", code: "invalid_patch" });

        await expect(
          updateImportBatch(tx, personas.owner.spaceId, callerId, {
            mapping: { note: "bad\uD800surrogate" },
          }),
        ).rejects.toMatchObject({ name: "ImportBatchesQueryError", code: "invalid_patch" });

        await expect(
          createImportBatch(tx, personas.owner.spaceId, {
            accountId: account.id,
            source: "csv",
            fileSha256: SHA_A,
            signage: "outflow_negative",
            mapping: { bad: Number.NaN },
          }),
        ).rejects.toMatchObject({ name: "ImportBatchesQueryError", code: "invalid_input" });

        const exportNames = Object.keys(importBatchQueries);
        expect(exportNames.some((name) => name.toLowerCase().includes("delete"))).toBe(false);
      },
    );
  });

  test("[control:B07-S6-IMPORT-BATCHES-ISOLATION] enforces Space isolation on every read and write under BYPASSRLS beside positive controls", async () => {
    await helper.withRolledBackRole({ role: "sumdoor_service" }, async (tx) => {
      const { account: ownerAcc } = await createAccount(tx, personas.owner.spaceId, {
        name: "Owner Batch Acc",
        kind: "checking",
        classification: "asset",
        currency: "GBP",
      });
      const { account: otherAcc } = await createAccount(tx, personas.other.spaceId, {
        name: "Other Batch Acc",
        kind: "checking",
        classification: "asset",
        currency: "GBP",
      });

      const ownerBatch = await createImportBatch(tx, personas.owner.spaceId, {
        accountId: ownerAcc.id,
        source: "csv",
        fileSha256: SHA_A,
        signage: "outflow_negative",
        status: "completed",
      });
      const otherBatch = await createImportBatch(tx, personas.other.spaceId, {
        accountId: otherAcc.id,
        source: "csv",
        fileSha256: SHA_B,
        signage: "outflow_negative",
        status: "completed",
      });
      if (!ownerBatch || !otherBatch) throw new Error("expected batches");
      expect("events" in ownerBatch).toBe(false);

      const ownerList = await listImportBatches(tx, personas.owner.spaceId);
      const otherList = await listImportBatches(tx, personas.other.spaceId);
      expect(ownerList.some((row) => row.id === ownerBatch.id)).toBe(true);
      expect(ownerList.some((row) => row.id === otherBatch.id)).toBe(false);
      expect(otherList.some((row) => row.id === otherBatch.id)).toBe(true);
      expect(otherList.some((row) => row.id === ownerBatch.id)).toBe(false);

      expect((await getImportBatchById(tx, personas.owner.spaceId, ownerBatch.id))?.id).toBe(
        ownerBatch.id,
      );
      expect(await getImportBatchById(tx, personas.other.spaceId, ownerBatch.id)).toBeNull();

      expect(
        (await findCompletedImportBatchBySha256(tx, personas.owner.spaceId, ownerAcc.id, SHA_A))
          ?.id,
      ).toBe(ownerBatch.id);
      expect(
        await findCompletedImportBatchBySha256(tx, personas.other.spaceId, ownerAcc.id, SHA_A),
      ).toBeNull();

      expect(
        await createImportBatch(tx, personas.other.spaceId, {
          accountId: ownerAcc.id,
          source: "csv",
          fileSha256: SHA_B,
          signage: "outflow_negative",
        }),
      ).toBeNull();
      expect(
        await updateImportBatch(tx, personas.other.spaceId, ownerBatch.id, { status: "failed" }),
      ).toBeNull();
      expect((await getImportBatchById(tx, personas.owner.spaceId, ownerBatch.id))?.status).toBe(
        "completed",
      );
    });
  });

  test("resolves via @sumdoor/db/queries/import-batches from apps/api with no root export, client import, or relations()", () => {
    const resolved = Bun.resolveSync("@sumdoor/db/queries/import-batches", API_SRC_DIR);
    expect(resolved).toBe(IMPORT_BATCHES_QUERY_FILE);
    expect("listImportBatches" in dbRoot).toBe(false);

    const source = readFileSync(IMPORT_BATCHES_QUERY_FILE, "utf8");
    expect(source).not.toContain("../client");
    expect(source).not.toContain("process.env");
    expect(source).not.toContain("relations(");
    expect(source).not.toContain("with:");
  });
});
