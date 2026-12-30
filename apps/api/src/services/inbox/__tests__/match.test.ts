import { afterAll, afterEach, beforeEach, expect, test } from "bun:test";

import { createAccount } from "@sumdoor/db/queries/accounts";
import { createAttachment } from "@sumdoor/db/queries/attachments";
import { createImportBatch } from "@sumdoor/db/queries/import-batches";
import { getInboxItem, matchHistory, openSuggestionsForItem } from "@sumdoor/db/queries/inbox";
import {
  activities,
  attachments,
  inboxBlocklist,
  inboxItems,
  matchSuggestions as suggestions,
  notificationDeliveries,
  notificationSettings,
  transactions,
} from "@sumdoor/db/schema";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";

import {
  dataOf,
  type DoorName,
  DOORS,
  type FourDoors,
  openFourDoors,
  type Person,
  refusalOf,
} from "../../../__tests__/four-doors";
import { openDatabase, userPrincipal } from "../../../__tests__/harness";
import { asService, rlsContextStatement } from "../../../api/roles";
import { dispatchConsumers, type DomainEvent } from "../../emission";
import { jobDispatcherOf } from "../../jobs/dispatcher-of";
import { mergeReceipt } from "../../ledger/__tests__/confirmed-merge";
import { importJobContext } from "../../ledger/__tests__/import-context";
import { receiptPdf } from "../../ledger/__tests__/pdf-fixture";
import { openRecomputeStores } from "../../ledger/__tests__/recompute-commits";
import { insertRow, mintAccount } from "../../ledger/__tests__/snapshot-fixture";
import { fileHash } from "../../ledger/import-contract";
import { run as importCsv } from "../../ledger/jobs/import-csv";
import { run as recomputeBase } from "../../ledger/jobs/recompute-base";
import { applyPending } from "../../ledger/pending";
import { attachmentStorage } from "../../ledger/transaction-attachments";
import { moveCanonical } from "../../ledger/transfers";
import { defaultActivityRegistry } from "../../notifications/registry";
import { run } from "../jobs/match";
import { withInboxWrite } from "../match";
import { MATCH_READ } from "../read-contracts";

const stores = openRecomputeStores(2);
const db = stores.owner;
const api = openDatabase();
let doors: FourDoors, owner: Person, other: Person, bearer: string, reader: string;
const home = { homeCountry: "IE", baseCurrency: "EUR" };
beforeEach(async () => {
  doors = await openFourDoors(api);
  owner = await doors.mintPerson("match", home);
  other = await doors.mintPerson("foreign", home);
  bearer = await doors.mintKey(owner, [
    "transactions.read",
    "transactions.write",
    "inbox.read",
    "inbox.write",
    "notifications.write",
  ]);
  reader = await doors.mintKey(owner, ["inbox.read"]);
});
afterEach(async () => {
  await owner?.user.drop();
  await other?.user.drop();
  await doors?.close();
});
afterAll(async () => {
  await stores.close();
  await api.$client.end();
});

async function fixture(person = owner) {
  const { spaceId } = person;
  const currency = "EUR";
  const accountId = await mintAccount(db, spaceId, currency);
  const name = "Synthetic Mill";
  const amountMinor = 1000;
  const add = async (fields: Partial<typeof transactions.$inferInsert> = {}) =>
    insertRow(db, {
      spaceId,
      accountId,
      currency,
      amountMinor: -amountMinor,
      rawDescription: name,
      ...fields,
    });
  const document = async (fields: Partial<typeof inboxItems.$inferInsert> = {}) => {
    const [row] = await db
      .insert(inboxItems)
      .values({
        spaceId,
        source: "upload",
        type: "receipt",
        filePaths: [spaceId + "/inbox/" + crypto.randomUUID() + ".pdf"],
        date: "2026-10-30",
        currency,
        amountMinor,
        merchantGuess: name,
        status: "pending",
        lineItems: [{ name: "Synthetic" }],
        ...fields,
      })
      .returning();
    if (!row) throw new Error("Missing receipt");
    return row.id;
  };
  return { spaceId, accountId, add, document };
}
const call = (procedure: string, input: Record<string, unknown>, token = bearer) => ({
  bearer: token,
  procedure,
  input,
  requestId: crypto.randomUUID(),
});
const start = (id: string) => call("inbox.match", { id });
const audit = async (id: string, type: string, band: "audit" | "notify" = "audit") =>
  db
    .select()
    .from(activities)
    .where(
      and(
        eq(activities.spaceId, owner.spaceId),
        eq(activities.type, type),
        eq(activities.band, band),
        sql`${activities.payload}->>'inboxItemId'=${id}`,
      ),
    );
async function one(id: string, type: string, band: "audit" | "notify" = "audit") {
  const rows = await audit(id, type, band);
  expect(rows).toHaveLength(1);
  if (!rows[0]) throw new Error("Missing Activity");
  return rows[0];
}
const undo = (id: string, token = bearer) =>
  doors.confirmed("rest", call("activities.undo", { id }, token));

test.each(DOORS)(
  "[control:MATCH-DOORS] %s returns the same proposal, link and original on every Door",
  async (door) => {
    const { add, document, spaceId } = await fixture();
    const id = await document();
    const transactionId = await add({ lockedFields: ["notes"], notes: "Retain" });
    const proposals = MATCH_READ.parse(dataOf(await doors.call(door, start(id))));
    const [best] = proposals.suggestions;
    if (!best) throw new Error("Missing proposal");
    expect(best).toMatchObject({
      transactionId,
      confidence: 998,
      matchType: "high_confidence",
      evidence: { suggestedFloor: 600, autoMatchFloor: 900, lastDecisionId: null },
    });
    expect(proposals.link).toBeNull();
    expect(dataOf(await doors.call(door, start(id)))).toEqual(proposals);
    const limited = await doors.mintKey(owner, ["transactions.read"]);
    const review = async (key = bearer) =>
      dataOf(await doors.call(door, call("duplicates.find", {}, key)));
    expect(await review()).toMatchObject({
      items: [
        {
          kind: "receipt_match",
          id: best.id,
          document: { id },
          transaction: { id: transactionId },
        },
      ],
      summary: { byKind: { receipt_match: 1 } },
    });
    expect(await review(limited)).toMatchObject({
      items: [],
      complete: false,
      summary: { total: 1, affectsFigures: 0, byKind: { receipt_match: 1 } },
    });
    const read = async (link: string | null) => {
      for (const otherDoor of DOORS) {
        const inbox = dataOf(await doors.call(otherDoor, call("inbox.get", { id })));
        const transaction = dataOf(
          await doors.call(otherDoor, call("transactions.get", { id: transactionId })),
        );
        const suggestions = link ? [] : [best];
        expect(inbox).toMatchObject({
          status: link ? "matched" : "suggested",
          suggestions,
          link: link ? { transactionId, attachmentId: link } : null,
        });
        expect(transaction).toMatchObject({
          suggestions,
          lockedFields: ["notes"],
          notes: "Retain",
          attachments: link ? [{ inboxItemId: id, id: link }] : [],
        });
      }
    };
    await read(null);
    const input = { id, suggestionId: best.id };
    const decline = call(
      "inbox.declineMatch",
      door === "cli" ? { id } : { ...input, reason: "different receipt" },
    );
    dataOf(await doors.call(door, decline));
    expect(await review()).toMatchObject({ items: [], summary: { total: 0 } });
    expect((await getInboxItem(db, spaceId, id))?.status).toBe("pending");
    expect(
      await db.select().from(inboxBlocklist).where(eq(inboxBlocklist.spaceId, spaceId)),
    ).toEqual([]);
    expect(dataOf(await doors.call(door, start(id)))).toMatchObject({ suggestions: [] });
    const declined = await one(id, "receipt_match_declined");
    dataOf(await undo(declined.id));
    expect(refusalOf(await undo(declined.id)).reason).toBe("already_undone");
    const confirm = call("inbox.confirmMatch", input);
    const { attachmentId } = z
      .object({ attachmentId: z.guid() })
      .parse(dataOf(await doors.call(door, confirm)));
    await read(attachmentId);
    expect(await review()).toMatchObject({ items: [], summary: { total: 0 } });
    expect(refusalOf(await doors.call("rest", confirm)).code).toBe("CONFLICT");
    expect(
      refusalOf(await doors.call(door, call("inbox.delete", { id }, owner.jwt))),
    ).toMatchObject({
      code: "CONFLICT",
      reason: "unmatch_required",
    });
    await read(attachmentId);
    const confirmed = await one(id, "receipt_matched");
    const notice = await one(id, "receipt_matched", "notify");
    expect(notice.undo).toBeNull();
    expect(refusalOf(await undo(notice.id)).code).toBe("FORBIDDEN");
    expect(refusalOf(await undo(confirmed.id, other.jwt)).code).toBe("FORBIDDEN");
    expect((await one(id, "receipt_match_suggested", "notify")).priority).toBe(3);
    const original = (await getInboxItem(db, spaceId, id))?.filePaths;
    dataOf(await doors.call(door, call("inbox.unmatch", { id })));
    expect(await getInboxItem(db, spaceId, id)).toMatchObject({
      filePaths: original,
      status: "pending",
    });
    expect(refusalOf(await undo(confirmed.id)).reason).toBe("undo_stale");
    const removed = await one(id, "receipt_unmatched");
    expect(removed.undo).toMatchObject({ transactionId, suggestionId: best.id });
    dataOf(await undo(removed.id));
    expect(refusalOf(await undo(removed.id)).reason).toBe("already_undone");
    expect(refusalOf(await undo(confirmed.id)).reason).toBe("undo_stale");
    expect((await getInboxItem(db, spaceId, id))?.status).toBe("matched");
    expect(await audit(id, "receipt_matched", "notify")).toHaveLength(1);
  },
  30000,
);

