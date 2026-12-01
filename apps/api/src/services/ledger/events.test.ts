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
import { emit } from "../notifications/events";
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

    expect(LEDGER_LANE_A_EVENT_REGISTRATIONS.map((entry) => entry.event)).toEqual([
      "account.created",
      "account.updated",
      "wallet.created",
      "wallet.updated",
      "tag.created",
      "transaction.updated",
    ]);

    for (const registration of LEDGER_LANE_A_EVENT_REGISTRATIONS) {
      expect(defaultActivityRegistry.has(registration.event)).toBe(true);
      expect(eventsMarkdown).toContain(`\`${registration.event}\``);
      for (const spec of registration.activities) {
        expect(spec.band).toBe("audit");
        expect(spec.priority).toBe(4);
        expect(laneATypes.has(spec.type)).toBe(true);
        expect(eventsMarkdown).toContain(`\`${spec.type}\``);
      }
    }
  });

  test("[control:B07-S7-AUDIT-BAND-ALL-MUTATIONS] every S6 mutation returns registered events without writing activities, emits audit rows with exact undo after commit, and exempts import_batches", async () => {
    const correlationPrefix = `b07-s7-all-${crypto.randomUUID()}`;
    const emittedCorrelations: string[] = [];

    await helper.withRolledBackTransaction(async (outer) => {
      const ownerRole = { role: "authenticated" as const, userId: personas.owner.userId };
      const allReturnedEventNames = new Set<string>();
      const baselineActivities = await inRole(outer, ownerRole, (tx) =>
        tx.select({ id: activities.id }).from(activities),
      );
      const baselineCount = baselineActivities.length;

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
      expect(walletCreated.events.length).toBeGreaterThanOrEqual(1);
      expect(walletCreated.events[0]?.undo).toBeNull();
      expect(
        (await inRole(outer, ownerRole, (tx) => tx.select({ id: activities.id }).from(activities)))
          .length,
      ).toBe(baselineCount);

      const walletCreateEnv = makeEnvelope("wallet-create");
      await inRole(outer, ownerRole, (tx) => emit(tx, walletCreateEnv, walletCreated.events));

      const walletBeforeUpdate = await inRole(outer, ownerRole, (tx) =>
        getWalletById(tx, personas.owner.spaceId, walletCreated.wallet.id),
      );
      const walletUpdated = await inRole(outer, ownerRole, (tx) =>
        updateWallet(tx, personas.owner.spaceId, walletCreated.wallet.id, {
          name: "Audit Wallet Renamed",
        }),
      );
      expect(walletUpdated?.events.length).toBe(1);
      expect(walletUpdated?.events[0]?.undo).toEqual({
        op: "wallet.update",
        walletId: walletCreated.wallet.id,
        before: { name: walletBeforeUpdate?.name ?? null },
        after: { name: "Audit Wallet Renamed" },
      });

      const walletUpdateEnv = makeEnvelope("wallet-update");
      await inRole(outer, ownerRole, (tx) =>
        emit(tx, walletUpdateEnv, walletUpdated?.events ?? []),
      );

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

      const accountCreateEnv = makeEnvelope("account-create");
      await inRole(outer, ownerRole, (tx) => emit(tx, accountCreateEnv, accountCreated.events));

      const accountBeforeUpdate = await inRole(outer, ownerRole, (tx) =>
        getAccountById(tx, personas.owner.spaceId, accountCreated.account.id),
      );
      const accountUpdated = await inRole(outer, ownerRole, (tx) =>
        updateAccount(tx, personas.owner.spaceId, accountCreated.account.id, {
          name: "Audit Account v2",
          kind: "savings",
          enabled: false,
        }),
      );
      expect(accountUpdated?.events.length).toBe(1);
      expect(accountUpdated?.events[0]?.undo).toEqual({
        op: "account.update",
        accountId: accountCreated.account.id,
        before: {
          name: accountBeforeUpdate?.name ?? null,
          kind: accountBeforeUpdate?.kind ?? null,
          enabled: accountBeforeUpdate?.enabled ?? null,
        },
        after: {
          name: "Audit Account v2",
          kind: "savings",
          enabled: false,
        },
      });

      const accountUpdateEnv = makeEnvelope("account-update");
      await inRole(outer, ownerRole, (tx) =>
        emit(tx, accountUpdateEnv, accountUpdated?.events ?? []),
      );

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

      const tagCreateEnv = makeEnvelope("tag-create");
      await inRole(outer, ownerRole, (tx) =>
        emit(tx, tagCreateEnv, [...tagA.events, ...tagB.events]),
      );

      const txnBeforeUpdate = await inRole(outer, ownerRole, (tx) =>
        getTransactionById(tx, personas.owner.spaceId, seededTxnId),
      );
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
            display_name: txnBeforeUpdate?.displayName ?? null,
            notes: txnBeforeUpdate?.notes ?? null,
            locked_fields: txnBeforeUpdate?.lockedFields ?? [],
          },
          after: {
            display_name: "Audit Display",
            notes: "updated note",
            locked_fields: ["display_name", "notes"],
          },
        },
      });
      const txnUpdateEnv = makeEnvelope("txn-update");
      await inRole(outer, ownerRole, (tx) => emit(tx, txnUpdateEnv, txnUpdated.events));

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
      const splitsEnv = makeEnvelope("splits-replace");
      await inRole(outer, ownerRole, (tx) => emit(tx, splitsEnv, splitsReplaced.events));

      const tagsBeforeSet = await inRole(outer, ownerRole, (tx) =>
        listTagsForTransaction(tx, personas.owner.spaceId, seededTxnId),
      );
      const tagsSet = await inRole(outer, ownerRole, (tx) =>
        setTransactionTags(tx, personas.owner.spaceId, seededTxnId, [tagA.tag.id]),
      );
      if (tagsSet === null) throw new Error("expected set tags");
      expect(tagsSet.events.length).toBe(1);
      expect(tagsSet.events[0]?.undo).toEqual({
        op: "transaction.revert",
        transactionId: seededTxnId,
        tags: {
          op: "set",
          before: tagsBeforeSet.map((t) => t.id),
          after: [tagA.tag.id],
        },
      });
      const tagsSetEnv = makeEnvelope("tags-set");
      await inRole(outer, ownerRole, (tx) => emit(tx, tagsSetEnv, tagsSet.events));

      const tagsAdded = await inRole(outer, ownerRole, (tx) =>
        addTransactionTags(tx, personas.owner.spaceId, [seededTxnId], [tagB.tag.id]),
      );
      expect(tagsAdded.events.length).toBe(1);
      expect(tagsAdded.events[0]?.undo).toEqual({
        op: "transaction.revert",
        transactionId: seededTxnId,
        tags: { op: "detach", tagIds: [tagB.tag.id] },
      });
      const tagsAddEnv = makeEnvelope("tags-add");
      await inRole(outer, ownerRole, (tx) => emit(tx, tagsAddEnv, tagsAdded.events));

      const tagsRemoved = await inRole(outer, ownerRole, (tx) =>
        removeTransactionTags(tx, personas.owner.spaceId, [seededTxnId], [tagA.tag.id]),
      );
      expect(tagsRemoved.events.length).toBe(1);
      expect(tagsRemoved.events[0]?.undo).toEqual({
        op: "transaction.revert",
        transactionId: seededTxnId,
        tags: { op: "attach", tagIds: [tagA.tag.id] },
      });
      const tagsRemoveEnv = makeEnvelope("tags-remove");
      await inRole(outer, ownerRole, (tx) => emit(tx, tagsRemoveEnv, tagsRemoved.events));

      const attCreated = await inRole(outer, ownerRole, (tx) =>
        createAttachment(tx, personas.owner.spaceId, {
          transactionId: seededTxnId,
          path: `${personas.owner.spaceId}/attachments/audit-band.pdf`,
          kind: "receipt",
        }),
      );
      if (attCreated === null) throw new Error("expected created attachment");
      expect(attCreated.events.length).toBe(1);
      expect(attCreated.events[0]?.undo).toEqual({
        op: "transaction.revert",
        transactionId: seededTxnId,
        attachments: {
          remove: [
            {
              id: attCreated.attachment.id,
              path: attCreated.attachment.path,
              kind: attCreated.attachment.kind,
            },
          ],
        },
      });
      const attCreateEnv = makeEnvelope("att-create");
      await inRole(outer, ownerRole, (tx) => emit(tx, attCreateEnv, attCreated.events));

      const attDeleted = await inRole(outer, ownerRole, (tx) =>
        deleteAttachment(tx, personas.owner.spaceId, attCreated.attachment.id, {
          transactionId: seededTxnId,
        }),
      );
      if (attDeleted === null) throw new Error("expected deleted attachment");
      expect(attDeleted.events.length).toBe(1);
      expect(attDeleted.events[0]?.undo).toBeNull();
      const attDeleteEnv = makeEnvelope("att-delete");
      await inRole(outer, ownerRole, (tx) => emit(tx, attDeleteEnv, attDeleted.events));

      const activitiesBeforeImportBatch = await inRole(outer, ownerRole, (tx) =>
        tx.select({ id: activities.id }).from(activities),
      );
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
      const activitiesAfterImportBatch = await inRole(outer, ownerRole, (tx) =>
        tx.select({ id: activities.id }).from(activities),
      );
      expect(activitiesAfterImportBatch.length).toBe(activitiesBeforeImportBatch.length);

      const everyEventGroup: readonly (readonly DomainEvent[])[] = [
        walletCreated.events,
        walletUpdated?.events ?? [],
        accountCreated.events,
        accountUpdated?.events ?? [],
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

      const byCorr = new Map(persistedRows.map((row) => [row.correlationId, row]));
      expect(byCorr.get(walletCreateEnv.correlationId)?.undo).toBeNull();
      expect(byCorr.get(walletUpdateEnv.correlationId)?.undo).toEqual(
        walletUpdated?.events[0]?.undo ?? null,
      );
      expect(byCorr.get(accountCreateEnv.correlationId)?.undo).toBeNull();
      expect(byCorr.get(accountUpdateEnv.correlationId)?.undo).toEqual(
        accountUpdated?.events[0]?.undo ?? null,
      );
      expect(byCorr.get(txnUpdateEnv.correlationId)?.undo).toEqual(
        txnUpdated.events[0]?.undo ?? null,
      );
      expect(byCorr.get(splitsEnv.correlationId)?.undo).toEqual(
        splitsReplaced.events[0]?.undo ?? null,
      );
      expect(byCorr.get(tagsSetEnv.correlationId)?.undo).toEqual(tagsSet.events[0]?.undo ?? null);
      expect(byCorr.get(tagsAddEnv.correlationId)?.undo).toEqual(tagsAdded.events[0]?.undo ?? null);
      expect(byCorr.get(tagsRemoveEnv.correlationId)?.undo).toEqual(
        tagsRemoved.events[0]?.undo ?? null,
      );
      expect(byCorr.get(attCreateEnv.correlationId)?.undo).toEqual(
        attCreated.events[0]?.undo ?? null,
      );
      expect(byCorr.get(attDeleteEnv.correlationId)?.undo).toBeNull();
    });

    const leaked = await helper.withRolledBackRole({ role: "sumdoor_service" }, (tx) =>
      tx
        .select({ id: activities.id })
        .from(activities)
        .where(inArray(activities.correlationId, emittedCorrelations)),
    );
    expect(leaked).toEqual([]);
  });

  test("[control:B07-S7-ROLLBACK-ZERO-AUDIT] rolled-back producing transaction leaves zero audit rows because events are never emitted", async () => {
    const corrId = `b07-s7-rollback-${crypto.randomUUID()}`;

    await helper.withRolledBackTransaction(async (outer) => {
      const ownerRole = { role: "authenticated" as const, userId: personas.owner.userId };
      const { account } = await inRole(outer, ownerRole, (tx) =>
        createAccount(tx, personas.owner.spaceId, {
          name: "Before Rollback Name",
          kind: "checking",
          classification: "asset",
          currency: "GBP",
          manual: true,
        }),
      );

      let collected: readonly DomainEvent[] | null = null;
      await expect(
        inRole(outer, ownerRole, async (tx) => {
          const updated = await updateAccount(tx, personas.owner.spaceId, account.id, {
            name: "Aborted Name",
          });
          collected = updated?.events ?? [];
          throw new Error("simulated producing transaction failure");
        }),
      ).rejects.toThrow("simulated producing transaction failure");

      expect(collected).not.toBeNull();
      const afterAbort = await inRole(outer, ownerRole, (tx) =>
        getAccountById(tx, personas.owner.spaceId, account.id),
      );
      expect(afterAbort?.name).toBe("Before Rollback Name");

      const rowCount = await inRole(outer, ownerRole, (tx) =>
        countActivitiesForCorrelation(tx, corrId),
      );
      expect(rowCount).toBe(0);
    });
  });

  test("[control:B07-S7-JOINED-COMMAND] command editing a Transaction column and a Tag joins into one audit row whose undo holds both", async () => {
    const corrId = `b07-s7-joined-${crypto.randomUUID()}`;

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

      const stored = await inRole(outer, ownerRole, (tx) =>
        tx.select().from(activities).where(eq(activities.correlationId, corrId)),
      );
      expect(stored).toHaveLength(1);
      expect(stored[0]?.type).toBe("transaction_updated");
      expect(stored[0]?.band).toBe("audit");
      expect(stored[0]?.undo).toEqual({
        op: "transaction.revert",
        transactionId: txnId,
        columns: {
          before: { notes: "before joined edit", locked_fields: [] },
          after: { notes: "after joined edit", locked_fields: ["notes"] },
        },
        tags: { op: "detach", tagIds: [tag.id] },
      });
    });

    const leaked = await helper.withRolledBackRole({ role: "sumdoor_service" }, (tx) =>
      tx.select({ id: activities.id }).from(activities).where(eq(activities.correlationId, corrId)),
    );
    expect(leaked).toEqual([]);
  });

  test("[control:B07-S7-DEDUP-CORRELATION] same event emitted twice with one correlation id leaves one row, and with a second correlation id leaves two", async () => {
    const corr1 = `b07-s7-dedup-1-${crypto.randomUUID()}`;
    const corr2 = `b07-s7-dedup-2-${crypto.randomUUID()}`;

    await helper.withRolledBackTransaction(async (outer) => {
      const ownerRole = { role: "authenticated" as const, userId: personas.owner.userId };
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
      const updateEvents = updated?.events ?? [];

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
      expect(repeatCreate[0]?.written).toBe(false);

      const secondCorrCreate = await inRole(outer, ownerRole, (tx) =>
        emit(tx, env2, created.events),
      );
      expect(secondCorrCreate[0]?.written).toBe(true);

      const createRows = await inRole(outer, ownerRole, (tx) =>
        tx
          .select({ id: activities.id, correlationId: activities.correlationId })
          .from(activities)
          .where(
            and(
              eq(activities.type, "account_created"),
              inArray(activities.correlationId, [corr1, corr2]),
            ),
          ),
      );
      expect(createRows).toHaveLength(2);

      const firstUpdate = await inRole(outer, ownerRole, (tx) => emit(tx, env1, updateEvents));
      const repeatUpdate = await inRole(outer, ownerRole, (tx) => emit(tx, env1, updateEvents));
      expect(firstUpdate[0]?.written).toBe(true);
      expect(repeatUpdate[0]?.written).toBe(false);

      const secondCorrUpdate = await inRole(outer, ownerRole, (tx) => emit(tx, env2, updateEvents));
      expect(secondCorrUpdate[0]?.written).toBe(true);

      const updateRows = await inRole(outer, ownerRole, (tx) =>
        tx
          .select({ id: activities.id, correlationId: activities.correlationId })
          .from(activities)
          .where(
            and(
              eq(activities.type, "account_updated"),
              inArray(activities.correlationId, [corr1, corr2]),
            ),
          ),
      );
      expect(updateRows).toHaveLength(2);
    });

    const leaked = await helper.withRolledBackRole({ role: "sumdoor_service" }, (tx) =>
      tx
        .select({ id: activities.id })
        .from(activities)
        .where(inArray(activities.correlationId, [corr1, corr2])),
    );
    expect(leaked).toEqual([]);
  });
});

describe("I5_locked_fields_survive", () => {
  test("[control:B07-S7-LOCKED-FIELDS-AUDIT] User edit locks edited columns from LOCKABLE_TRANSACTION_COLUMNS, records pre-edit locked_fields in audit undo, and stops later system overwrites", async () => {
    const corrId = `b07-s7-i5-${crypto.randomUUID()}`;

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
            flow_type: beforeRow?.flowType ?? null,
            notes: beforeRow?.notes ?? null,
            locked_fields: beforeRow?.lockedFields ?? [],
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
    });

    const leaked = await helper.withRolledBackRole({ role: "sumdoor_service" }, (tx) =>
      tx.select({ id: activities.id }).from(activities).where(eq(activities.correlationId, corrId)),
    );
    expect(leaked).toEqual([]);
  });
});
