import { afterAll, beforeAll, expect, test } from "bun:test";

import { eq } from "drizzle-orm";

import { inboxItems } from "../schema";
import { inRole, openRoleTestDb, type RoleTestDb, type SeededPersonas } from "../test/roles";
import {
  createOrReuseInboxItem,
  hasSenderBlock,
  inboxItemByPath,
  lockInboxItem,
  openSuggestionForTransaction,
  openSuggestionsForItem,
} from "./inbox";

let helper: RoleTestDb;
let personas: SeededPersonas;

beforeAll(async () => {
  helper = await openRoleTestDb();
  personas = await helper.seededPersonas();
});

afterAll(async () => {
  await helper?.close();
});

test("[control:INBOX-REUSE] a repeated path preserves the winner, its provenance and work", async () => {
  const { owner, other } = personas;
  const original = `${owner.spaceId}/inbox/synthetic.pdf`;
  const email = {
    source: "email" as const,
    original,
    sender: "shop@example.test",
    subject: null,
    messageId: "two-files",
    authVerdict: { spf: "pass" },
  };
  await helper.withRolledBackRole({ role: "sumdoor_service" }, async (db) => {
    const first = await createOrReuseInboxItem(db, owner.spaceId, email);
    expect(first.outcome).toBe("created");
    const second = await createOrReuseInboxItem(db, owner.spaceId, {
      ...email,
      original: original + "-2",
    });
    expect(second.outcome).toBe("created");
    expect(second.item.id).not.toBe(first.item.id);
    await db
      .update(inboxItems)
      .set({
        type: "invoice",
        status: "pending",
        amountMinor: 425,
        currency: "EUR",
        filePaths: [original, original + ".preview"],
      })
      .where(eq(inboxItems.id, first.item.id));
    const repeat = await createOrReuseInboxItem(db, owner.spaceId, { source: "mcp", original });
    expect(repeat).toMatchObject({
      outcome: "reused",
      item: {
        id: first.item.id,
        source: "email",
        messageId: "two-files",
        receivedAt: first.item.receivedAt,
        status: "pending",
        amountMinor: 425,
        filePaths: [original, original + ".preview"],
      },
    });
    expect(await inboxItemByPath(db, other.spaceId, original)).toBeNull();
    expect(await lockInboxItem(db, other.spaceId, first.item.id)).toBeNull();
    expect(await inboxItemByPath(db, owner.spaceId, original + ".preview")).toBeNull();
    const copy = await createOrReuseInboxItem(db, other.spaceId, email);
    expect(copy.item.id).not.toBe(first.item.id);
    expect(copy.outcome).toBe("created");
  });
  await helper.withRolledBackRole({ role: "sumdoor_service" }, async (db) => {
    expect(await inboxItemByPath(db, owner.spaceId, original)).toBeNull();
  });
});

test("[control:INBOX-READS] the sender and suggestion lookups require a Space under both roles", async () => {
  const { owner, other } = personas;
  const itemId = "b1900000-0000-4000-8000-000000000001";
  const transactionId = "00000000-0000-4000-8003-000000000901";
  const sender = "offers@example.test";
  const path = `${owner.spaceId}/inbox/coffee.pdf`;
  await helper.withRolledBackTransaction(async (tx) => {
    for (const role of [
      { role: "sumdoor_service" },
      { role: "authenticated", userId: owner.userId },
    ] as const) {
      await inRole(tx, role, async (db) => {
        expect(await hasSenderBlock(db, owner.spaceId, sender)).toBe(true);
        expect(await hasSenderBlock(db, owner.spaceId, "Offers@Example.Test")).toBe(true);
        expect(await hasSenderBlock(db, owner.spaceId, " offers@example.test ")).toBe(true);
        expect(await hasSenderBlock(db, owner.spaceId, "   ")).toBe(false);
        expect(await hasSenderBlock(db, other.spaceId, sender)).toBe(false);
        expect((await inboxItemByPath(db, owner.spaceId, path))?.id).toBe(itemId);
        const open = await openSuggestionForTransaction(db, owner.spaceId, transactionId);
        if (!open) throw new Error("missing open suggestion");
        expect(open.inboxItemId).toBe(itemId);
        expect(await openSuggestionsForItem(db, owner.spaceId, itemId)).toEqual([open]);
        expect(await openSuggestionForTransaction(db, other.spaceId, transactionId)).toBeNull();
        expect(await openSuggestionsForItem(db, other.spaceId, itemId)).toEqual([]);
      });
    }
    await inRole(tx, { role: "authenticated", userId: other.userId }, async (db) => {
      expect(await inboxItemByPath(db, owner.spaceId, path)).toBeNull();
      expect(await hasSenderBlock(db, owner.spaceId, sender)).toBe(false);
      expect(await openSuggestionsForItem(db, owner.spaceId, itemId)).toEqual([]);
    });
  });
});

test("[control:INGEST-PROMOTE] only the first email adds provenance and preserves the owner's work", async () => {
  const { spaceId } = personas.owner;
  await helper.withRolledBackRole({ role: "sumdoor_service" }, async (db) => {
    const original = spaceId + "/inbox/receipt.pdf";
    const first = await createOrReuseInboxItem(db, spaceId, { source: "upload", original });
    const [before] = await db
      .update(inboxItems)
      .set({
        type: "receipt",
        status: "matched",
        extracted: { test: true },
        filePaths: [original, original + ".preview"],
      })
      .where(eq(inboxItems.id, first.item.id))
      .returning();
    const mail = {
      original,
      source: "email" as const,
      messageId: "one",
      sender: "a@example.test",
      subject: "test",
      authVerdict: { spf: "pass", dkim: "unknown" },
    };
    if (!before) throw new Error("missing upload");
    const promoted = await createOrReuseInboxItem(db, spaceId, mail);
    expect(promoted.outcome).toBe("promoted");
    expect(promoted.item).toEqual({
      ...before,
      source: "email",
      messageId: "one",
      sender: mail.sender,
      subject: mail.subject,
      authVerdict: mail.authVerdict,
    });
    for (const input of [
      { ...mail, messageId: "two" },
      { original, source: "chat" },
      { original, source: "mcp" },
    ] as const) {
      expect(await createOrReuseInboxItem(db, spaceId, input)).toEqual({
        outcome: "reused",
        item: promoted.item,
      });
    }
  });
});