async function proposedReceipt() {
  const setup = await fixture();
  const id = await setup.document();
  const transactionId = await setup.add();
  const [row] = MATCH_READ.parse(dataOf(await doors.call("rest", start(id)))).suggestions;
  if (!row) throw new Error("Missing proposal");
  return { ...setup, id, transactionId, suggestionId: row.id };
}

test("[control:MATCH-DECLINE-DRIFT] only decline accepts an open pair after a rename", async () => {
  const { id, transactionId, suggestionId, spaceId } = await proposedReceipt();
  await db
    .update(transactions)
    .set({ displayName: "New Store" })
    .where(eq(transactions.id, transactionId));
  const pair = { id, suggestionId };
  expect(refusalOf(await doors.call("rest", call("inbox.confirmMatch", pair))).reason).toBe(
    "stale_match",
  );
  dataOf(await doors.call("rest", call("inbox.declineMatch", pair)));
  expect((await getInboxItem(db, spaceId, id))?.status).toBe("pending");
  expect(refusalOf(await undo((await one(id, "receipt_match_declined")).id)).reason).toBe(
    "undo_stale",
  );
  expect(dataOf(await doors.call("rest", start(id)))).toMatchObject({ suggestions: [] });
});

test("[control:MATCH-REFRESH] both reads hide changed evidence until a fresh proposal replaces it", async () => {
  const { id, transactionId, suggestionId } = await proposedReceipt();
  await db
    .update(transactions)
    .set({ displayName: "Synthetic Mill Market" })
    .where(eq(transactions.id, transactionId));
  expect(dataOf(await doors.call("rest", call("inbox.get", { id })))).toMatchObject({
    suggestions: [],
  });
  expect(
    dataOf(await doors.call("rest", call("transactions.get", { id: transactionId }))),
  ).not.toHaveProperty("suggestions");
  const [fresh] = MATCH_READ.parse(dataOf(await doors.call("rest", start(id)))).suggestions;
  expect(fresh).toMatchObject({
    transactionId,
    evidence: { normalisedNamePair: ["synthetic mill", "synthetic mill market"] },
  });
  expect(fresh?.id).not.toBe(suggestionId);
  expect(
    await db
      .select({ status: suggestions.status })
      .from(suggestions)
      .where(eq(suggestions.id, suggestionId)),
  ).toEqual([{ status: "expired" }]);
});

test.each(["forward", "reverse"])(
  "[control:MATCH-REASSIGN] %s search frees the Transaction for another receipt",
  async (direction) => {
    const { id, transactionId, spaceId, document } = await proposedReceipt();
    const displayName = "New Store";
    await db.update(transactions).set({ displayName }).where(eq(transactions.id, transactionId));
    const second = await document({ merchantGuess: displayName });
    if (direction === "forward") dataOf(await doors.call("rest", start(second)));
    else await run({ spaceId, transactionId }, stores.jobContext(crypto.randomUUID()));
    expect(await openSuggestionsForItem(db, spaceId, second)).toMatchObject([{ transactionId }]);
    expect((await getInboxItem(db, spaceId, id))?.status).toBe("pending");
  },
);

test.each(["removed", "excluded", "attached", "merged"])(
  "[control:MATCH-EXPIRE] expire a proposal when its Transaction is %s",
  async (change) => {
    const { spaceId, id, transactionId, suggestionId, add } = await proposedReceipt();
    if (change === "attached") {
      await manualAttachment(spaceId, transactionId);
    } else {
      await db
        .update(transactions)
        .set(
          change === "removed"
            ? { removedAt: "2026-10-31T00:00:00Z" }
            : change === "merged"
              ? { mergedIntoId: await add({ status: "pending" }) }
              : { status: "excluded" },
        )
        .where(eq(transactions.id, transactionId));
    }
    const search = async () => {
      if (change === "excluded")
        await run({ spaceId, transactionId }, stores.jobContext(crypto.randomUUID()));
      else dataOf(await doors.call("rest", start(id)));
    };
    await search();
    expect((await getInboxItem(db, spaceId, id))?.status).toBe("pending");
    expect(await openSuggestionsForItem(db, spaceId, id)).toEqual([]);
    expect(await one(id, "receipt_match_expired")).toMatchObject({
      priority: 4,
      undo: null,
      payload: { inboxItemId: id, transactionId, suggestionId },
    });
    expect(await audit(id, "receipt_match_expired", "notify")).toEqual([]);
    const history = () =>
      db.select().from(activities).where(eq(activities.spaceId, spaceId)).orderBy(activities.id);
    const before = await history();
    await search();
    expect(await history()).toEqual(before);
  },
);

test("[control:MATCH-STALE] a changed amount invalidates the proposal before confirmation", async () => {
  const { spaceId, add, document } = await fixture();
  const id = await document();
  const transactionId = await add();
  await run({ spaceId, transactionId }, stores.jobContext(crypto.randomUUID()));
  const [row] = await openSuggestionsForItem(db, spaceId, id);
  if (!row) throw new Error("Missing proposal");
  await db
    .update(transactions)
    .set({ amountMinor: -25000 })
    .where(eq(transactions.id, transactionId));
  const request = call("inbox.confirmMatch", { id, suggestionId: row.id });
  expect(refusalOf(await doors.call("rest", request)).code).toBe("CONFLICT");
  expect(await audit(id, "receipt_matched")).toEqual([]);
  expect(await db.select().from(attachments).where(eq(attachments.inboxItemId, id))).toEqual([]);
});

