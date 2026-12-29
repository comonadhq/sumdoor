import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";

import { createAccount, getAccountById, updateAccount } from "@sumdoor/db/queries/accounts";
import { createAttachment, deleteAttachment } from "@sumdoor/db/queries/attachments";
import { type DomainEvent, joinTransactionUpdatedEvents } from "@sumdoor/db/queries/events";
import { createImportBatch, updateImportBatch } from "@sumdoor/db/queries/import-batches";
import { listSplitsByTransaction, replaceTransactionSplits } from "@sumdoor/db/queries/splits";
import {
  addTransactionTags,
  findOrCreateTagByName,
  listTagsForTransaction,
  removeTransactionTags,
  setTransactionTags,
} from "@sumdoor/db/queries/tags";
import {
  getTransactionById,
  LOCKABLE_TRANSACTION_COLUMNS,
  updateTransactions,
} from "@sumdoor/db/queries/transactions";
import { createWallet, getWalletById, updateWallet } from "@sumdoor/db/queries/wallets";
import { activities, transactions } from "@sumdoor/db/schema";
import {
  inRole,
  openRoleTestDb,
  type RoleTestDb,
  type SeededPersonas,
} from "@sumdoor/db/test/roles";
import { LANE_A_ACTIVITY_TYPES } from "@sumdoor/db/vocabularies";
import { and, eq, inArray } from "drizzle-orm";

import { emit, registerActivityEvents } from "../notifications/events";
import { defaultActivityRegistry } from "../notifications/registry";
import { LEDGER_LANE_A_EVENT_REGISTRATIONS } from "./events";

const REPO_ROOT = resolve(import.meta.dir, "../../../../..");
const EVENTS_DOC = join(REPO_ROOT, "docs/product/domain/events.md");

let helper: RoleTestDb;
let personas: SeededPersonas;

beforeAll(async () => {
  helper = await openRoleTestDb();
  personas = await helper.seededPersonas();
});

afterAll(async () => {
  await helper?.close();
});

async function countActivitiesForCorrelation(
  tx: Parameters<Parameters<RoleTestDb["withRolledBackTransaction"]>[0]>[0],
  correlationId: string,
): Promise<number> {
  const rows = await tx
    .select({ id: activities.id })
    .from(activities)
    .where(eq(activities.correlationId, correlationId));
  return rows.length;
}

