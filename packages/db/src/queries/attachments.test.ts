import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { eq } from "drizzle-orm";

import * as dbRoot from "../index";
import { attachments, transactions } from "../schema";
import { openRoleTestDb, type RoleTestDb, type SeededPersonas } from "../test/roles";
import { createAccount } from "./accounts";
import {
  createAttachment,
  deleteAttachment,
  getAttachmentById,
  listAttachmentsByTransaction,
} from "./attachments";
import type { Db } from "./db";

const REPO_ROOT = resolve(import.meta.dir, "../../../..");
const API_SRC_DIR = join(REPO_ROOT, "apps/api/src");
const ATTACHMENTS_QUERY_FILE = join(import.meta.dir, "attachments.ts");

let helper: RoleTestDb;
let personas: SeededPersonas;

beforeAll(async () => {
  helper = await openRoleTestDb();
  personas = await helper.seededPersonas();
});

afterAll(async () => {
  await helper?.close();
});

async function seedTransaction(
  tx: Db,
  spaceId: string,
  extra: Partial<typeof transactions.$inferInsert> = {},
): Promise<string> {
  const { account } = await createAccount(tx, spaceId, {
    name: "Attachment Acc",
    kind: "checking",
    classification: "asset",
    currency: "GBP",
    manual: true,
  });
  const [txn] = await tx
    .insert(transactions)
    .values({
      spaceId,
      accountId: account.id,
      bookedDate: "2026-04-14",
      amountMinor: -1_999,
      currency: "GBP",
      status: "posted",
      rawDescription: "ATTACH TXN",
      manual: true,
      ...extra,
    })
    .returning({ id: transactions.id });
  if (txn === undefined) throw new Error("expected seeded transaction");
  return txn.id;
}