test.each(["currency", "amount"])(
  "[control:MATCH-BASE] recheck both sides after a change in Base %s",
  async (change) => {
    const { spaceId, add, document } = await fixture();
    const id = await document();
    const transactionId = await add({
      accountId: await mintAccount(db, spaceId, "USD"),
      currency: "USD",
      amountMinor: -1117,
    });
    const switchBase = async (from: string, to: string) => {
      const result = await recomputeBase(
        { runId: crypto.randomUUID(), spaceId, from, to },
        stores.jobContext(crypto.randomUUID()),
      );
      expect(result.outcome).toBe("completed");
    };
    await switchBase("EUR", "GBP");
    const search = async () =>
      MATCH_READ.parse(dataOf(await doors.call("rest", start(id)))).suggestions[0];
    const old = await search();
    if (!old) throw new Error("Missing cross-currency proposal");
    expect(old.evidence).toMatchObject({
      amountBasis: "base",
      document: { base: { currency: "GBP", exponent: 2, amountMinor: 834 } },
      transaction: { base: { currency: "GBP", exponent: 2, amountMinor: -834 } },
    });
    if (change === "currency") await switchBase("GBP", "CHF");
    else
      await db
        .update(transactions)
        .set({ baseAmountMinor: -820 })
        .where(eq(transactions.id, transactionId));
    const inbox = dataOf(await doors.call("rest", call("inbox.get", { id })));
    const transaction = dataOf(
      await doors.call("rest", call("transactions.get", { id: transactionId })),
    );
    const confirm = await doors.call(
      "rest",
      call("inbox.confirmMatch", { id, suggestionId: old.id }),
    );
    expect(confirm).toMatchObject({
      ok: false,
      status: 409,
      refusal: { code: "CONFLICT", reason: "stale_match" },
    });
    expect(inbox).toMatchObject({ suggestions: [] });
    expect(transaction).not.toHaveProperty("suggestions");
    const fresh = await search();
    const currency = change === "currency" ? "CHF" : "GBP";
    expect(fresh?.id).not.toBe(old.id);
    expect(fresh).toMatchObject({
      transactionId,
      evidence: {
        document: {
          base: { currency, exponent: 2, amountMinor: change === "currency" ? 919 : 834 },
        },
        transaction: {
          base: { currency, exponent: 2, amountMinor: change === "currency" ? -919 : -820 },
        },
      },
    });
    expect(await db.select().from(suggestions).where(eq(suggestions.id, old.id))).toMatchObject([
      { status: "expired", evidence: { staleFacts: true } },
    ]);
  },
);

test("[control:MATCH-BASE-FACTS] both saved snapshots must agree even when native amounts match", async () => {
  const { id, suggestionId, transactionId } = await proposedReceipt();
  const visible = async () => dataOf(await doors.call("rest", call("inbox.get", { id })));
  for (const base of [
    { currency: "EUR", exponent: 2, amountMinor: 1001 },
    { currency: "GBP", exponent: 2, amountMinor: 1000 },
    { currency: "EUR", exponent: 3, amountMinor: 1000 },
    null,
  ]) {
    await db
      .update(suggestions)
      .set({
        evidence: sql`jsonb_set(${suggestions.evidence},'{document,base}',${JSON.stringify(base)}::jsonb)`,
      })
      .where(eq(suggestions.id, suggestionId));
    expect(await visible()).toMatchObject({ suggestions: [] });
  }
  const [fresh] = MATCH_READ.parse(dataOf(await doors.call("rest", start(id)))).suggestions;
  expect(fresh).toMatchObject({ transactionId, evidence: { transaction: { base: null } } });
  await db
    .update(transactions)
    .set({ baseCurrency: "EUR", baseAmountMinor: -1000, fxRate: "1", fxRateDate: "2026-10-30" })
    .where(eq(transactions.id, transactionId));
  expect(await visible()).toMatchObject({ suggestions: [] });
});

async function manualInput(id: string, spaceId: string) {
  const { account } = await createAccount(db, spaceId, {
    name: "Cash",
    kind: "cash",
    classification: "asset",
    currency: "EUR",
    manual: true,
  });
  return {
    id,
    accountId: account.id,
    amountMinor: -125,
    currency: "EUR",
    bookedDate: "2026-10-31",
    description: "Pencil",
  };
}

async function createDirect(id: string, spaceId: string) {
  const input = await manualInput(id, spaceId);
  const create = async () => {
    const created = dataOf(await doors.call("rest", call("inbox.createTransaction", input)));
    expect(created).toMatchObject({ accountId: input.accountId });
    return z.object({ id: z.guid() }).parse(created).id;
  };
  return { create, transactionId: await create() };
}

async function unmatchDirect(date: string | null = null) {
  const { spaceId, document } = await fixture();
  const id = await document({ amountMinor: null, currency: null, date });
  const { create, transactionId } = await createDirect(id, spaceId);
  const removed = dataOf(await doors.call("rest", call("inbox.unmatch", { id })));
  expect(removed).toMatchObject({ inboxItemId: id, transactionId, suggestionId: null });
  const audit = await one(id, "receipt_unmatched");
  expect(audit.payload).toMatchObject({ inboxItemId: id, transactionId, suggestionId: null });
  const compete = () => document({ amountMinor: 125, merchantGuess: "Pencil", date: "2026-10-31" });
  return { id, spaceId, transactionId, audit, create, compete };
}

test.each(["missing_amount", "missing_date"])(
  "direct unmatch restores the link once with %s and no possible suggestion",
  async (reason) => {
    const { id, spaceId, transactionId, audit } = await unmatchDirect(
      reason === "missing_date" ? null : "2026-10-31",
    );
    expect(dataOf(await doors.call("rest", start(id)))).toMatchObject({
      link: null,
      suggestions: [],
      unavailableReason: reason,
    });
    expect(refusalOf(await undo(audit.id, other.jwt)).code).toBe("FORBIDDEN");
    const request = call("activities.undo", { id: audit.id });
    const answer = await doors.confirmed("rest", request);
    expect(audit.undo).not.toBeNull();
    expect(dataOf(answer)).toEqual({ id: audit.id, type: "receipt_unmatched" });
    const links = await db.select().from(attachments).where(eq(attachments.inboxItemId, id));
    expect(links).toMatchObject([{ spaceId, transactionId, inboxItemId: id }]);
    const attachmentId = links[0]?.id;
    for (const door of DOORS) {
      expect(dataOf(await doors.call(door, call("inbox.get", { id })))).toMatchObject({
        status: "matched",
        link: { transactionId, attachmentId },
        suggestions: [],
      });
      expect(
        dataOf(await doors.call(door, call("transactions.get", { id: transactionId }))),
      ).toMatchObject({
        attachments: [{ id: attachmentId, inboxItemId: id }],
      });
    }
    const written = await db
      .select()
      .from(activities)
      .where(
        and(
          eq(activities.spaceId, spaceId),
          eq(activities.correlationId, request.requestId),
          eq(activities.band, "audit"),
        ),
      );
    expect(written.map((row) => row.type).sort()).toEqual([
      "activity_undone",
      "receipt_matched",
      "transaction_updated",
    ]);
    expect(written.every((row) => row.undo === null)).toBe(true);
    expect((await one(id, "receipt_matched")).payload).toMatchObject({
      inboxItemId: id,
      transactionId,
      attachmentId,
      suggestionId: null,
      lineItems: [{ name: "Synthetic" }],
    });
    expect(refusalOf(await undo(audit.id)).reason).toBe("already_undone");
  },
);

test.each([
  "matched",
  "unmatched again",
  "archived",
  "deleted",
  "removed transaction",
  "deleted transaction",
  "linked transaction",
] as const)("direct unmatch refuses stale Undo for %s", async (state) => {
  const { id, transactionId, audit, create, compete } = await unmatchDirect();
  switch (state) {
    case "matched":
      await create();
      break;
    case "unmatched again":
      await create();
      dataOf(await doors.call("rest", call("inbox.unmatch", { id })));
      break;
    case "archived":
      await db.update(inboxItems).set({ status: "archived" }).where(eq(inboxItems.id, id));
      break;
    case "deleted":
      await db.delete(inboxItems).where(eq(inboxItems.id, id));
      break;
    case "removed transaction":
      await db
        .update(transactions)
        .set({ removedAt: "2026-10-31T00:00:00Z" })
        .where(eq(transactions.id, transactionId));
      break;
    case "deleted transaction":
      await db.delete(transactions).where(eq(transactions.id, transactionId));
      break;
    case "linked transaction": {
      const otherId = await compete();
      const [proposal] = MATCH_READ.parse(
        dataOf(await doors.call("rest", start(otherId))),
      ).suggestions;
      if (!proposal) throw new Error("Missing proposal");
      expect(
        dataOf(
          await doors.call(
            "rest",
            call("inbox.confirmMatch", { id: otherId, suggestionId: proposal.id }),
          ),
        ),
      ).toMatchObject({ transactionId });
      break;
    }
    default: {
      const unknown: never = state;
      throw new Error(`Unexpected state ${unknown}`);
    }
  }
  const links = () => db.select().from(attachments).where(eq(attachments.spaceId, owner.spaceId));
  const before = await links();
  expect(refusalOf(await undo(audit.id))).toMatchObject({ code: "CONFLICT", reason: "undo_stale" });
  expect(await links()).toEqual(before);
});