describe("apps/api/src/services/ledger/events.ts", () => {
  test("[control:B07-S7-REGISTRY-CATALOGUE] registers all Lane A Ledger events against LANE_A_ACTIVITY_TYPES and domain/events.md", () => {
    const eventsMarkdown = readFileSync(EVENTS_DOC, "utf8");
    const laneATypes = new Set<string>(LANE_A_ACTIVITY_TYPES);

    const expectedRegistry = [
      {
        event: "account.created",
        type: "account_created",
        includeCorrelationIdInKey: false,
      },
      {
        event: "account.updated",
        type: "account_updated",
        includeCorrelationIdInKey: true,
      },
      {
        event: "wallet.created",
        type: "wallet_created",
        includeCorrelationIdInKey: false,
      },
      {
        event: "wallet.updated",
        type: "wallet_updated",
        includeCorrelationIdInKey: true,
      },
      {
        event: "tag.created",
        type: "tag_created",
        includeCorrelationIdInKey: false,
      },
      {
        event: "transaction.updated",
        type: "transaction_updated",
        includeCorrelationIdInKey: true,
      },
      {
        event: "valuation.anchored",
        type: "valuation_anchored",
        includeCorrelationIdInKey: true,
      },
      {
        event: "balance.snapshotted",
        type: "balances_snapshotted",
        includeCorrelationIdInKey: true,
      },
      {
        event: "transaction.posted",
        type: "transactions_posted",
        includeCorrelationIdInKey: false,
      },
      { event: "transfer.linked", type: "transfer_linked", includeCorrelationIdInKey: false },
      { event: "transfer.suggested", type: "transfer_suggested", includeCorrelationIdInKey: false },
      { event: "transfer.rejected", type: "transfer_rejected", includeCorrelationIdInKey: false },
      { event: "transfer.unlinked", type: "transfer_unlinked", includeCorrelationIdInKey: false },
    ] as const;

    expect(LEDGER_LANE_A_EVENT_REGISTRATIONS.map((entry) => entry.event)).toEqual(
      expectedRegistry.map((entry) => entry.event),
    );

    for (const expected of expectedRegistry) {
      const registered = defaultActivityRegistry.get(expected.event);
      expect(registered).toEqual({
        event: expected.event,
        includeCorrelationIdInKey: expected.includeCorrelationIdInKey,
        activities: [{ type: expected.type, band: "audit", priority: 4 }],
      });
      expect(eventsMarkdown).toContain(`\`${expected.event}\``);
      expect(laneATypes.has(expected.type)).toBe(true);
      expect(eventsMarkdown).toContain(`\`${expected.type}\``);
    }
  });

  test("[control:B08-S5-POSTED-ONCE] a second registration of transaction.posted is refused, and the first one stands", () => {
    const registered = defaultActivityRegistry.get("transaction.posted");
    expect(() =>
      registerActivityEvents(
        ["posted_again"],
        [
          {
            event: "transaction.posted",
            activities: [{ type: "posted_again", band: "audit", priority: 5 }],
          },
        ],
      ),
    ).toThrow('activity registry: event "transaction.posted" is already registered');
    expect(defaultActivityRegistry.get("transaction.posted")).toEqual(registered);
  });

  test("[control:B07-S7-AUDIT-BAND-ALL-MUTATIONS] every S6 mutation returns registered events without writing activities, emits audit rows with exact undo after commit, and exempts import_batches", async () => {
    const correlationPrefix = `b07-s7-all-${crypto.randomUUID()}`;
    const emittedCorrelations: string[] = [];

    await helper.withRolledBackTransaction(async (outer) => {
      const ownerRole = { role: "authenticated" as const, userId: personas.owner.userId };
      const allReturnedEventNames = new Set<string>();
      const countOwnerActivities = async (): Promise<number> =>
        (await inRole(outer, ownerRole, (tx) => tx.select({ id: activities.id }).from(activities)))
          .length;

      const baselineCount = await countOwnerActivities();
      let expectedCount = baselineCount;

      const makeEnvelope = (suffix: string) => {
        const correlationId = `${correlationPrefix}-${suffix}`;
        emittedCorrelations.push(correlationId);
        return {
          spaceId: personas.owner.spaceId,
          actorKind: "user" as const,
          actorId: personas.owner.userId,
          door: "trpc" as const,
          correlationId,
        };
      };

      const walletCreated = await inRole(outer, ownerRole, (tx) =>
        createWallet(tx, personas.owner.spaceId, { name: "Audit Wallet" }),
      );
      expect(walletCreated.events.length).toBe(1);
      expect(walletCreated.events[0]?.undo).toBeNull();
      expect(await countOwnerActivities()).toBe(expectedCount);

      const walletCreateEnv = makeEnvelope("wallet-create");
      await inRole(outer, ownerRole, (tx) => emit(tx, walletCreateEnv, walletCreated.events));
      expectedCount += 1;

      const walletBeforeUpdate = await inRole(outer, ownerRole, (tx) =>
        getWalletById(tx, personas.owner.spaceId, walletCreated.wallet.id),
      );
      if (walletBeforeUpdate === null) throw new Error("expected wallet before update");
      expect(walletBeforeUpdate.name).toBe("Audit Wallet");

      const walletUpdated = await inRole(outer, ownerRole, (tx) =>
        updateWallet(tx, personas.owner.spaceId, walletCreated.wallet.id, {
          name: "Audit Wallet Renamed",
        }),
      );
      if (walletUpdated === null) throw new Error("expected updated wallet");
      expect(walletUpdated.events.length).toBe(1);
      expect(walletUpdated.events[0]?.undo).toEqual({
        op: "wallet.update",
        walletId: walletCreated.wallet.id,
        before: { name: walletBeforeUpdate.name },
        after: { name: "Audit Wallet Renamed" },
      });
      expect(await countOwnerActivities()).toBe(expectedCount);

      const walletUpdateEnv = makeEnvelope("wallet-update");
      await inRole(outer, ownerRole, (tx) => emit(tx, walletUpdateEnv, walletUpdated.events));
      expectedCount += 1;

      const accountCreated = await inRole(outer, ownerRole, (tx) =>
        createAccount(tx, personas.owner.spaceId, {
          walletId: walletCreated.wallet.id,
          name: "Audit Account",
          kind: "checking",
          classification: "asset",
          currency: "GBP",
          manual: true,
        }),
      );
      expect(accountCreated.events.length).toBe(1);
      expect(accountCreated.events[0]?.undo).toBeNull();
      expect(await countOwnerActivities()).toBe(expectedCount);

      const accountCreateEnv = makeEnvelope("account-create");
      await inRole(outer, ownerRole, (tx) => emit(tx, accountCreateEnv, accountCreated.events));
      expectedCount += 1;

      const accountBeforeUpdate = await inRole(outer, ownerRole, (tx) =>
        getAccountById(tx, personas.owner.spaceId, accountCreated.account.id),
      );
      if (accountBeforeUpdate === null) throw new Error("expected account before update");
      expect(accountBeforeUpdate.name).toBe("Audit Account");
      expect(accountBeforeUpdate.kind).toBe("checking");
      expect(accountBeforeUpdate.enabled).toBe(true);

      const accountUpdated = await inRole(outer, ownerRole, (tx) =>
        updateAccount(tx, personas.owner.spaceId, accountCreated.account.id, {
          name: "Audit Account v2",
          kind: "savings",
          enabled: false,
        }),
      );
      if (accountUpdated === null) throw new Error("expected updated account");
      expect(accountUpdated.events.length).toBe(1);
      expect(accountUpdated.events[0]?.undo).toEqual({
        op: "account.update",
        accountId: accountCreated.account.id,
        before: {
          name: accountBeforeUpdate.name,
          kind: accountBeforeUpdate.kind,
          enabled: accountBeforeUpdate.enabled,
        },
        after: {
          name: "Audit Account v2",
          kind: "savings",
          enabled: false,
        },
      });
      expect(await countOwnerActivities()).toBe(expectedCount);

      const accountUpdateEnv = makeEnvelope("account-update");
      await inRole(outer, ownerRole, (tx) => emit(tx, accountUpdateEnv, accountUpdated.events));
      expectedCount += 1;

      const seededTxnId = await inRole(outer, ownerRole, async (tx) => {
        const [row] = await tx
          .insert(transactions)
          .values({
            spaceId: personas.owner.spaceId,
            accountId: accountCreated.account.id,
            bookedDate: "2026-05-01",
            amountMinor: -4_000,
            currency: "GBP",
            status: "posted",
            rawDescription: "AUDIT BAND TXN",
            notes: "initial note",
            manual: true,
          })
          .returning({ id: transactions.id });
        if (row === undefined) throw new Error("expected seeded transaction");
        return row.id;
      });

      const tagA = await inRole(outer, ownerRole, (tx) =>
        findOrCreateTagByName(
          tx,
          personas.owner.spaceId,
          `AuditTagA-${crypto.randomUUID().slice(0, 6)}`,
        ),
      );
      expect(tagA.created).toBe(true);
      expect(tagA.events.length).toBe(1);
      expect(tagA.events[0]?.undo).toBeNull();
      const tagAFound = await inRole(outer, ownerRole, (tx) =>
        findOrCreateTagByName(tx, personas.owner.spaceId, tagA.tag.name),
      );
      expect(tagAFound.created).toBe(false);
      expect(tagAFound.events).toEqual([]);

      const tagB = await inRole(outer, ownerRole, (tx) =>
        findOrCreateTagByName(
          tx,
          personas.owner.spaceId,
          `AuditTagB-${crypto.randomUUID().slice(0, 6)}`,
        ),
      );
      expect(tagB.created).toBe(true);
      expect(tagB.events.length).toBe(1);
      expect(tagB.events[0]?.undo).toBeNull();
      expect(await countOwnerActivities()).toBe(expectedCount);

      const tagCreateEnv = makeEnvelope("tag-create");
      await inRole(outer, ownerRole, (tx) =>
        emit(tx, tagCreateEnv, [...tagA.events, ...tagB.events]),
      );
      expectedCount += 2;

      const txnBeforeUpdate = await inRole(outer, ownerRole, (tx) =>
        getTransactionById(tx, personas.owner.spaceId, seededTxnId),
      );
      if (txnBeforeUpdate === null) throw new Error("expected transaction before update");
      expect(txnBeforeUpdate.displayName).toBeNull();
      expect(txnBeforeUpdate.notes).toBe("initial note");
      expect(txnBeforeUpdate.lockedFields).toEqual([]);

      const txnUpdated = await inRole(outer, ownerRole, (tx) =>
        updateTransactions(tx, personas.owner.spaceId, {
          ids: [seededTxnId],
          actor: "user",
          patch: { notes: "updated note", displayName: "Audit Display" },
        }),
      );
      expect(txnUpdated.events.length).toBe(1);
      expect(txnUpdated.events[0]?.undo).toEqual({
        op: "transaction.revert",
        transactionId: seededTxnId,
        columns: {
          before: {
            display_name: txnBeforeUpdate.displayName,
            notes: txnBeforeUpdate.notes,
            locked_fields: txnBeforeUpdate.lockedFields,
          },
          after: {
            display_name: "Audit Display",
            notes: "updated note",
            locked_fields: ["display_name", "notes"],
          },
        },
      });
      expect(await countOwnerActivities()).toBe(expectedCount);

      const txnUpdateEnv = makeEnvelope("txn-update");
      await inRole(outer, ownerRole, (tx) => emit(tx, txnUpdateEnv, txnUpdated.events));
      expectedCount += 1;

      const splitsBefore = await inRole(outer, ownerRole, (tx) =>
        listSplitsByTransaction(tx, personas.owner.spaceId, seededTxnId),
      );
      const splitsReplaced = await inRole(outer, ownerRole, (tx) =>
        replaceTransactionSplits(tx, personas.owner.spaceId, seededTxnId, [
          {
            amountMinor: -2_500,
            currency: "GBP",
            flowType: "discretionary_irregular",
            note: "part 1",
          },
          {
            amountMinor: -1_500,
            currency: "GBP",
            flowType: "discretionary_irregular",
            note: "part 2",
          },
        ]),
      );
      if (splitsReplaced === null) throw new Error("expected replaced splits");
      expect(splitsReplaced.events.length).toBe(1);
      expect(splitsReplaced.events[0]?.payload.lockedFields).toEqual(["display_name", "notes"]);
      expect(splitsReplaced.events[0]?.undo).toEqual({
        op: "transaction.revert",
        transactionId: seededTxnId,
        splits: {
          before: splitsBefore.map((s) => ({
            id: s.id,
            amountMinor: s.amountMinor,
            currency: s.currency,
            categoryId: s.categoryId,
            flowType: s.flowType,
            note: s.note,
          })),
          after: splitsReplaced.splits.map((s) => ({
            id: s.id,
            amountMinor: s.amountMinor,
            currency: s.currency,
            categoryId: s.categoryId,
            flowType: s.flowType,
            note: s.note,
          })),
        },
      });
      expect(await countOwnerActivities()).toBe(expectedCount);

      const splitsEnv = makeEnvelope("splits-replace");
      await inRole(outer, ownerRole, (tx) => emit(tx, splitsEnv, splitsReplaced.events));
      expectedCount += 1;

      const tagsBeforeSet = await inRole(outer, ownerRole, (tx) =>
        listTagsForTransaction(tx, personas.owner.spaceId, seededTxnId),
      );
      const tagsSet = await inRole(outer, ownerRole, (tx) =>
        setTransactionTags(tx, personas.owner.spaceId, seededTxnId, [tagA.tag.id]),
      );
      if (tagsSet === null) throw new Error("expected set tags");
      expect(tagsSet.events.length).toBe(1);
      expect(tagsSet.events[0]?.payload.lockedFields).toEqual(["display_name", "notes"]);
      expect(tagsSet.events[0]?.undo).toEqual({
        op: "transaction.revert",
        transactionId: seededTxnId,
        tags: {
          op: "set",
          before: tagsBeforeSet.map((t) => t.id),
          after: [tagA.tag.id],
        },
      });
      expect(await countOwnerActivities()).toBe(expectedCount);

      const tagsSetEnv = makeEnvelope("tags-set");
      await inRole(outer, ownerRole, (tx) => emit(tx, tagsSetEnv, tagsSet.events));
      expectedCount += 1;

      const tagsAdded = await inRole(outer, ownerRole, (tx) =>
        addTransactionTags(tx, personas.owner.spaceId, [seededTxnId], [tagB.tag.id]),
      );
      expect(tagsAdded.events.length).toBe(1);
      expect(tagsAdded.events[0]?.payload.lockedFields).toEqual(["display_name", "notes"]);
      expect(tagsAdded.events[0]?.undo).toEqual({
        op: "transaction.revert",
        transactionId: seededTxnId,
        tags: { op: "detach", tagIds: [tagB.tag.id] },
      });
      expect(await countOwnerActivities()).toBe(expectedCount);

      const tagsAddEnv = makeEnvelope("tags-add");
      await inRole(outer, ownerRole, (tx) => emit(tx, tagsAddEnv, tagsAdded.events));
      expectedCount += 1;

      const tagsRemoved = await inRole(outer, ownerRole, (tx) =>
        removeTransactionTags(tx, personas.owner.spaceId, [seededTxnId], [tagA.tag.id]),
      );
      expect(tagsRemoved.events.length).toBe(1);
      expect(tagsRemoved.events[0]?.payload.lockedFields).toEqual(["display_name", "notes"]);
      expect(tagsRemoved.events[0]?.undo).toEqual({
        op: "transaction.revert",
        transactionId: seededTxnId,
        tags: { op: "attach", tagIds: [tagA.tag.id] },
      });
      expect(await countOwnerActivities()).toBe(expectedCount);

      const tagsRemoveEnv = makeEnvelope("tags-remove");
      await inRole(outer, ownerRole, (tx) => emit(tx, tagsRemoveEnv, tagsRemoved.events));
      expectedCount += 1;

      const attCreated = await inRole(outer, ownerRole, (tx) =>
        createAttachment(tx, personas.owner.spaceId, {
          transactionId: seededTxnId,
          path: `${personas.owner.spaceId}/attachments/audit-band.pdf`,
          kind: "receipt",
        }),
      );
      if (attCreated === null) throw new Error("expected created attachment");
      expect(attCreated.events.length).toBe(1);
      expect(attCreated.events[0]?.payload.lockedFields).toEqual(["display_name", "notes"]);
      expect(attCreated.events[0]?.undo).toEqual({
        op: "transaction.revert",
        transactionId: seededTxnId,
        attachments: {
          door: "transactions_detach",
          remove: [
            {
              id: attCreated.attachment.id,
              path: attCreated.attachment.path,
              kind: attCreated.attachment.kind,
            },
          ],
        },
      });
      expect(await countOwnerActivities()).toBe(expectedCount);

      const attCreateEnv = makeEnvelope("att-create");
      await inRole(outer, ownerRole, (tx) => emit(tx, attCreateEnv, attCreated.events));
      expectedCount += 1;

      const attDeleted = await inRole(outer, ownerRole, (tx) =>
        deleteAttachment(tx, personas.owner.spaceId, attCreated.attachment.id, {
          transactionId: seededTxnId,
        }),
      );
      if (attDeleted === null) throw new Error("expected deleted attachment");
      expect(attDeleted.events.length).toBe(1);
      expect(attDeleted.events[0]?.payload.lockedFields).toEqual(["display_name", "notes"]);
      expect(attDeleted.events[0]?.undo).toBeNull();
      expect(await countOwnerActivities()).toBe(expectedCount);

      const attDeleteEnv = makeEnvelope("att-delete");
      await inRole(outer, ownerRole, (tx) => emit(tx, attDeleteEnv, attDeleted.events));
      expectedCount += 1;

      const createdBatch = await inRole(outer, ownerRole, (tx) =>
        createImportBatch(tx, personas.owner.spaceId, {
          accountId: accountCreated.account.id,
          source: "csv",
          fileSha256: "b".repeat(64),
          signage: "outflow_negative",
          status: "pending",
        }),
      );
      if (createdBatch === null) throw new Error("expected created import batch");
      expect("events" in createdBatch).toBe(false);
      const updatedBatch = await inRole(outer, ownerRole, (tx) =>
        updateImportBatch(tx, personas.owner.spaceId, createdBatch.id, {
          status: "completed",
          rowCount: 3,
        }),
      );
      if (updatedBatch === null) throw new Error("expected updated import batch");
      expect("events" in updatedBatch).toBe(false);
      expect(await countOwnerActivities()).toBe(baselineCount + 13);

      const everyEventGroup: readonly (readonly DomainEvent[])[] = [
        walletCreated.events,
        walletUpdated.events,
        accountCreated.events,
        accountUpdated.events,
        tagA.events,
        tagB.events,
        txnUpdated.events,
        splitsReplaced.events,
        tagsSet.events,
        tagsAdded.events,
        tagsRemoved.events,
        attCreated.events,
        attDeleted.events,
      ];
      for (const group of everyEventGroup) {
        for (const ev of group) {
          allReturnedEventNames.add(ev.event);
          expect(defaultActivityRegistry.has(ev.event)).toBe(true);
        }
      }
      expect([...allReturnedEventNames].sort()).toEqual([
        "account.created",
        "account.updated",
        "tag.created",
        "transaction.updated",
        "wallet.created",
        "wallet.updated",
      ]);

      const persistedRows = await inRole(outer, ownerRole, (tx) =>
        tx.select().from(activities).where(inArray(activities.correlationId, emittedCorrelations)),
      );
      expect(persistedRows).toHaveLength(13);
      for (const row of persistedRows) {
        expect(row.band).toBe("audit");
        expect(row.priority).toBe(4);
        expect(row.status).toBeNull();
        expect(row.userId).toBeNull();
        expect(row.actorKind).toBe("user");
        expect(row.actorId).toBe(personas.owner.userId);
        expect(row.door).toBe("trpc");
        expect(emittedCorrelations).toContain(row.correlationId);
      }

      const byCorrAndDedup = new Map(
        persistedRows.map((row) => [`${row.correlationId}\u001f${row.dedupKey}`, row]),
      );

      const expectedPersisted: ReadonlyArray<{
        readonly correlationId: string;
        readonly type: string;
        readonly dedupKey: string;
        readonly event: DomainEvent | undefined;
      }> = [
        {
          correlationId: walletCreateEnv.correlationId,
          type: "wallet_created",
          dedupKey: walletCreated.wallet.id,
          event: walletCreated.events[0],
        },
        {
          correlationId: walletUpdateEnv.correlationId,
          type: "wallet_updated",
          dedupKey: `${walletCreated.wallet.id}:${walletUpdateEnv.correlationId}`,
          event: walletUpdated.events[0],
        },
        {
          correlationId: accountCreateEnv.correlationId,
          type: "account_created",
          dedupKey: accountCreated.account.id,
          event: accountCreated.events[0],
        },
        {
          correlationId: accountUpdateEnv.correlationId,
          type: "account_updated",
          dedupKey: `${accountCreated.account.id}:${accountUpdateEnv.correlationId}`,
          event: accountUpdated.events[0],
        },
        {
          correlationId: tagCreateEnv.correlationId,
          type: "tag_created",
          dedupKey: tagA.tag.id,
          event: tagA.events[0],
        },
        {
          correlationId: tagCreateEnv.correlationId,
          type: "tag_created",
          dedupKey: tagB.tag.id,
          event: tagB.events[0],
        },
        {
          correlationId: txnUpdateEnv.correlationId,
          type: "transaction_updated",
          dedupKey: `${seededTxnId}:${txnUpdateEnv.correlationId}`,
          event: txnUpdated.events[0],
        },
        {
          correlationId: splitsEnv.correlationId,
          type: "transaction_updated",
          dedupKey: `${seededTxnId}:${splitsEnv.correlationId}`,
          event: splitsReplaced.events[0],
        },
        {
          correlationId: tagsSetEnv.correlationId,
          type: "transaction_updated",
          dedupKey: `${seededTxnId}:${tagsSetEnv.correlationId}`,
          event: tagsSet.events[0],
        },
        {
          correlationId: tagsAddEnv.correlationId,
          type: "transaction_updated",
          dedupKey: `${seededTxnId}:${tagsAddEnv.correlationId}`,
          event: tagsAdded.events[0],
        },
        {
          correlationId: tagsRemoveEnv.correlationId,
          type: "transaction_updated",
          dedupKey: `${seededTxnId}:${tagsRemoveEnv.correlationId}`,
          event: tagsRemoved.events[0],
        },
        {
          correlationId: attCreateEnv.correlationId,
          type: "transaction_updated",
          dedupKey: `${seededTxnId}:${attCreateEnv.correlationId}`,
          event: attCreated.events[0],
        },
        {
          correlationId: attDeleteEnv.correlationId,
          type: "transaction_updated",
          dedupKey: `${seededTxnId}:${attDeleteEnv.correlationId}`,
          event: attDeleted.events[0],
        },
      ];

      for (const spec of expectedPersisted) {
        const row = byCorrAndDedup.get(`${spec.correlationId}\u001f${spec.dedupKey}`);
        expect(row).toBeDefined();
        expect(row?.type).toBe(spec.type);
        expect(row?.dedupKey).toBe(spec.dedupKey);
        expect(row?.payload).toEqual(spec.event?.payload);
        expect(row?.undo).toEqual(spec.event?.undo ?? null);
      }
    });

    const leaked = await helper.withRolledBackRole({ role: "sumdoor_service" }, (tx) =>
      tx
        .select({ id: activities.id })
        .from(activities)
        .where(inArray(activities.correlationId, emittedCorrelations)),
    );
    expect(leaked).toEqual([]);
  });

  test("[control:B07-S7-ROLLBACK-ZERO-AUDIT] rolled-back producing transaction leaves zero audit rows while committing command writes one", async () => {
    const abortCorrId = `b07-s7-rollback-abort-${crypto.randomUUID()}`;
    const commitCorrId = `b07-s7-rollback-commit-${crypto.randomUUID()}`;

    await helper.withRolledBackTransaction(async (outer) => {
      const ownerRole = { role: "authenticated" as const, userId: personas.owner.userId };
      const countOwnerActivities = async (): Promise<number> =>
        (await inRole(outer, ownerRole, (tx) => tx.select({ id: activities.id }).from(activities)))
          .length;

      const { account } = await inRole(outer, ownerRole, (tx) =>
        createAccount(tx, personas.owner.spaceId, {
          name: "Before Rollback Name",
          kind: "checking",
          classification: "asset",
          currency: "GBP",
          manual: true,
        }),
      );

      const beforeCount = await countOwnerActivities();
      let collectedOnAbort: readonly DomainEvent[] = [];

      const runRenameCommand = async (
        correlationId: string,
        nextName: string,
        shouldFail: boolean,
      ) => {
        const producedEvents = await inRole(outer, ownerRole, async (tx) => {
          const updated = await updateAccount(tx, personas.owner.spaceId, account.id, {
            name: nextName,
          });
          if (updated === null) throw new Error("expected updated account");
          if (shouldFail) {
            collectedOnAbort = updated.events;
            throw new Error("simulated producing transaction failure");
          }
          return updated.events;
        });

        await inRole(outer, ownerRole, (tx) =>
          emit(
            tx,
            {
              spaceId: personas.owner.spaceId,
              actorKind: "user",
              actorId: personas.owner.userId,
              door: "trpc",
              correlationId,
            },
            producedEvents,
          ),
        );
      };

      await expect(runRenameCommand(abortCorrId, "Aborted Name", true)).rejects.toThrow(
        "simulated producing transaction failure",
      );

      expect(collectedOnAbort).toEqual([
        {
          event: "account.updated",
          keyParts: [account.id],
          payload: { accountId: account.id, fields: ["name"] },
          undo: {
            op: "account.update",
            accountId: account.id,
            before: { name: "Before Rollback Name" },
            after: { name: "Aborted Name" },
          },
        },
      ]);
      const afterAbort = await inRole(outer, ownerRole, (tx) =>
        getAccountById(tx, personas.owner.spaceId, account.id),
      );
      expect(afterAbort?.name).toBe("Before Rollback Name");
      expect(await countOwnerActivities()).toBe(beforeCount);
      expect(
        await inRole(outer, ownerRole, (tx) => countActivitiesForCorrelation(tx, abortCorrId)),
      ).toBe(0);

      await runRenameCommand(commitCorrId, "Committed Name", false);
      const afterCommit = await inRole(outer, ownerRole, (tx) =>
        getAccountById(tx, personas.owner.spaceId, account.id),
      );
      expect(afterCommit?.name).toBe("Committed Name");
      expect(await countOwnerActivities()).toBe(beforeCount + 1);
      expect(
        await inRole(outer, ownerRole, (tx) => countActivitiesForCorrelation(tx, commitCorrId)),
      ).toBe(1);
    });

    const leaked = await helper.withRolledBackRole({ role: "sumdoor_service" }, (tx) =>
      tx
        .select({ id: activities.id })
        .from(activities)
        .where(inArray(activities.correlationId, [abortCorrId, commitCorrId])),
    );
    expect(leaked).toEqual([]);
  });

  test("[control:B07-S7-JOINED-COMMAND] command editing a Transaction column and a Tag joins into one audit row whose undo holds both, and joining with an irreversible delete persists undo null", async () => {
    const corrId = `b07-s7-joined-${crypto.randomUUID()}`;
    const irrevCorrId = `b07-s7-joined-irrev-${crypto.randomUUID()}`;

    await helper.withRolledBackTransaction(async (outer) => {
      const ownerRole = { role: "authenticated" as const, userId: personas.owner.userId };
      const { account } = await inRole(outer, ownerRole, (tx) =>
        createAccount(tx, personas.owner.spaceId, {
          name: "Joined Cmd Account",
          kind: "checking",
          classification: "asset",
          currency: "GBP",
          manual: true,
        }),
      );
      const { tag } = await inRole(outer, ownerRole, (tx) =>
        findOrCreateTagByName(
          tx,
          personas.owner.spaceId,
          `JoinedTag-${crypto.randomUUID().slice(0, 6)}`,
        ),
      );
      const txnId = await inRole(outer, ownerRole, async (tx) => {
        const [row] = await tx
          .insert(transactions)
          .values({
            spaceId: personas.owner.spaceId,
            accountId: account.id,
            bookedDate: "2026-05-02",
            amountMinor: -1_200,
            currency: "GBP",
            status: "posted",
            rawDescription: "JOINED CMD TXN",
            notes: "before joined edit",
            manual: true,
          })
          .returning({ id: transactions.id });
        if (row === undefined) throw new Error("expected transaction");
        return row.id;
      });

      const joinedEvents = await inRole(outer, ownerRole, async (tx) => {
        const colUpdated = await updateTransactions(tx, personas.owner.spaceId, {
          ids: [txnId],
          actor: "user",
          patch: { notes: "after joined edit" },
        });
        const tagAdded = await addTransactionTags(tx, personas.owner.spaceId, [txnId], [tag.id]);
        return joinTransactionUpdatedEvents([...colUpdated.events, ...tagAdded.events]);
      });

      expect(joinedEvents).toHaveLength(1);
      const emitted = await inRole(outer, ownerRole, (tx) =>
        emit(
          tx,
          {
            spaceId: personas.owner.spaceId,
            actorKind: "user",
            actorId: personas.owner.userId,
            door: "trpc",
            correlationId: corrId,
          },
          joinedEvents,
        ),
      );
      expect(emitted).toHaveLength(1);
      expect(emitted[0]?.written).toBe(true);
      expect(emitted[0]?.dedupKey).toBe(`${txnId}:${corrId}`);

      const stored = await inRole(outer, ownerRole, (tx) =>
        tx.select().from(activities).where(eq(activities.correlationId, corrId)),
      );
      expect(stored).toHaveLength(1);
      expect(stored[0]?.type).toBe("transaction_updated");
      expect(stored[0]?.band).toBe("audit");
      expect(stored[0]?.dedupKey).toBe(`${txnId}:${corrId}`);
      expect(stored[0]?.payload).toEqual({
        transactionId: txnId,
        diff: [
          { field: "notes", old: "before joined edit", new: "after joined edit" },
          { field: "locked_fields", old: [], new: ["notes"] },
          { field: "tags", old: [], new: [tag.id] },
        ],
        lockedFields: ["notes"],
      });
      expect(stored[0]?.undo).toEqual({
        op: "transaction.revert",
        transactionId: txnId,
        columns: {
          before: { notes: "before joined edit", locked_fields: [] },
          after: { notes: "after joined edit", locked_fields: ["notes"] },
        },
        tags: { op: "detach", tagIds: [tag.id] },
      });

      const attCreated = await inRole(outer, ownerRole, (tx) =>
        createAttachment(tx, personas.owner.spaceId, {
          transactionId: txnId,
          path: `${personas.owner.spaceId}/attachments/joined-irrev.pdf`,
          kind: "receipt",
        }),
      );
      if (attCreated === null) throw new Error("expected created attachment");

      const irrevJoinedEvents = await inRole(outer, ownerRole, async (tx) => {
        const colUpdated = await updateTransactions(tx, personas.owner.spaceId, {
          ids: [txnId],
          actor: "user",
          patch: { notes: "after irreversible join" },
        });
        const attDeleted = await deleteAttachment(
          tx,
          personas.owner.spaceId,
          attCreated.attachment.id,
          { transactionId: txnId },
        );
        if (attDeleted === null) throw new Error("expected deleted attachment");
        return joinTransactionUpdatedEvents([...colUpdated.events, ...attDeleted.events]);
      });

      expect(irrevJoinedEvents).toHaveLength(1);
      const irrevEmitted = await inRole(outer, ownerRole, (tx) =>
        emit(
          tx,
          {
            spaceId: personas.owner.spaceId,
            actorKind: "user",
            actorId: personas.owner.userId,
            door: "trpc",
            correlationId: irrevCorrId,
          },
          irrevJoinedEvents,
        ),
      );
      expect(irrevEmitted).toHaveLength(1);
      expect(irrevEmitted[0]?.written).toBe(true);
      expect(irrevEmitted[0]?.dedupKey).toBe(`${txnId}:${irrevCorrId}`);

      const storedIrrev = await inRole(outer, ownerRole, (tx) =>
        tx.select().from(activities).where(eq(activities.correlationId, irrevCorrId)),
      );
      expect(storedIrrev).toHaveLength(1);
      expect(storedIrrev[0]?.type).toBe("transaction_updated");
      expect(storedIrrev[0]?.band).toBe("audit");
      expect(storedIrrev[0]?.dedupKey).toBe(`${txnId}:${irrevCorrId}`);
      expect(storedIrrev[0]?.payload).toEqual({
        transactionId: txnId,
        diff: [
          { field: "notes", old: "after joined edit", new: "after irreversible join" },
          {
            field: "attachments",
            old: {
              id: attCreated.attachment.id,
              path: attCreated.attachment.path,
              kind: attCreated.attachment.kind,
            },
            new: null,
          },
        ],
        lockedFields: ["notes"],
      });
      expect(storedIrrev[0]?.undo).toBeNull();
    });

    const leaked = await helper.withRolledBackRole({ role: "sumdoor_service" }, (tx) =>
      tx
        .select({ id: activities.id })
        .from(activities)
        .where(inArray(activities.correlationId, [corrId, irrevCorrId])),
    );
    expect(leaked).toEqual([]);
  });

  test("[control:B07-S7-DEDUP-CORRELATION] same event emitted twice with one correlation id leaves one row, two correlation ids leave two, dedupKey matches events.md, and agent actor is persisted", async () => {
    const corr1 = `b07-s7-dedup-1-${crypto.randomUUID()}`;
    const corr2 = `b07-s7-dedup-2-${crypto.randomUUID()}`;
    const agentCorr = `b07-s7-agent-${crypto.randomUUID()}`;

    await helper.withRolledBackTransaction(async (outer) => {
      const ownerRole = { role: "authenticated" as const, userId: personas.owner.userId };
      const walletCreated = await inRole(outer, ownerRole, (tx) =>
        createWallet(tx, personas.owner.spaceId, { name: "Dedup Wallet" }),
      );
      const walletUpdated = await inRole(outer, ownerRole, (tx) =>
        updateWallet(tx, personas.owner.spaceId, walletCreated.wallet.id, {
          name: "Dedup Wallet v2",
        }),
      );
      if (walletUpdated === null) throw new Error("expected updated wallet");

      const created = await inRole(outer, ownerRole, (tx) =>
        createAccount(tx, personas.owner.spaceId, {
          name: "Dedup Account",
          kind: "checking",
          classification: "asset",
          currency: "GBP",
          manual: true,
        }),
      );
      const updated = await inRole(outer, ownerRole, (tx) =>
        updateAccount(tx, personas.owner.spaceId, created.account.id, { name: "Dedup Account v2" }),
      );
      if (updated === null) throw new Error("expected updated account");

      const txnId = await inRole(outer, ownerRole, async (tx) => {
        const [row] = await tx
          .insert(transactions)
          .values({
            spaceId: personas.owner.spaceId,
            accountId: created.account.id,
            bookedDate: "2026-05-04",
            amountMinor: -950,
            currency: "GBP",
            status: "posted",
            rawDescription: "DEDUP TXN",
            manual: true,
          })
          .returning({ id: transactions.id });
        if (row === undefined) throw new Error("expected transaction");
        return row.id;
      });
      const txnUpdated = await inRole(outer, ownerRole, (tx) =>
        updateTransactions(tx, personas.owner.spaceId, {
          ids: [txnId],
          actor: "user",
          patch: { notes: "dedup note" },
        }),
      );

      const env1 = {
        spaceId: personas.owner.spaceId,
        actorKind: "user" as const,
        actorId: personas.owner.userId,
        door: "rest" as const,
        correlationId: corr1,
      };
      const env2 = { ...env1, correlationId: corr2 };

      const firstCreate = await inRole(outer, ownerRole, (tx) => emit(tx, env1, created.events));
      const repeatCreate = await inRole(outer, ownerRole, (tx) => emit(tx, env1, created.events));
      expect(firstCreate[0]?.written).toBe(true);
      expect(firstCreate[0]?.dedupKey).toBe(created.account.id);
      expect(repeatCreate[0]?.written).toBe(false);
      expect(repeatCreate[0]?.dedupKey).toBe(created.account.id);

      const secondCorrCreate = await inRole(outer, ownerRole, (tx) =>
        emit(tx, env2, created.events),
      );
      expect(secondCorrCreate[0]?.written).toBe(true);
      expect(secondCorrCreate[0]?.dedupKey).toBe(created.account.id);

      const createRows = await inRole(outer, ownerRole, (tx) =>
        tx
          .select({ dedupKey: activities.dedupKey, correlationId: activities.correlationId })
          .from(activities)
          .where(
            and(
              eq(activities.type, "account_created"),
              inArray(activities.correlationId, [corr1, corr2]),
            ),
          ),
      );
      expect(createRows).toHaveLength(2);
      expect(createRows.map((r) => r.dedupKey)).toEqual([created.account.id, created.account.id]);

      const firstUpdate = await inRole(outer, ownerRole, (tx) => emit(tx, env1, updated.events));
      const repeatUpdate = await inRole(outer, ownerRole, (tx) => emit(tx, env1, updated.events));
      expect(firstUpdate[0]?.written).toBe(true);
      expect(firstUpdate[0]?.dedupKey).toBe(`${created.account.id}:${corr1}`);
      expect(repeatUpdate[0]?.written).toBe(false);
      expect(repeatUpdate[0]?.dedupKey).toBe(`${created.account.id}:${corr1}`);

      const secondCorrUpdate = await inRole(outer, ownerRole, (tx) =>
        emit(tx, env2, updated.events),
      );
      expect(secondCorrUpdate[0]?.written).toBe(true);
      expect(secondCorrUpdate[0]?.dedupKey).toBe(`${created.account.id}:${corr2}`);

      const updateRows = await inRole(outer, ownerRole, (tx) =>
        tx
          .select({ dedupKey: activities.dedupKey, correlationId: activities.correlationId })
          .from(activities)
          .where(
            and(
              eq(activities.type, "account_updated"),
              inArray(activities.correlationId, [corr1, corr2]),
            ),
          ),
      );
      expect(updateRows).toHaveLength(2);
      expect(updateRows.map((r) => r.dedupKey).sort()).toEqual(
        [`${created.account.id}:${corr1}`, `${created.account.id}:${corr2}`].sort(),
      );

      const walletUpd1 = await inRole(outer, ownerRole, (tx) =>
        emit(tx, env1, walletUpdated.events),
      );
      const walletUpd2 = await inRole(outer, ownerRole, (tx) =>
        emit(tx, env2, walletUpdated.events),
      );
      expect(walletUpd1[0]?.dedupKey).toBe(`${walletCreated.wallet.id}:${corr1}`);
      expect(walletUpd2[0]?.dedupKey).toBe(`${walletCreated.wallet.id}:${corr2}`);

      const txnUpd1 = await inRole(outer, ownerRole, (tx) => emit(tx, env1, txnUpdated.events));
      const txnUpd2 = await inRole(outer, ownerRole, (tx) => emit(tx, env2, txnUpdated.events));
      expect(txnUpd1[0]?.dedupKey).toBe(`${txnId}:${corr1}`);
      expect(txnUpd2[0]?.dedupKey).toBe(`${txnId}:${corr2}`);

      const agentEmit = await inRole(outer, ownerRole, (tx) =>
        emit(
          tx,
          {
            spaceId: personas.owner.spaceId,
            actorKind: "agent",
            actorId: personas.owner.userId,
            door: "mcp",
            correlationId: agentCorr,
          },
          walletCreated.events,
        ),
      );
      expect(agentEmit[0]?.written).toBe(true);
      expect(agentEmit[0]?.dedupKey).toBe(walletCreated.wallet.id);
      const agentRows = await inRole(outer, ownerRole, (tx) =>
        tx.select().from(activities).where(eq(activities.correlationId, agentCorr)),
      );
      expect(agentRows).toHaveLength(1);
      expect(agentRows[0]?.actorKind).toBe("agent");
      expect(agentRows[0]?.actorId).toBe(personas.owner.userId);
      expect(agentRows[0]?.door).toBe("mcp");
      expect(agentRows[0]?.type).toBe("wallet_created");
      expect(agentRows[0]?.dedupKey).toBe(walletCreated.wallet.id);
    });

    const leaked = await helper.withRolledBackRole({ role: "sumdoor_service" }, (tx) =>
      tx
        .select({ id: activities.id })
        .from(activities)
        .where(inArray(activities.correlationId, [corr1, corr2, agentCorr])),
    );
    expect(leaked).toEqual([]);
  });
});