describe("packages/db/src/queries/attachments.ts", () => {
  test("[control:B07-S6-ATTACHMENTS-CRUD] creates, lists, gets, and deletes Attachments under authenticated role", async () => {
    await helper.withRolledBackRole(
      { role: "authenticated", userId: personas.owner.userId },
      async (tx) => {
        const txnId = await seedTransaction(tx, personas.owner.spaceId);
        const otherTxnId = await seedTransaction(tx, personas.owner.spaceId);
        const callerId = "55555555-5555-4555-8555-555555555555";

        const createdRes = await createAttachment(tx, personas.owner.spaceId, {
          id: callerId,
          transactionId: txnId,
          path: `${personas.owner.spaceId}/attachments/${callerId}.pdf`,
          kind: "receipt",
          extracted: { merchant: "Waitrose", ref: "1968" },
          lineItems: [{ description: "Coffee", qty: 1 }],
        });
        const created = createdRes?.attachment;
        expect(created?.id).toBe(callerId);
        expect(created?.kind).toBe("receipt");
        expect(created?.extracted).toEqual({ merchant: "Waitrose", ref: "1968" });
        expect(created?.lineItems).toEqual([{ description: "Coffee", qty: 1 }]);
        expect(createdRes?.events).toEqual([
          {
            event: "transaction.updated",
            keyParts: [txnId],
            payload: {
              transactionId: txnId,
              diff: [
                {
                  field: "attachments",
                  old: null,
                  new: {
                    id: callerId,
                    path: `${personas.owner.spaceId}/attachments/${callerId}.pdf`,
                    kind: "receipt",
                  },
                },
              ],
              lockedFields: [],
            },
            undo: {
              op: "transaction.revert",
              transactionId: txnId,
              attachments: {
                door: "transactions_detach",
                remove: [
                  {
                    id: callerId,
                    path: `${personas.owner.spaceId}/attachments/${callerId}.pdf`,
                    kind: "receipt",
                  },
                ],
              },
            },
          },
        ]);

        const lowerCallerId = "44444444-4444-4444-8444-444444444444";
        const secondRes = await createAttachment(tx, personas.owner.spaceId, {
          id: lowerCallerId,
          transactionId: txnId,
          path: `${personas.owner.spaceId}/attachments/inv.png`,
          kind: "invoice",
        });
        const second = secondRes?.attachment;
        expect(second?.extracted).toBeNull();
        expect(second?.lineItems).toBeNull();
        expect(secondRes?.events).toHaveLength(1);

        const listed = await listAttachmentsByTransaction(tx, personas.owner.spaceId, txnId);
        expect(listed.map((row) => row.id)).toEqual([lowerCallerId, callerId]);
        expect((await getAttachmentById(tx, personas.owner.spaceId, callerId))?.id).toBe(callerId);

        expect(
          await deleteAttachment(tx, personas.owner.spaceId, callerId, {
            transactionId: otherTxnId,
          }),
        ).toBeNull();
        expect(await getAttachmentById(tx, personas.owner.spaceId, callerId)).not.toBeNull();

        const deletedRes = await deleteAttachment(tx, personas.owner.spaceId, callerId, {
          transactionId: txnId,
        });
        expect(deletedRes?.attachment.id).toBe(callerId);
        expect(deletedRes?.events).toEqual([
          {
            event: "transaction.updated",
            keyParts: [txnId],
            payload: {
              transactionId: txnId,
              diff: [
                {
                  field: "attachments",
                  old: {
                    id: callerId,
                    path: `${personas.owner.spaceId}/attachments/${callerId}.pdf`,
                    kind: "receipt",
                  },
                  new: null,
                },
              ],
              lockedFields: [],
            },
            undo: null,
          },
        ]);
        expect(await getAttachmentById(tx, personas.owner.spaceId, callerId)).toBeNull();

        await expect(
          createAttachment(tx, personas.owner.spaceId, {
            transactionId: txnId,
            path: "   ",
            kind: "receipt",
          }),
        ).rejects.toMatchObject({ name: "AttachmentsQueryError", code: "invalid_input" });
        await expect(
          createAttachment(tx, personas.owner.spaceId, {
            transactionId: txnId,
            path: "vault/bad\uD800path.pdf",
            kind: "receipt",
          }),
        ).rejects.toMatchObject({ name: "AttachmentsQueryError", code: "invalid_input" });
        await expect(
          createAttachment(tx, personas.owner.spaceId, {
            transactionId: txnId,
            path: "vault/bad\u0000path.pdf",
            kind: "receipt",
          }),
        ).rejects.toMatchObject({ name: "AttachmentsQueryError", code: "invalid_input" });

        await expect(
          createAttachment(tx, personas.owner.spaceId, {
            transactionId: txnId,
            path: `${personas.owner.spaceId}/attachments/bad-nan.pdf`,
            kind: "receipt",
            extracted: { total: Number.NaN },
          }),
        ).rejects.toMatchObject({ name: "AttachmentsQueryError", code: "invalid_input" });

        await expect(
          createAttachment(tx, personas.owner.spaceId, {
            transactionId: txnId,
            path: `${personas.owner.spaceId}/attachments/bad-nul.pdf`,
            kind: "receipt",
            lineItems: [{ note: "bad\u0000nul" }],
          }),
        ).rejects.toMatchObject({ name: "AttachmentsQueryError", code: "invalid_input" });

        await expect(
          createAttachment(tx, personas.owner.spaceId, {
            transactionId: txnId,
            path: `${personas.owner.spaceId}/attachments/bad-date.pdf`,
            kind: "receipt",
            extracted: new Date(),
          }),
        ).rejects.toMatchObject({ name: "AttachmentsQueryError", code: "invalid_input" });

        const circular: Record<string, unknown> = {};
        circular.self = circular;
        await expect(
          createAttachment(tx, personas.owner.spaceId, {
            transactionId: txnId,
            path: `${personas.owner.spaceId}/attachments/bad-cycle.pdf`,
            kind: "receipt",
            extracted: circular,
          }),
        ).rejects.toMatchObject({ name: "AttachmentsQueryError", code: "invalid_input" });

        const sparse: unknown[] = ["ok"];
        sparse.length = 2;
        await expect(
          createAttachment(tx, personas.owner.spaceId, {
            transactionId: txnId,
            path: `${personas.owner.spaceId}/attachments/bad-sparse.pdf`,
            kind: "receipt",
            lineItems: sparse,
          }),
        ).rejects.toMatchObject({ name: "AttachmentsQueryError", code: "invalid_input" });

        await expect(
          createAttachment(tx, personas.owner.spaceId, {
            transactionId: txnId,
            path: `${personas.owner.spaceId}/attachments/bad-arr-tojson.pdf`,
            kind: "receipt",
            lineItems: Object.assign([1], { toJSON: () => Number.NaN }),
          }),
        ).rejects.toMatchObject({ name: "AttachmentsQueryError", code: "invalid_input" });

        await expect(
          createAttachment(tx, personas.owner.spaceId, {
            transactionId: txnId,
            path: `${personas.owner.spaceId}/attachments/bad-arr-extra.pdf`,
            kind: "receipt",
            lineItems: Object.assign([1], { extra: "nope" }),
          }),
        ).rejects.toMatchObject({ name: "AttachmentsQueryError", code: "invalid_input" });

        await expect(
          createAttachment(tx, personas.owner.spaceId, {
            transactionId: txnId,
            path: `${personas.owner.spaceId}/attachments/bad-surrogate.pdf`,
            kind: "receipt",
            extracted: { note: "bad\uD800surrogate" },
          }),
        ).rejects.toMatchObject({ name: "AttachmentsQueryError", code: "invalid_input" });

        await expect(
          createAttachment(tx, personas.owner.spaceId, {
            transactionId: txnId,
            path: `${personas.owner.spaceId}/attachments/bad-key-nul.pdf`,
            kind: "receipt",
            extracted: { "bad\u0000key": 1 },
          }),
        ).rejects.toMatchObject({ name: "AttachmentsQueryError", code: "invalid_input" });

        await expect(
          createAttachment(tx, personas.owner.spaceId, {
            transactionId: txnId,
            path: `${personas.owner.spaceId}/attachments/bad-sym.pdf`,
            kind: "receipt",
            extracted: { [Symbol("x")]: 1 },
          }),
        ).rejects.toMatchObject({ name: "AttachmentsQueryError", code: "invalid_input" });

        const sharedNode = { item: "shared" };
        const withSharedRef = await createAttachment(tx, personas.owner.spaceId, {
          transactionId: txnId,
          path: `${personas.owner.spaceId}/attachments/shared-ref.pdf`,
          kind: "receipt",
          extracted: { first: sharedNode, second: sharedNode },
        });
        expect(withSharedRef?.attachment.extracted).toEqual({
          first: { item: "shared" },
          second: { item: "shared" },
        });
      },
    );
  });

  test("[control:B07-S6-ATTACHMENTS-ISOLATION] enforces Space isolation and hiding rule under BYPASSRLS beside positive controls", async () => {
    await helper.withRolledBackRole({ role: "sumdoor_service" }, async (tx) => {
      const ownerTxnId = await seedTransaction(tx, personas.owner.spaceId);
      const otherTxnId = await seedTransaction(tx, personas.other.spaceId);
      const hiddenTxnId = await seedTransaction(tx, personas.owner.spaceId, {
        removedAt: "2026-04-15T00:00:00Z",
      });

      const ownerAttRes = await createAttachment(tx, personas.owner.spaceId, {
        transactionId: ownerTxnId,
        path: `${personas.owner.spaceId}/attachments/a.pdf`,
        kind: "statement",
      });
      const otherAttRes = await createAttachment(tx, personas.other.spaceId, {
        transactionId: otherTxnId,
        path: `${personas.other.spaceId}/attachments/b.pdf`,
        kind: "receipt",
      });
      if (!ownerAttRes || !otherAttRes) throw new Error("expected attachments");
      const ownerAtt = ownerAttRes.attachment;
      const otherAtt = otherAttRes.attachment;

      expect(
        (await listAttachmentsByTransaction(tx, personas.owner.spaceId, ownerTxnId)).map(
          (r) => r.id,
        ),
      ).toEqual([ownerAtt.id]);
      expect(await listAttachmentsByTransaction(tx, personas.other.spaceId, ownerTxnId)).toEqual(
        [],
      );
      expect(await getAttachmentById(tx, personas.other.spaceId, ownerAtt.id)).toBeNull();
      expect((await getAttachmentById(tx, personas.other.spaceId, otherAtt.id))?.id).toBe(
        otherAtt.id,
      );

      expect(
        await createAttachment(tx, personas.other.spaceId, {
          transactionId: ownerTxnId,
          path: `${personas.other.spaceId}/attachments/cross.pdf`,
          kind: "receipt",
        }),
      ).toBeNull();
      expect(await deleteAttachment(tx, personas.other.spaceId, ownerAtt.id)).toBeNull();
      expect((await getAttachmentById(tx, personas.owner.spaceId, ownerAtt.id))?.id).toBe(
        ownerAtt.id,
      );

      expect(
        await createAttachment(tx, personas.owner.spaceId, {
          transactionId: hiddenTxnId,
          path: `${personas.owner.spaceId}/attachments/hidden.pdf`,
          kind: "receipt",
        }),
      ).toBeNull();

      await tx
        .update(transactions)
        .set({ removedAt: "2026-04-16T00:00:00Z" })
        .where(eq(transactions.id, ownerTxnId));
      expect(await listAttachmentsByTransaction(tx, personas.owner.spaceId, ownerTxnId)).toEqual(
        [],
      );
      expect(await getAttachmentById(tx, personas.owner.spaceId, ownerAtt.id)).toBeNull();
      expect(await deleteAttachment(tx, personas.owner.spaceId, ownerAtt.id)).toBeNull();
      await tx.update(transactions).set({ removedAt: null }).where(eq(transactions.id, ownerTxnId));
      expect((await getAttachmentById(tx, personas.owner.spaceId, ownerAtt.id))?.id).toBe(
        ownerAtt.id,
      );
      expect((await deleteAttachment(tx, personas.owner.spaceId, ownerAtt.id))?.attachment.id).toBe(
        ownerAtt.id,
      );
      expect(await getAttachmentById(tx, personas.owner.spaceId, ownerAtt.id)).toBeNull();

      const dupTxnId = await seedTransaction(tx, personas.owner.spaceId);
      const canonTxnId = await seedTransaction(tx, personas.owner.spaceId);
      const movedAttRes = await createAttachment(tx, personas.owner.spaceId, {
        transactionId: dupTxnId,
        path: `${personas.owner.spaceId}/attachments/race-move.pdf`,
        kind: "receipt",
      });
      if (!movedAttRes) throw new Error("expected moved attachment");
      const movedAtt = movedAttRes.attachment;

      let mergeTriggered = false;
      const wrapFirstSelect = <T extends object>(node: T, realInner: Db): T =>
        new Proxy(node, {
          get(bTarget, bProp, bReceiver) {
            if (bProp === "then" && !mergeTriggered) {
              const origThen = Reflect.get(bTarget, "then", bTarget);
              if (typeof origThen === "function") {
                return (
                  onFulfilled: (v: unknown) => unknown,
                  onRejected?: (e: unknown) => unknown,
                ) =>
                  Reflect.apply(origThen, bTarget, [
                    async (rows: unknown) => {
                      if (!mergeTriggered) {
                        mergeTriggered = true;
                        await realInner
                          .update(attachments)
                          .set({ transactionId: canonTxnId })
                          .where(eq(attachments.id, movedAtt.id));
                        await realInner
                          .update(transactions)
                          .set({ mergedIntoId: canonTxnId })
                          .where(eq(transactions.id, dupTxnId));
                      }
                      return onFulfilled(rows);
                    },
                    onRejected,
                  ]);
              }
            }
            const value = Reflect.get(bTarget, bProp, bReceiver);
            if (typeof value === "function" && !mergeTriggered) {
              return (...args: unknown[]) => {
                const next: unknown = Reflect.apply(value, bTarget, args);
                return typeof next === "object" && next !== null
                  ? wrapFirstSelect(next, realInner)
                  : next;
              };
            }
            return value;
          },
        });

      const raceDb = new Proxy(tx, {
        get(target, prop, receiver) {
          if (prop === "transaction") {
            return async (cb: (innerTx: Db) => Promise<unknown>) =>
              target.transaction(async (realInner) => {
                const wrappedInner = new Proxy(realInner, {
                  get(innerTarget, innerProp, innerReceiver) {
                    if (innerProp === "select" && !mergeTriggered) {
                      return (...args: Parameters<Db["select"]>) =>
                        wrapFirstSelect(innerTarget.select(...args), realInner);
                    }
                    return Reflect.get(innerTarget, innerProp, innerReceiver);
                  },
                });
                return cb(wrappedInner);
              });
          }
          return Reflect.get(target, prop, receiver);
        },
      });

      const deletedAfterMove = await deleteAttachment(raceDb, personas.owner.spaceId, movedAtt.id);
      expect(mergeTriggered).toBe(true);
      expect(deletedAfterMove?.attachment.id).toBe(movedAtt.id);
      expect(deletedAfterMove?.attachment.transactionId).toBe(canonTxnId);
      expect(deletedAfterMove?.events).toEqual([
        {
          event: "transaction.updated",
          keyParts: [canonTxnId],
          payload: {
            transactionId: canonTxnId,
            diff: [
              {
                field: "attachments",
                old: {
                  id: movedAtt.id,
                  path: `${personas.owner.spaceId}/attachments/race-move.pdf`,
                  kind: "receipt",
                },
                new: null,
              },
            ],
            lockedFields: [],
          },
          undo: null,
        },
      ]);
      expect(await getAttachmentById(tx, personas.owner.spaceId, movedAtt.id)).toBeNull();
    });
  });

  test("resolves via @sumdoor/db/queries/attachments from apps/api with no root export, client import, or relations()", () => {
    const resolved = Bun.resolveSync("@sumdoor/db/queries/attachments", API_SRC_DIR);
    expect(resolved).toBe(ATTACHMENTS_QUERY_FILE);
    expect("createAttachment" in dbRoot).toBe(false);

    const source = readFileSync(ATTACHMENTS_QUERY_FILE, "utf8");
    expect(source).not.toContain("../client");
    expect(source).not.toContain("process.env");
    expect(source).not.toContain("relations(");
    expect(source).not.toContain("with:");
  });
});