test("direct unmatch Undo closes a competing receipt's only suggestion", async () => {
  const { spaceId, transactionId, audit, compete } = await unmatchDirect();
  const otherId = await compete();
  expect(dataOf(await doors.call("rest", start(otherId)))).toMatchObject({
    suggestions: [{ transactionId }],
  });
  dataOf(await undo(audit.id));
  expect((await getInboxItem(db, spaceId, otherId))?.status).toBe("pending");
  expect(
    await db.select().from(suggestions).where(eq(suggestions.inboxItemId, otherId)),
  ).toMatchObject([{ status: "expired", evidence: { supersededByConfirm: true } }]);
});

test("direct unmatch releases the original suggestion until Undo", async () => {
  const { id, transactionId, spaceId } = await proposedReceipt();
  const direct = await createDirect(id, spaceId);
  expect(await openSuggestionsForItem(db, spaceId, id)).toEqual([]);
  dataOf(await doors.call("rest", call("inbox.unmatch", { id })));
  const fresh = MATCH_READ.parse(dataOf(await doors.call("rest", start(id))));
  expect(fresh.suggestions).toMatchObject([{ transactionId }]);
  dataOf(await undo((await one(id, "receipt_unmatched")).id));
  expect(await openSuggestionsForItem(db, spaceId, id)).toEqual([]);
  expect(dataOf(await doors.call("rest", call("inbox.get", { id })))).toMatchObject({
    status: "matched",
    link: { transactionId: direct.transactionId },
  });
  expect(await db.select().from(suggestions).where(eq(suggestions.inboxItemId, id))).toMatchObject([
    { status: "expired", evidence: { supersededByConfirm: true } },
    { status: "expired", evidence: { supersededByConfirm: true } },
  ]);
});

test("[control:MATCH-ALTERNATIVE] unmatch releases only the alternative that the owner never chose", async () => {
  const { spaceId, id, suggestionId, add } = await proposedReceipt();
  const alternative = await add();
  const declined = await add();
  const search = async () =>
    MATCH_READ.parse(dataOf(await doors.call("rest", start(id)))).suggestions;
  const open = await search();
  expect(open).toHaveLength(3);
  const rejected = open.find((row) => row.transactionId === declined);
  const other = open.find((row) => row.transactionId === alternative);
  if (!rejected || !other) throw new Error("Missing competing proposal");
  dataOf(await doors.call("rest", call("inbox.declineMatch", { id, suggestionId: rejected.id })));
  dataOf(await doors.call("rest", call("inbox.confirmMatch", { id, suggestionId })));
  expect(await openSuggestionsForItem(db, spaceId, id)).toEqual([]);
  dataOf(await doors.call("rest", call("inbox.unmatch", { id })));
  expect((await getInboxItem(db, spaceId, id))?.status).toBe("pending");
  const fresh = await search();
  expect(fresh.map((row) => row.transactionId)).toEqual([alternative]);
  expect(fresh[0]?.id).not.toBe(other.id);
  expect(await search()).toEqual(fresh);
  expect(await db.select().from(suggestions).where(eq(suggestions.id, other.id))).toMatchObject([
    { status: "expired", evidence: { supersededByConfirm: true } },
  ]);
});

test("[control:MATCH-SECOND-RECEIPT] unmatch frees a Transaction for a competing receipt", async () => {
  const { spaceId, id, suggestionId, transactionId, document } = await proposedReceipt();
  const second = await document();
  const search = async () => {
    await run({ spaceId, transactionId }, stores.jobContext(crypto.randomUUID()));
    return openSuggestionsForItem(db, spaceId, second);
  };
  expect(await search()).toEqual([]);
  dataOf(await doors.call("rest", call("inbox.confirmMatch", { id, suggestionId })));
  expect(await search()).toEqual([]);
  dataOf(await doors.call("rest", call("inbox.unmatch", { id })));
  expect(await search()).toMatchObject([{ transactionId }]);
  expect(await openSuggestionsForItem(db, spaceId, id)).toEqual([]);
});

test("[control:MATCH-RACE] only one confirmation wins and only the audit can undo it", async () => {
  const { add, document, spaceId } = await fixture();
  const id = await document();
  await add();
  await add();
  const { suggestions: open } = MATCH_READ.parse(dataOf(await doors.call("rest", start(id))));
  expect(open).toHaveLength(2);
  const results = await Promise.all(
    open.map((row) => doors.call("rest", call("inbox.confirmMatch", { id, suggestionId: row.id }))),
  );
  expect(results.map((r) => r.ok).sort()).toEqual([false, true]);
  expect(await db.select().from(attachments).where(eq(attachments.inboxItemId, id))).toHaveLength(
    1,
  );
  expect(await openSuggestionsForItem(db, spaceId, id)).toEqual([]);
  const confirmed = await one(id, "receipt_matched");
  const { transactionId } = z.object({ transactionId: z.guid() }).parse(confirmed.payload);
  const alternative = open.find((row) => row.transactionId !== transactionId);
  if (!alternative) throw new Error("Missing alternative");
  dataOf(await undo(confirmed.id));
  expect(refusalOf(await undo(confirmed.id)).reason).toBe("already_undone");
  await run({ spaceId, transactionId }, stores.jobContext(crypto.randomUUID()));
  expect((await getInboxItem(db, spaceId, id))?.status).toBe("pending");
  await run(
    { spaceId, transactionId: alternative.transactionId },
    stores.jobContext(crypto.randomUUID()),
  );
  expect(await openSuggestionsForItem(db, spaceId, id)).toMatchObject([
    { transactionId: alternative.transactionId },
  ]);
  expect(await db.select().from(attachments).where(eq(attachments.inboxItemId, id))).toHaveLength(
    0,
  );
});

test("[control:MATCH-ACCESS] deny foreign pairs, a Platform Admin and read-only writes", async () => {
  const { spaceId, add, document } = await fixture();
  const id = await document();
  const transactionId = await add();
  await run({ spaceId: other.spaceId, inboxItemId: id }, stores.jobContext(crypto.randomUUID()));
  expect(await openSuggestionsForItem(db, spaceId, id)).toHaveLength(0);
  await run({ spaceId, transactionId }, stores.jobContext(crypto.randomUUID()));
  const [row] = await openSuggestionsForItem(db, spaceId, id);
  if (!row) throw new Error("Missing reverse match");
  const input = { id, suggestionId: row.id };
  const foreignItem = await (await fixture(other)).document();
  const admin = await doors.mintPerson("outside", home);
  try {
    await db.execute(
      sql`insert into private.platform_admin(user_id,capabilities) values(${admin.user.id},array['governance'])`,
    );
    for (const door of DOORS) {
      for (const [name, args] of [
        ["match", { id }],
        ["confirmMatch", input],
        ["declineMatch", input],
        ["unmatch", { id }],
      ] as const) {
        const procedure = "inbox." + name;
        expect(refusalOf(await doors.call(door, call(procedure, args, reader))).code).toMatch(
          /SCOPE_REQUIRED|FORBIDDEN/,
        );
        const requestId = crypto.randomUUID();
        const deny = async (token: string, values: Record<string, string>) => {
          const answer = await doors.call(door, {
            procedure,
            bearer: token,
            input: values,
            requestId,
          });
          if (answer.ok) throw new Error("Foreign write succeeded");
          expect(answer.refusal.code).toBe("FORBIDDEN");
          if (door === "rest" || door === "trpc") expect(answer.status).toBe(403);
          return answer.text;
        };
        const missing = await deny(other.jwt, { ...args, id: crypto.randomUUID() });
        expect(await deny(other.jwt, args)).toBe(missing);
        expect(await deny(admin.jwt, args)).toBe(missing);
        if ("suggestionId" in args) {
          expect(await deny(other.jwt, { ...args, id: foreignItem })).toBe(missing);
          expect(
            await deny(other.jwt, { id: foreignItem, suggestionId: crypto.randomUUID() }),
          ).toBe(missing);
        }
      }
    }
  } finally {
    await admin.user.drop();
  }
  await db
    .update(transactions)
    .set({ removedAt: "2026-10-31T00:00:00Z" })
    .where(eq(transactions.id, transactionId));
  expect(refusalOf(await doors.call("rest", call("inbox.confirmMatch", input))).code).toBe(
    "CONFLICT",
  );
  expect(dataOf(await doors.call("rest", call("inbox.get", { id })))).toMatchObject({
    suggestions: [],
  });
}, 30000);