describe("I5_locked_fields_survive", () => {
  test("[control:B07-S7-LOCKED-FIELDS-AUDIT] User edit locks edited columns from LOCKABLE_TRANSACTION_COLUMNS, records pre-edit locked_fields in audit undo, and stops later system overwrites", async () => {
    const corrId = `b07-s7-i5-${crypto.randomUUID()}`;
    const sysCorrId = `b07-s7-i5-sys-${crypto.randomUUID()}`;

    await helper.withRolledBackTransaction(async (outer) => {
      const ownerRole = { role: "authenticated" as const, userId: personas.owner.userId };
      const { account } = await inRole(outer, ownerRole, (tx) =>
        createAccount(tx, personas.owner.spaceId, {
          name: "I5 Audit Account",
          kind: "checking",
          classification: "asset",
          currency: "GBP",
          manual: true,
        }),
      );

      const txnId = await inRole(outer, ownerRole, async (tx) => {
        const [row] = await tx
          .insert(transactions)
          .values({
            spaceId: personas.owner.spaceId,
            accountId: account.id,
            bookedDate: "2026-05-03",
            amountMinor: -2_400,
            currency: "GBP",
            status: "posted",
            flowType: "uncategorised",
            rawDescription: "LOCK AUDIT TXN",
            notes: "original",
            lockedFields: [],
            manual: true,
          })
          .returning({ id: transactions.id });
        if (row === undefined) throw new Error("expected transaction");
        return row.id;
      });

      const beforeRow = await inRole(outer, ownerRole, (tx) =>
        getTransactionById(tx, personas.owner.spaceId, txnId),
      );
      if (beforeRow === null) throw new Error("expected transaction before user edit");
      expect(beforeRow.flowType).toBe("uncategorised");
      expect(beforeRow.notes).toBe("original");
      expect(beforeRow.lockedFields).toEqual([]);

      const userEdit = await inRole(outer, ownerRole, (tx) =>
        updateTransactions(tx, personas.owner.spaceId, {
          ids: [txnId],
          actor: "user",
          patch: { flowType: "essential_regular", notes: "user locked" },
        }),
      );

      expect(userEdit.items[0]?.addedLockedFields).toEqual(["flow_type", "notes"]);
      for (const name of userEdit.items[0]?.addedLockedFields ?? []) {
        expect(LOCKABLE_TRANSACTION_COLUMNS).toContain(name);
      }
      expect(userEdit.items[0]?.transaction.lockedFields).toEqual(["flow_type", "notes"]);

      await inRole(outer, ownerRole, (tx) =>
        emit(
          tx,
          {
            spaceId: personas.owner.spaceId,
            actorKind: "user",
            actorId: personas.owner.userId,
            door: "mcp",
            correlationId: corrId,
          },
          userEdit.events,
        ),
      );

      const auditRows = await inRole(outer, ownerRole, (tx) =>
        tx.select().from(activities).where(eq(activities.correlationId, corrId)),
      );
      expect(auditRows).toHaveLength(1);
      expect(auditRows[0]?.undo).toEqual({
        op: "transaction.revert",
        transactionId: txnId,
        columns: {
          before: {
            flow_type: beforeRow.flowType,
            notes: beforeRow.notes,
            locked_fields: beforeRow.lockedFields,
          },
          after: {
            flow_type: "essential_regular",
            notes: "user locked",
            locked_fields: ["flow_type", "notes"],
          },
        },
      });

      const systemEdit = await inRole(outer, { role: "sumdoor_service" }, (tx) =>
        updateTransactions(tx, personas.owner.spaceId, {
          ids: [txnId],
          actor: "system",
          patch: {
            flowType: "discretionary_irregular",
            notes: "system overwrite",
            displayName: "System Display",
          },
        }),
      );
      expect(systemEdit.items[0]?.skippedLockedFields).toEqual(["flow_type", "notes"]);
      expect(systemEdit.items[0]?.updatedFields).toEqual(["display_name"]);
      expect(systemEdit.items[0]?.addedLockedFields).toEqual([]);
      expect(systemEdit.items[0]?.transaction.flowType).toBe("essential_regular");
      expect(systemEdit.items[0]?.transaction.notes).toBe("user locked");
      expect(systemEdit.items[0]?.transaction.displayName).toBe("System Display");
      expect(systemEdit.items[0]?.transaction.lockedFields).toEqual(["flow_type", "notes"]);
      expect(systemEdit.events).toEqual([
        {
          event: "transaction.updated",
          keyParts: [txnId],
          payload: {
            transactionId: txnId,
            diff: [{ field: "display_name", old: null, new: "System Display" }],
            lockedFields: ["flow_type", "notes"],
          },
          undo: {
            op: "transaction.revert",
            transactionId: txnId,
            columns: {
              before: { display_name: null },
              after: { display_name: "System Display" },
            },
          },
        },
      ]);

      await inRole(outer, { role: "sumdoor_service" }, (tx) =>
        emit(
          tx,
          {
            spaceId: personas.owner.spaceId,
            actorKind: "system",
            actorId: null,
            door: "job",
            correlationId: sysCorrId,
          },
          systemEdit.events,
        ),
      );
      const sysAuditRows = await inRole(outer, { role: "sumdoor_service" }, (tx) =>
        tx.select().from(activities).where(eq(activities.correlationId, sysCorrId)),
      );
      expect(sysAuditRows).toHaveLength(1);
      expect(sysAuditRows[0]?.actorKind).toBe("system");
      expect(sysAuditRows[0]?.actorId).toBeNull();
      expect(sysAuditRows[0]?.door).toBe("job");
      expect(sysAuditRows[0]?.band).toBe("audit");
      expect(sysAuditRows[0]?.priority).toBe(4);
      expect(sysAuditRows[0]?.type).toBe("transaction_updated");
      expect(sysAuditRows[0]?.dedupKey).toBe(`${txnId}:${sysCorrId}`);
      expect(sysAuditRows[0]?.payload).toEqual(systemEdit.events[0]?.payload);
      expect(sysAuditRows[0]?.undo).toEqual(systemEdit.events[0]?.undo);
    });

    const leaked = await helper.withRolledBackRole({ role: "sumdoor_service" }, (tx) =>
      tx
        .select({ id: activities.id })
        .from(activities)
        .where(inArray(activities.correlationId, [corrId, sysCorrId])),
    );
    expect(leaked).toEqual([]);
  });
});