test("[control:MATCH-HISTORY] CSV history creates proposals without notices or deliveries", async () => {
  const { spaceId, accountId, document, add } = await fixture();
  const type = "receipt_match_suggested";
  await db.insert(notificationSettings).values([
    { spaceId, type, channel: "email", enabled: true },
    { spaceId, type, channel: "push", enabled: true },
  ]);
  const deliveries = () =>
    db
      .select({ channel: notificationDeliveries.channel })
      .from(notificationDeliveries)
      .innerJoin(activities, eq(activities.id, notificationDeliveries.activityId))
      .where(and(eq(activities.spaceId, spaceId), eq(activities.type, type)))
      .orderBy(notificationDeliveries.channel);
  const id = await document();
  const csv = Buffer.from("Day,Memo,Amount,Unit\n2026-10-30,Synthetic Mill,-10.00,EUR\n");
  const importBatchId = crypto.randomUUID();
  await createImportBatch(db, spaceId, {
    id: importBatchId,
    accountId,
    filePath: `${spaceId}/imports/${importBatchId}.csv`,
    fileSha256: fileHash(csv),
    source: "csv",
    signage: "outflow_negative",
    mapping: {
      date: "Day",
      description: "Memo",
      amount: "Amount",
      currency: "Unit",
      date_format: "ymd",
      decimal_separator: "point",
      header_line: 1,
      delimiter: "comma",
      encoding: "utf-8",
    },
  });
  const ctx = importJobContext(api, stores.jobs, async () => ({
    file: csv.toString("base64"),
    nextOffset: null,
  }));
  expect(await importCsv({ importBatchId }, ctx)).toMatchObject({ imported: 1 });
  expect(await openSuggestionsForItem(db, spaceId, id)).toHaveLength(1);
  await one(id, type);
  expect(await audit(id, type, "notify")).toHaveLength(0);
  expect(await deliveries()).toEqual([]);

  await add({ importBatchId });
  const transactionId = await add({ manual: true });
  dataOf(await doors.call("rest", start(id)));
  expect(await audit(id, type)).toHaveLength(3);
  expect(await one(id, type, "notify")).toMatchObject({
    payload: { suggestions: [{ transactionId }] },
  });
  expect(await deliveries()).toEqual([{ channel: "email" }, { channel: "push" }]);
});

test("[control:MATCH-IMPORT] undo expires only removed rows and restore rechecks them once per cycle", async () => {
  const { spaceId, accountId, document, add } = await fixture();
  const batch = await createImportBatch(db, spaceId, {
    accountId,
    source: "csv",
    signage: "outflow_negative",
    status: "completed",
    fileSha256: "b".repeat(64),
  });
  if (!batch) throw new Error("Missing batch");
  const importBatchId = batch.id;
  const id = await document();
  const removed = await add({ importBatchId });
  const kept = await add({ importBatchId, lockedFields: ["notes"] });
  const earlier = await document({ date: "2026-02-10" });
  const solo = await add({ importBatchId, bookedDate: "2026-02-10" });
  await run({ spaceId, importBatchId }, stores.jobContext(crypto.randomUUID()));
  const rows = () => db.select().from(suggestions).where(eq(suggestions.inboxItemId, id));
  expect(await rows()).toHaveLength(2);
  const replay = async (source: typeof activities.$inferSelect, event: string) => {
    const payload = z.record(z.string(), z.json()).parse(source.payload);
    const events: DomainEvent[] = [{ event, keyParts: [importBatchId], payload }];
    expect(
      await dispatchConsumers(
        { spaceId, actorKind: "system", correlationId: source.correlationId, door: "job" },
        events,
        {
          transact: (work) => stores.jobs.transaction(work),
          log: { error: () => {}, info: () => {} },
          triggerChildrenAndWait: jobDispatcherOf(api).triggerChildrenAndWait,
        },
      ),
    ).toEqual([]);
  };
  for (const count of [3, 4]) {
    const action = call("imports.undo", { id: importBatchId });
    dataOf(await doors.confirmed("rest", action));
    const find = async (type: string, requestId: string) => {
      const [row] = await db
        .select()
        .from(activities)
        .where(
          and(
            eq(activities.spaceId, spaceId),
            eq(activities.correlationId, requestId),
            eq(activities.type, type),
          ),
        );
      if (!row) throw new Error("Missing Import activity");
      return row;
    };
    const source = await find("import_undone", action.requestId);
    await replay(source, "import.undone");
    expect((await rows()).filter((r) => r.status === "open").map((r) => r.transactionId)).toEqual([
      kept,
    ]);
    expect((await getInboxItem(db, spaceId, id))?.status).toBe("suggested");
    expect((await getInboxItem(db, spaceId, earlier))?.status).toBe("pending");
    expect(await openSuggestionsForItem(db, spaceId, earlier)).toEqual([]);
    const restore = call("activities.undo", { id: source.id });
    dataOf(await doors.confirmed("rest", restore));
    const restored = await find("import_restored", restore.requestId);
    await replay(restored, "import.restored");
    await replay(source, "import.undone");
    expect((await getInboxItem(db, spaceId, earlier))?.status).toBe("suggested");
    expect(await openSuggestionsForItem(db, spaceId, earlier)).toMatchObject([
      { transactionId: solo },
    ]);
    expect(await rows()).toHaveLength(count);
    expect(
      (await rows())
        .filter((r) => r.status === "open")
        .map((r) => r.transactionId)
        .sort(),
    ).toEqual([kept, removed].sort());
    if (count === 4) {
      dataOf(await doors.call("rest", call("inbox.declineMatch", { id: earlier })));
      const later = await document({ date: "2026-02-10" });
      await replay(restored, "import.restored");
      expect(await openSuggestionsForItem(db, spaceId, later)).toEqual([]);
    }
  }
  expect(await audit(id, "receipt_match_suggested", "notify")).toHaveLength(0);
  expect(await audit(earlier, "receipt_match_suggested", "notify")).toHaveLength(0);
});

test("[control:MATCH-MEMORY] the Space remembers decisions across documents and reuses a calibrated window", async () => {
  const { spaceId, add, document } = await fixture();
  const runFor = async (id: string, transactionId: string) => {
    await run({ spaceId, transactionId }, stores.jobContext(crypto.randomUUID()));
    const [row] = await openSuggestionsForItem(db, spaceId, id);
    if (!row) throw new Error("Missing proposal");
    return row;
  };
  const historyId = await document({ merchantGuess: "Lime Works Ltd" });
  const history = await add({ rawDescription: "Lime Works" });
  const historyRow = await runFor(historyId, history);
  dataOf(await doors.call("rest", call("inbox.declineMatch", { id: historyId })));
  const namePair = async () => {
    const id = await document({ merchantGuess: "Lime Works" });
    const transactionId = await add({ rawDescription: "Lime Works Inc" });
    await run({ spaceId, inboxItemId: id }, stores.jobContext(crypto.randomUUID()));
    const row = (await openSuggestionsForItem(db, spaceId, id)).find(
      (r) => r.transactionId === transactionId,
    );
    if (!row) throw new Error("Missing proposal");
    return { id, row };
  };
  for (const confirmationsSince of [0, 1, 2]) {
    const { id, row } = await namePair();
    expect(row.evidence).toMatchObject({
      normalisedNamePair: ["lime works", "lime works"],
      declinePenalty: confirmationsSince === 2 ? 0 : 350,
      memory: { daysSinceDecline: 0, confirmationsSince },
    });
    dataOf(await doors.call("rest", call("inbox.confirmMatch", { id, suggestionId: row.id })));
  }
  const { decidedAt } = await db
    .select()
    .from(suggestions)
    .where(eq(suggestions.id, historyRow.id))
    .then((rows) => z.object({ decidedAt: z.string() }).parse(rows[0]));
  const labels = await Promise.all(
    Array.from({ length: 16 }, async () => ({
      spaceId,
      inboxItemId: historyId,
      transactionId: await add({ rawDescription: "Separate" }),
      nameScore: 700,
      dateScore: 700,
      amountScore: 700,
      currencyScore: 700,
      confidence: 700,
      status: "declined" as const,
      matchType: "suggested" as const,
      decidedAt,
      evidence: {},
    })),
  );
  await db.insert(suggestions).values(labels.slice(0, 15));
  const propose = async () => {
    const id = await document();
    await add();
    await run({ spaceId, inboxItemId: id }, stores.jobContext(crypto.randomUUID()));
    const [proposal] = await openSuggestionsForItem(db, spaceId, id);
    return proposal?.evidence;
  };
  expect(await propose()).toMatchObject({ suggestedFloor: 600, autoMatchFloor: 900 });
  const last = labels.at(-1);
  if (!last) throw new Error("Missing label");
  await db.insert(suggestions).values(last);
  const twenty = await propose();
  expect(twenty).toMatchObject({ suggestedFloor: 630, autoMatchFloor: 930 });
  const repeat = await propose();
  expect(repeat).toMatchObject({ suggestedFloor: 630, autoMatchFloor: 930 });
  await db
    .update(suggestions)
    .set({ decidedAt: "2025-01-01T00:00:00Z" })
    .where(eq(suggestions.transactionId, last.transactionId));
  expect(await propose()).toMatchObject({ suggestedFloor: 600, autoMatchFloor: 900 });
}, 30000);

test("[control:MATCH-RECOVERY] a failed child is retried with the same key and committed proposals stay unique", async () => {
  const { spaceId, add, document } = await fixture();
  const inboxItemId = await document();
  const transactionId = await add();
  const importBatchId = crypto.randomUUID();
  const syncRunId = crypto.randomUUID();
  const event = "transaction.posted";

  const consumer = defaultActivityRegistry.consumersFor(event).find((c) => c.id === "inbox.match");
  if (consumer?.kind !== "task") throw new Error("Missing match consumer");
  const envelope = {
    spaceId,
    correlationId: crypto.randomUUID(),
    actorKind: "system",
    door: "job",
  } as const;
  for (const [payload, expected] of [
    [{ transactionId }, { transactionId }],
    [{ postedIds: [transactionId] }, { transactionId }],
    [{ importBatchId, postedIds: [transactionId] }, { importBatchId }],
    [{ importBatchId, postedIds: [transactionId, crypto.randomUUID()] }, { importBatchId }],
    [{ syncRunId, postedIds: [transactionId] }, { syncRunId }],
  ] as const) {
    expect(
      consumer.payload({
        event: { event, keyParts: [transactionId], payload },
        envelope,
        idempotencyKey: "test",
      }),
    ).toEqual({ spaceId, ...expected });
  }
  const keys: string[] = [];
  const deliver = () =>
    dispatchConsumers(
      envelope,
      [{ event: "receipt.extracted", keyParts: [inboxItemId, "hash"], payload: { inboxItemId } }],
      {
        transact: (work) => stores.jobs.transaction(work),
        log: { error: () => {}, info: () => {} },
        triggerChildrenAndWait: async (children) => {
          const [child] = children;
          if (!child?.idempotencyKey) throw new Error("Missing key");
          keys.push(child.idempotencyKey);
          if (keys.length === 1) throw new Error("Dispatch unavailable");
          return jobDispatcherOf(api).triggerChildrenAndWait(children);
        },
      },
    );
  expect(await deliver()).toHaveLength(1);
  expect(await deliver()).toEqual([]);
  expect(await deliver()).toEqual([]);
  expect(new Set(keys).size).toBe(1);
  expect(await one(inboxItemId, "receipt_match_suggested", "notify")).toMatchObject({
    priority: 3,
    undo: null,
  });
  expect(await openSuggestionsForItem(db, spaceId, inboxItemId)).toHaveLength(1);
});

test("[control:MATCH-MISSING] all Doors distinguish an absent conversion from a zero amount", async () => {
  const { document, add } = await fixture();
  const date = "1900-01-01";
  const id = await document({ currency: "USD", date });
  await add({ bookedDate: date });
  for (const door of DOORS) {
    expect(dataOf(await doors.call(door, start(id)))).toEqual({
      link: null,
      suggestions: [],
      unavailableReason: "missing_rate",
    });
    expect(dataOf(await doors.call(door, call("inbox.get", { id })))).toMatchObject({
      status: "pending",
      unavailableReason: "missing_rate",
    });
  }
});

test("[control:MATCH-VISIBLE] exclusion keeps the link visible until unmatch", async () => {
  const { id, suggestionId, spaceId, transactionId } = await proposedReceipt();
  const original = (await getInboxItem(db, spaceId, id))?.filePaths;
  const { attachmentId } = z
    .object({ attachmentId: z.guid() })
    .parse(dataOf(await doors.call("rest", call("inbox.confirmMatch", { id, suggestionId }))));
  dataOf(
    await doors.call(
      "rest",
      call("transactions.exclude", { ids: [transactionId], excluded: true }),
    ),
  );
  const get = async () => dataOf(await doors.call("rest", call("inbox.get", { id })));
  expect(await get()).toMatchObject({ status: "matched", link: { transactionId, attachmentId } });
  dataOf(await doors.call("rest", call("inbox.unmatch", { id })));
  expect(await get()).toMatchObject({ status: "pending", link: null, suggestions: [] });
  expect((await getInboxItem(db, spaceId, id))?.filePaths).toEqual(original);
  expect(await db.select().from(attachments).where(eq(attachments.id, attachmentId))).toEqual([]);
  expect(dataOf(await doors.call("rest", start(id)))).toMatchObject({ suggestions: [] });
});

test.each([1100, 1000])(
  "[control:MATCH-RANK] reverse search compares confidence before IDs for %i minor units",
  async (amountMinor) => {
    const { spaceId, document, add } = await fixture();
    const merchantGuess = "Compete Shop";
    const first = await document({
      id: "00000000-0000-4000-8000-000000000001",
      merchantGuess,
      amountMinor,
    });
    const second = await document({
      id: "ffffffff-ffff-4fff-bfff-ffffffffffff",
      merchantGuess,
      amountMinor: 1000,
    });
    const transactionId = await add({ displayName: merchantGuess, amountMinor: -1000 });
    await run({ spaceId, transactionId }, stores.jobContext(crypto.randomUUID()));
    const rows = await db
      .select({ inboxItemId: suggestions.inboxItemId, confidence: suggestions.confidence })
      .from(suggestions)
      .where(eq(suggestions.transactionId, transactionId));
    expect(rows).toEqual([{ inboxItemId: amountMinor === 1000 ? first : second, confidence: 998 }]);
  },
);

test("[control:MATCH-REASON] decline accepts at most 500 characters", async () => {
  const { id, suggestionId } = await proposedReceipt();
  const decline = (length: number) =>
    doors.call(
      "rest",
      call("inbox.declineMatch", { id, suggestionId, reason: "a".repeat(length) }),
    );
  const answer = await decline(501);
  expect(answer.ok).toBe(false);
  expect(refusalOf(answer).code).toBe("BAD_REQUEST");
  dataOf(await decline(500));
});