test("T43 [control:B14-PAYLOAD] detection uses one source or the switch target", () => {
  const spaceId = crypto.randomUUID();
  const transactionId = crypto.randomUUID();
  const importBatchId = crypto.randomUUID();
  const syncRunId = crypto.randomUUID();
  const source = (event: string, payload: DomainEvent["payload"]) => {
    const consumers = defaultActivityRegistry
      .consumersFor(event)
      .filter((consumer) => consumer.id === "ledger.detect_transfers");
    expect(consumers).toHaveLength(1);
    const [consumer] = consumers;
    if (consumer?.kind !== "task") throw new Error("Missing detection task");
    return consumer.payload({
      envelope: { spaceId, correlationId: "switch", door: "job", actorKind: "system" },
      event: { event, payload, keyParts: [spaceId] },
      idempotencyKey: "key",
    });
  };
  const posted = (payload: DomainEvent["payload"]) => source("transaction.posted", payload);
  expect(posted({ postedIds: [transactionId] })).toEqual({ spaceId, transactionId });
  expect(posted({ transactionId, postedIds: [] })).toEqual({ spaceId, transactionId });
  expect(posted({ importBatchId, postedIds: [transactionId] })).toEqual({ spaceId, importBatchId });
  expect(posted({ syncRunId, postedIds: [transactionId] })).toEqual({ spaceId, syncRunId });
  expect(() => posted({ transactionId, importBatchId })).toThrow();
  expect(() => posted({ postedIds: [transactionId, transactionId] })).toThrow();
  expect(source("base_currency.recomputed", { to: "EUR", rowsRecomputed: 3 })).toEqual({
    spaceId,
    to: "EUR",
  });
  const mixedSources: DomainEvent["payload"][] = [
    { transactionId },
    { importBatchId },
    { syncRunId },
    { postedIds: [transactionId] },
  ];
  for (const mixed of mixedSources)
    expect(() => source("base_currency.recomputed", { to: "EUR", ...mixed })).toThrow();
  expect(() => source("base_currency.recomputed", { to: "invalid" })).toThrow();
});