test.each(["callback", "statement"])(
  "[control:MATCH-ROLE] a failed %s restores the caller role and preserves the error",
  async (failure) => {
    await api.transaction(async (tx) => {
      await tx.execute(rlsContextStatement(userPrincipal(owner.user.id, owner.spaceId)));
      const work = withInboxWrite(tx, owner.spaceId, async (write) => {
        if (failure === "statement") return write.execute(sql`select 1 / 0`);
        throw new Error("Failed Inbox write");
      });
      if (failure === "statement")
        await expect(work).rejects.toMatchObject({ cause: { code: "22012" } });
      else await expect(work).rejects.toThrow("Failed Inbox write");
      const [role] = await tx.execute(sql`select current_user as name`);
      expect(role?.name).toBe("authenticated");
    });
  },
);

test("[control:MATCH-INSTANT] calibration uses the latest instant across offsets", async () => {
  const { spaceId, id, suggestionId, add } = await proposedReceipt();
  const transactionId = await add();
  dataOf(await doors.call("rest", start(id)));
  const earlier = "2026-10-30T12:00:00+02:00";
  const later = "2026-10-30T11:00:00Z";
  await db
    .update(suggestions)
    .set({ evidence: { calibratedAt: earlier } })
    .where(eq(suggestions.id, suggestionId));
  await db
    .update(suggestions)
    .set({ evidence: { calibratedAt: later } })
    .where(eq(suggestions.transactionId, transactionId));
  expect((await matchHistory(db, spaceId, 90)).previous).toEqual({ calibratedAt: later });
});

test("[control:inbox_match_audit] unmatch keeps the old evidence and Undo restores the survivor", async () => {
  const { add, document } = await fixture();
  const id = await document({ date: "2026-10-01", merchantGuess: "Amazon" });
  const from = await add({ bookedDate: "2026-10-01", rawDescription: "PENDING - AMAZON" });
  const search = async () => MATCH_READ.parse(dataOf(await doors.call("rest", start(id))));
  const [first] = (await search()).suggestions;
  if (!first) throw new Error("Missing proposal");
  const { attachmentId } = z
    .object({ attachmentId: z.guid() })
    .parse(
      dataOf(await doors.call("rest", call("inbox.confirmMatch", { id, suggestionId: first.id }))),
    );
  const confirmed = await one(id, "receipt_matched");
  const to = await add({ bookedDate: "2026-10-03", rawDescription: "AMAZON UK MARKETPLACE" });
  const merged = await mergeReceipt(api, db, owner, from, to);
  expect(await merged.deliver()).toEqual([]);
  expect(refusalOf(await undo(confirmed.id)).reason).toBe("undo_stale");

  const result = dataOf(await doors.call("rest", call("inbox.unmatch", { id })));
  const removed = await one(id, "receipt_unmatched");
  expect(refusalOf(await undo(merged.id)).reason).toBe("undo_stale");
  const history = await db.select().from(suggestions).where(eq(suggestions.id, first.id));
  const fresh = await search();
  const restored = await undo(removed.id);
  expect({
    proposals: fresh.suggestions.length,
    undo: restored.ok ? "restored" : restored.refusal.reason,
  }).toEqual({ proposals: 1, undo: "restored" });
  const direct = { inboxItemId: id, transactionId: to, suggestionId: null, attachmentId };
  expect(result).toEqual(direct);
  expect(removed.payload).toMatchObject(direct);
  expect(removed.undo).toEqual({ op: "unmatch", ...direct });
  expect(history).toMatchObject([
    { transactionId: from, status: "expired", evidence: first.evidence },
  ]);
  expect(fresh.suggestions).toMatchObject([{ transactionId: to }]);
  expect(
    await db.select().from(suggestions).where(eq(suggestions.transactionId, to)),
  ).toMatchObject([
    { id: fresh.suggestions[0]?.id, status: "expired", evidence: { supersededByConfirm: true } },
  ]);
  expect(dataOf(await doors.call("rest", call("inbox.get", { id })))).toMatchObject({
    status: "matched",
    link: { transactionId: to },
    suggestions: [],
  });
  expect(refusalOf(await undo(confirmed.id))).toMatchObject({
    code: "CONFLICT",
    reason: "undo_stale",
  });
});

async function manualAttachment(spaceId: string, transactionId: string) {
  const created = await createAttachment(db, spaceId, {
    transactionId,
    path: spaceId + "/attachments/proof.pdf",
    kind: "receipt",
  });
  if (!created) throw new Error("Missing manual Attachment");
  return created.attachment;
}

const mergeAsOwner = (from: string, to: string) =>
  api.transaction(async (tx) => {
    await tx.execute(rlsContextStatement(userPrincipal(owner.user.id, owner.spaceId)));
    await moveCanonical(tx, owner.spaceId, from, to, "merge");
  });

test("[control:inbox_match_audit] a partial Attachment move rolls back the entire merge", async () => {
  const { spaceId, id, suggestionId, transactionId: from, add } = await proposedReceipt();
  dataOf(await doors.call("rest", call("inbox.confirmMatch", { id, suggestionId })));
  const manual = await manualAttachment(spaceId, from);
  const to = await add();
  const files = () =>
    db.select().from(attachments).where(eq(attachments.spaceId, spaceId)).orderBy(attachments.id);
  const before = await files();
  expect(before).toHaveLength(2);
  expect(before).toContainEqual(manual);
  expect(before).toContainEqual(expect.objectContaining({ inboxItemId: id, transactionId: from }));
  const source = () =>
    db
      .select({ mergedIntoId: transactions.mergedIntoId })
      .from(transactions)
      .where(eq(transactions.id, from));
  await expect(mergeAsOwner(from, to)).rejects.toThrow("Incomplete canonical Attachment move");
  expect(await source()).toEqual([{ mergedIntoId: null }]);
  expect(await files()).toEqual(before);

  await asService(api, "read write", (tx) => moveCanonical(tx, spaceId, from, to, "merge"));
  expect(await source()).toEqual([{ mergedIntoId: to }]);
  expect(await files()).toEqual(before.map((file) => ({ ...file, transactionId: to })));
});

test.each([false, true])(
  "the owner can merge with a manual Attachment present: %p",
  async (present) => {
    const { spaceId, add } = await fixture();
    const from = await add();
    const to = await add();
    const manual = present ? await manualAttachment(spaceId, from) : null;
    await mergeAsOwner(from, to);
    expect(await db.select().from(transactions).where(eq(transactions.id, from))).toMatchObject([
      { mergedIntoId: to },
    ]);
    expect(await db.select().from(attachments).where(eq(attachments.spaceId, spaceId))).toEqual(
      manual ? [{ ...manual, transactionId: to }] : [],
    );
  },
);

async function readMatchedDocument(door: DoorName, id: string) {
  const get = call("documents.get", { id }, owner.jwt);
  expect(dataOf(await doors.call(door, get))).toMatchObject({
    id,
    type: "receipt",
    status: "matched",
  });
  const file = dataOf(await doors.call(door, call("documents.download", { id }, owner.jwt)));
  if (door === "rest") return file;
  const { signedUrl } = z.object({ signedUrl: z.url() }).parse(file);
  const response = await fetch(signedUrl);
  expect(response.status).toBe(200);
  return new Uint8Array(await response.arrayBuffer());
}

test.each([false, true])(
  "[control:inbox_match_audit] all Doors preserve the original through supersession and merge (manual file: %p)",
  async (withManual) => {
    const { spaceId, id, suggestionId, transactionId, add } = await proposedReceipt();
    dataOf(await doors.call("rest", call("inbox.confirmMatch", { id, suggestionId })));
    const links = () => db.select().from(attachments).where(eq(attachments.inboxItemId, id));
    const [original] = await links();
    if (!original) throw new Error("Missing confirmed Attachment");
    const manual = withManual ? await manualAttachment(spaceId, transactionId) : null;
    const files = manual ? [original, manual] : [original];
    const vault = attachmentStorage();
    if (!vault) throw new Error("Local storage required");
    const bytes = await receiptPdf();
    await vault.store(original.path, { bytes, mediaType: "application/pdf", ext: "pdf" });
    try {
      await db
        .update(transactions)
        .set({ status: "pending" })
        .where(eq(transactions.id, transactionId));
      let previous = transactionId;
      for (const change of ["supersession", "merge"] as const) {
        const survivor = await add();
        await stores.jobs.transaction((tx) =>
          moveCanonical(tx, spaceId, previous, survivor, change),
        );
        const moved = await db.select().from(attachments).where(eq(attachments.spaceId, spaceId));
        expect(moved).toHaveLength(files.length);
        for (const file of files)
          expect(moved).toContainEqual({ ...file, transactionId: survivor });
        for (const door of DOORS) {
          expect(dataOf(await doors.call(door, call("inbox.get", { id })))).toMatchObject({
            status: "matched",
            link: { transactionId: survivor, attachmentId: original.id },
          });
          expect(
            dataOf(await doors.call(door, call("transactions.get", { id: survivor }))),
          ).toMatchObject({
            attachments: expect.arrayContaining(
              files.map(({ id, inboxItemId, path }) =>
                expect.objectContaining({ id, inboxItemId, path }),
              ),
            ),
          });
          expect(await readMatchedDocument(door, id)).toEqual(new Uint8Array(bytes));
        }
        previous = survivor;
      }
      expect(refusalOf(await undo((await one(id, "receipt_matched")).id)).reason).toBe(
        "undo_stale",
      );
      dataOf(await doors.call("rest", call("inbox.unmatch", { id })));
      expect(await links()).toEqual([]);
      const removed = await one(id, "receipt_unmatched");
      expect(removed.payload).toMatchObject({ transactionId: previous });
      if (manual) {
        expect(await db.select().from(attachments).where(eq(attachments.spaceId, spaceId))).toEqual(
          [{ ...manual, transactionId: previous }],
        );
      } else {
        dataOf(await undo(removed.id));
        expect(await links()).toMatchObject([
          { transactionId: previous, inboxItemId: id, path: original.path },
        ]);
      }
    } finally {
      await vault.remove(original.path);
    }
  },
  30000,
);

test("[control:inbox_match_audit] concurrent confirmation, decline and creation leave one link and audit each success", async () => {
  const { id, transactionId, spaceId, suggestionId } = await proposedReceipt();
  const manual = await manualInput(id, spaceId);
  const pair = { id, suggestionId };
  const [confirm, decline, create] = await Promise.all([
    doors.call("rest", call("inbox.confirmMatch", pair)),
    doors.call("rest", call("inbox.declineMatch", pair)),
    doors.call("rest", call("inbox.createTransaction", manual)),
  ]);
  expect([confirm.ok, create.ok].sort()).toEqual([false, true]);
  if (decline.ok) expect(create.ok).toBe(true);
  for (const response of [confirm, decline, create]) {
    if (!response.ok)
      expect(response.refusal).toMatchObject({ code: "CONFLICT", reason: "stale_match" });
  }
  const target = create.ok ? z.object({ id: z.guid() }).parse(create.data).id : transactionId;
  const manualRows = await db
    .select({ id: transactions.id })
    .from(transactions)
    .where(eq(transactions.accountId, manual.accountId));
  expect(manualRows).toEqual(create.ok ? [{ id: target }] : []);
  expect(await db.select().from(attachments).where(eq(attachments.inboxItemId, id))).toMatchObject([
    { transactionId: target },
  ]);
  expect(await openSuggestionsForItem(db, spaceId, id)).toEqual([]);
  for (const [action, response] of [
    ["receipt_matched", confirm],
    ["receipt_match_declined", decline],
    ["inbox_transaction_created", create],
  ] as const) {
    const events = await audit(id, action);
    expect(events).toHaveLength(response.ok ? 1 : 0);
    if (response.ok)
      expect(events[0]).toMatchObject({
        priority: 4,
        payload: { inboxItemId: id, transactionId: response === create ? target : transactionId },
      });
  }
  for (const door of DOORS) {
    expect(dataOf(await doors.call(door, call("inbox.get", { id })))).toMatchObject({
      status: "matched",
      link: { transactionId: target },
      suggestions: [],
    });
  }
}, 30000);

test("[control:B21-RECEIPT] a confirmed move expires a competing proposal once and Undo restores the original", async () => {
  const { spaceId, id, suggestionId, transactionId: from, add, document } = await proposedReceipt();
  dataOf(await doors.call("rest", call("inbox.confirmMatch", { id, suggestionId })));
  const old = await one(id, "receipt_matched");
  const to = await add();
  const competitor = await document();
  expect(
    MATCH_READ.parse(dataOf(await doors.call("rest", start(competitor)))).suggestions,
  ).toMatchObject([{ transactionId: to }]);
  const links = () => db.select().from(attachments).where(eq(attachments.inboxItemId, id));
  const [original] = await links();
  if (!original) throw new Error("Missing file");
  const merged = await mergeReceipt(api, db, owner, from, to);
  expect(await links()).toEqual([{ ...original, transactionId: to }]);
  const state = async () => (await getInboxItem(db, spaceId, competitor))?.status;
  expect(await state()).toBe("suggested");
  expect(await merged.deliver()).toEqual([]);
  expect(await state()).toBe("pending");
  expect(await merged.deliver()).toEqual([]);
  expect(await audit(competitor, "receipt_match_expired")).toHaveLength(1);
  expect(refusalOf(await undo(old.id)).reason).toBe("undo_stale");
  for (const [token, requiredScope] of [
    [reader, "notifications.write"],
    [await doors.mintKey(owner, ["notifications.write"]), "transactions.write"],
  ] as const) {
    expect(refusalOf(await undo(merged.id, token))).toMatchObject({
      code: "SCOPE_REQUIRED",
      requiredScope,
    });
  }
  dataOf(await undo(merged.id));
  expect(await links()).toEqual([original]);
  expect(refusalOf(await undo(merged.id)).reason).toBe("already_undone");
}, 30000);

test("[control:S10-UNMATCH] unmatch follows the posted ID and Undo restores only its receipt", async () => {
  const { spaceId, accountId, id, transactionId, suggestionId, add } = await proposedReceipt();
  const { attachmentId } = z
    .object({ attachmentId: z.guid() })
    .parse(dataOf(await doors.call("rest", call("inbox.confirmMatch", { id, suggestionId }))));
  const confirmed = await one(id, "receipt_matched");
  await db
    .update(transactions)
    .set({ status: "pending", providerTxnId: "hold" })
    .where(eq(transactions.id, transactionId));
  const posted = await add({ pendingProviderId: "hold", providerTxnId: "posted" });
  expect(
    (
      await applyPending(stores.jobContext(crypto.randomUUID()), {
        spaceId,
        accountId,
        kind: "link",
        provider: "plaid",
        source: { origin: "live" },
      })
    ).moved,
  ).toEqual([posted]);
  expect(refusalOf(await undo(confirmed.id)).reason).toBe("undo_stale");
  const unmatch = (key: string, item: string) =>
    doors.call("rest", call("inbox.unmatch", { id: item }, key));
  expect(refusalOf(await unmatch(other.jwt, id))).toEqual(
    refusalOf(await unmatch(other.jwt, crypto.randomUUID())),
  );
  const link = () => db.select().from(attachments).where(eq(attachments.inboxItemId, id));
  const [original] = await link();
  if (!original) throw new Error("Missing receipt");
  expect(original).toMatchObject({ id: attachmentId, transactionId: posted });
  expect(dataOf(await unmatch(bearer, id))).toMatchObject({
    inboxItemId: id,
    transactionId: posted,
    attachmentId,
  });
  expect(await link()).toEqual([]);
  const removed = await one(id, "receipt_unmatched");
  expect(removed.payload).toMatchObject({ transactionId: posted });
  dataOf(await undo(removed.id));
  expect(await link()).toMatchObject([
    { inboxItemId: id, transactionId: posted, path: original.path },
  ]);
  expect(
    await db.select().from(transactions).where(eq(transactions.id, transactionId)),
  ).toMatchObject([{ supersededById: posted }]);
});
